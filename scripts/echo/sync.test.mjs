import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  SyncError,
  WORK_STATUSES,
  cacheCover,
  fetchAlbum,
  fetchBangumi,
  fetchBook,
  fetchHardcoverRating,
  fetchRawg,
  fetchTmdb,
  imageDimensions,
  loadEnvironmentFile,
  loadSourceEntries,
  normalizeDate,
  normalizeIsbn,
  normalizeSources,
  parseEnvironment,
  parseSourceMarkdown,
  parseSyncOptions,
  plainText,
  resolveEnvironment,
  syncEcho,
} from './sync.mjs';

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});

test('normalizes in-memory source records and canonical ids', () => {
  const album = '6665216';
  const items = normalizeSources({
    items: [
      { type: ' MOVIE ', id: 129, overview: '  手写第一段。\r\n\r\n手写第二段。  ' },
      { type: 'series', id: '89905', demo: true, status: '进行中', review: '  第一段。\r\n\r\n第二段。  ' },
      { type: 'anime', id: 400602, status: '看过' },
      { type: 'manga', id: 305429, status: '想要' },
      { type: 'game', id: 113112, status: 'in_progress' },
      { type: 'book', id: '978-1-250-16944-0', status: 'in_progress' },
      { type: 'album', id: album, status: 'done' },
    ],
  });
  assert.deepEqual(items, [
    { type: 'movie', id: '129', demo: false, status: 'none', review: '', overview: '手写第一段。\n\n手写第二段。' },
    { type: 'series', id: '89905', demo: true, status: 'in_progress', review: '第一段。\n\n第二段。', overview: '' },
    { type: 'anime', id: '400602', demo: false, status: 'done', review: '', overview: '' },
    { type: 'manga', id: '305429', demo: false, status: 'want', review: '', overview: '' },
    { type: 'game', id: '113112', demo: false, status: 'in_progress', review: '', overview: '' },
    { type: 'book', id: '9781250169440', demo: false, status: 'in_progress', review: '', overview: '' },
    { type: 'album', id: album, demo: false, status: 'done', review: '', overview: '' },
  ]);
  assert.deepEqual(WORK_STATUSES, ['none', 'want', 'in_progress', 'done']);
  assert.equal(normalizeIsbn('0-306-40615-2'), '0306406152');
});

test('rejects malformed or duplicate identifiers before any network request', () => {
  assert.throws(() => normalizeSources({ items: [{ type: 'film', id: '129' }] }), SyncError);
  assert.throws(() => normalizeSources({ items: [{ type: 'movie', id: 'tt0245429' }] }), /TMDB/);
  assert.throws(() => normalizeSources({ items: [{ type: 'anime', id: 'subject-400602' }] }), /Bangumi/);
  assert.throws(() => normalizeSources({ items: [{ type: 'manga', id: 'frieren' }] }), /Bangumi/);
  assert.throws(() => normalizeSources({ items: [{ type: 'game', id: 'hades' }] }), /RAWG/);
  assert.throws(() => normalizeSources({ items: [{ type: 'book', id: '12345' }] }), /ISBN/);
  assert.throws(() => normalizeSources({ items: [{ type: 'album', id: 'not-a-release-id' }] }), /Discogs/);
  assert.throws(() => normalizeSources({ items: [{ type: 'movie', id: '129', status: 'paused' }] }), /status/);
  assert.throws(() => normalizeSources({ items: [{ type: 'book', id: '9781250169440', review: 123 }] }), /review/);
  assert.throws(() => normalizeSources({ items: [{ type: 'book', id: '9781250169440', overview: ['not', 'text'] }] }), /overview/);
  assert.throws(() => normalizeSources({ items: [{ type: 'series', id: '1' }, { type: 'series', id: '1' }] }), /重复/);
});

test('parses one Markdown work with TOML front matter and a review body', () => {
  const markdown = [
    '\uFEFF+++',
    '# personal metadata',
    'type = "book"',
    'id = "978-1-250-16944-0"',
    'overview = "手写简介：保留原文。"',
    'status = "看过"',
    '+++',
    '',
    '  第一段评价。',
    '',
    '第二段评价。',
  ].join('\r\n');
  assert.deepEqual(parseSourceMarkdown(markdown, 'books/example.md'), {
    type: 'book',
    id: '9781250169440',
    demo: false,
    status: 'done',
    review: '第一段评价。\n\n第二段评价。',
    overview: '手写简介：保留原文。',
  });

  const noBody = parseSourceMarkdown([
    '+++',
    'type = "movie"',
    'id = 129',
    '+++',
    '',
    '   ',
  ].join('\n'), 'movies/empty.md');
  assert.equal(noBody.id, '129');
  assert.equal(noBody.status, 'none');
  assert.equal(noBody.review, '');
  assert.equal(noBody.overview, '');
  assert.equal(Object.hasOwn(noBody, 'completedAt'), false);

  const explicitNone = parseSourceMarkdown([
    '+++',
    'type = "movie"',
    'id = "130"',
    'status = "none"',
    '+++',
  ].join('\n'), 'movies/no-status.md');
  assert.equal(explicitNone.status, 'none');
});

test('Markdown source errors identify malformed front matter or metadata', () => {
  const wrap = lines => ['+++', ...lines, '+++', '', '正文'].join('\n');
  assert.throws(() => parseSourceMarkdown('no front matter', 'broken.md'), /必须以 \+\+\+/);
  assert.throws(() => parseSourceMarkdown('+++\ntype = "movie"', 'broken.md'), /缺少结尾/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'unknown = "x"']), 'broken.md'), /未知字段：unknown/);
  assert.throws(() => parseSourceMarkdown(wrap(['id = "1"']), 'broken.md'), /缺少 type/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"']), 'broken.md'), /缺少 id/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'type = "series"']), 'broken.md'), /重复字段：type/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "film"', 'id = "1"']), 'broken.md'), /type 应为/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'status = "paused"']), 'broken.md'), /status 应为/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'overview = true']), 'broken.md'), /overview 应为文本/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'date = 2027-01-02T14:18:00+08:00']), 'broken.md'), /未知字段：date/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'overview = "unfinished']), 'broken.md'), /双引号没有闭合/);
  assert.throws(() => parseSourceMarkdown(wrap(['type = "movie"', 'id = "1"', 'overview = "bad \\q escape"']), 'broken.md'), /不支持的转义/);
});

test('loads every Markdown work recursively and detects duplicates across files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'echo-sources-test-'));
  try {
    await mkdir(path.join(root, 'books', 'favorites'), { recursive: true });
    await mkdir(path.join(root, 'movies'), { recursive: true });
    const book = [
      '+++', 'type = "book"', 'id = "978-1-250-16944-0"', 'status = "done"', '+++', '', '一本书记录。',
    ].join('\n');
    const movie = [
      '+++', 'type = "movie"', 'id = "129"', 'status = "想要"', '+++', '',
    ].join('\n');
    await writeFile(path.join(root, 'books', 'a-book.md'), book, 'utf8');
    await writeFile(path.join(root, 'books', 'favorites', 'another-book.md'), book.replace('978-1-250-16944-0', '978-0-306-40615-7'), 'utf8');
    await writeFile(path.join(root, 'movies', 'spirited-away.md'), movie, 'utf8');
    await writeFile(path.join(root, 'movies', 'notes.txt'), 'ignored', 'utf8');

    const entries = await loadSourceEntries(root);
    assert.deepEqual(entries.map(entry => entry.type + ':' + entry.id), [
      'book:9781250169440',
      'book:9780306406157',
      'movie:129',
    ]);
    assert.equal(entries[0].review, '一本书记录。');
    assert.equal(Object.hasOwn(entries[0], 'completedAt'), false);
    assert.equal(entries[2].review, '');

    await writeFile(path.join(root, 'movies', 'duplicate.md'), book, 'utf8');
    await assert.rejects(
      () => loadSourceEntries(root),
      /movies\/duplicate\.md 重复：book:9781250169440（已在 books\/a-book\.md 定义）/,
    );
    await assert.rejects(() => loadSourceEntries(path.join(root, 'missing')), /来源目录不存在/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('syncEcho generates the catalogue from Markdown files while keeping provider data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'echo-sync-markdown-'));
  try {
    const sources = path.join(root, 'sources', 'movies');
    await mkdir(sources, { recursive: true });
    await writeFile(path.join(sources, 'spirited-away.md'), [
      '+++',
      'type = "movie"',
      'id = "129"',
      'overview = "手写简介"',
      'status = "看过"',
      '+++',
      '',
      '这是写在 Markdown 正文里的评价。',
    ].join('\n'), 'utf8');
    const cataloguePath = path.join(root, 'out', 'catalog.json');
    const result = await syncEcho({
      sourcesDir: path.join(root, 'sources'),
      cataloguePath,
      staticDir: path.join(root, 'static'),
      env: { TMDB_READ_ACCESS_TOKEN: 'test-token', TMDB_LANGUAGE: 'zh-CN' },
      fetchWithApi: true,
      async fetch(url) {
        const request = new URL(url);
        assert.equal(request.pathname, '/3/movie/129');
        return jsonResponse({
          title: '千与千寻',
          original_title: '千と千尋の神隠し',
          overview: '网络简介',
          poster_path: null,
          release_date: '2001-07-20',
          vote_average: 8.5,
          vote_count: 100,
          genres: [{ name: '动画' }, { name: '奇幻' }],
          runtime: 125,
          credits: { crew: [{ job: 'Director', name: '宫崎骏' }] },
        });
      },
    });
    assert.equal(result.updated, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.catalogue.version, 1);
    const movie = result.catalogue.items[0];
    assert.equal(movie.id, 'movie:129');
    assert.equal(movie.source, 'tmdb');
    assert.equal(movie.title, '千与千寻');
    assert.equal(movie.date, '2001-07-20');
    assert.equal(movie.overview, '手写简介');
    assert.equal(movie.overviewSource.manual, true);
    assert.equal(movie.remoteOverview, '网络简介');
    assert.equal(movie.status, 'done');
    assert.equal(movie.review, '这是写在 Markdown 正文里的评价。');
    assert.equal(Object.hasOwn(movie, 'completedAt'), false);
    const written = JSON.parse(await readFile(cataloguePath, 'utf8'));
    assert.equal(Object.hasOwn(written.items[0], 'completedAt'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CLI options make API fetching opt-in', () => {
  assert.deepEqual(parseSyncOptions([]), { help: false, fetchWithApi: false, forceCovers: false });
  assert.equal(parseSyncOptions(['--fetch-with-api']).fetchWithApi, true);
  assert.equal(parseSyncOptions(['-f']).fetchWithApi, true);
  assert.deepEqual(parseSyncOptions(['-f', '--force-covers']), { help: false, fetchWithApi: true, forceCovers: true });
  assert.throws(() => parseSyncOptions(['--force-covers']), /只能与 --fetch-with-api 或 -f/);
  assert.throws(() => parseSyncOptions(['--unknown']), /未知参数/);
  assert.equal(parseSyncOptions(['--help']).help, true);
});

test('default sync updates cached personal fields without calling fetch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'echo-local-sync-'));
  try {
    const movies = path.join(root, 'sources', 'movies');
    await mkdir(movies, { recursive: true });
    const markdown = overview => [
      '+++',
      'type = "movie"',
      'id = "129"',
      ...(overview ? ['overview = "' + overview + '"'] : []),
      'status = "看过"',
      '+++',
      '',
      '新的个人评价。',
    ].join('\n');
    await writeFile(path.join(movies, 'spirited-away.md'), markdown('新的手写简介'), 'utf8');
    await writeFile(path.join(movies, 'uncached.md'), ['+++', 'type = "movie"', 'id = "130"', '+++'].join('\n'), 'utf8');
    const cataloguePath = path.join(root, 'catalog.json');
    await writeFile(cataloguePath, JSON.stringify({
      version: 8,
      generatedAt: 'old-generated',
      items: [{
        id: 'movie:129',
        type: 'movie',
        source: 'tmdb',
        sourceName: 'TMDB',
        sourceId: '129',
        title: '缓存中的千与千寻',
        originalTitle: '',
        creatorRole: '导演',
        creator: '宫崎骏',
        overview: '原网络简介',
        date: '2001-07-20',
        year: '2001',
        rating: { value: 8.5, scale: 10, votes: 100 },
        genres: ['动画'],
        details: [],
        sourceUrl: 'https://www.themoviedb.org/movie/129',
        demo: false,
        status: 'want',
        review: '旧评价',
        fetchedAt: '2026-01-01T00:00:00.000Z',
        cover: { src: '/echo/covers/movie-129.webp', source: 'image.tmdb.org' },
      }],
    }), 'utf8');
    let calls = 0;
    const offlineFetch = async () => { calls += 1; throw new Error('offline mode must not fetch'); };
    const first = await syncEcho({
      sourcesDir: path.join(root, 'sources'),
      cataloguePath,
      staticDir: path.join(root, 'static'),
      fetch: offlineFetch,
    });
    assert.equal(calls, 0);
    assert.equal(first.mode, 'local');
    assert.equal(first.updated, 1);
    assert.equal(first.reused, 0);
    assert.equal(first.failed, 1);
    assert.equal(first.catalogue.version, 1);
    const cached = first.catalogue.items[0];
    assert.equal(first.catalogue.items.length, 1);
    assert.equal(cached.title, '缓存中的千与千寻');
    assert.equal(cached.date, '2001-07-20');
    assert.equal(cached.fetchedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(cached.cover.src, '/echo/covers/movie-129.webp');
    assert.equal(cached.status, 'done');
    assert.equal(cached.review, '新的个人评价。');
    assert.equal(cached.overview, '新的手写简介');
    assert.equal(cached.overviewSource.manual, true);
    assert.equal(cached.remoteOverview, '原网络简介');
    assert.match(first.warnings.join('\n'), /movie:130.*--fetch-with-api/);

    await writeFile(path.join(movies, 'spirited-away.md'), markdown('').replace('status = "看过"\n', '').replace('新的个人评价。', ''), 'utf8');
    await writeFile(path.join(movies, 'uncached.md'), ['+++', 'type = "movie"', 'id = "130"', '+++'].join('\n'), 'utf8');
    const second = await syncEcho({
      sourcesDir: path.join(root, 'sources'),
      cataloguePath,
      staticDir: path.join(root, 'static'),
      fetch: offlineFetch,
    });
    assert.equal(calls, 0);
    const restored = second.catalogue.items.find(item => item.id === 'movie:129');
    assert.equal(restored.overview, '原网络简介');
    assert.equal(restored.overviewSource, undefined);
    assert.equal(restored.remoteOverview, undefined);
    assert.equal(restored.status, 'none');
    assert.equal(restored.review, '');
    assert.equal(restored.fetchedAt, '2026-01-01T00:00:00.000Z');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('normalizes dates and API markup without executing it', () => {
  assert.equal(normalizeDate('2015-03-31'), '2015-03-31');
  assert.equal(normalizeDate('2015-03'), '2015-03');
  assert.equal(normalizeDate('2001'), '2001');
  assert.equal(normalizeDate('Oct 03, 2017'), '2017-10-03');
  assert.equal(normalizeDate('circa 1984'), 'circa 1984');
  assert.equal(plainText('<p>One &amp; <b>two</b></p><p>Three</p>'), 'One & two\n\nThree');
});

test('TMDB movie lookup returns localized metadata and falls back to English prose', async () => {
  const calls = [];
  const ctx = {
    env: { TMDB_READ_ACCESS_TOKEN: 'test-token', TMDB_LANGUAGE: 'zh-CN' },
    async fetch(url, options) {
      calls.push({ url: new URL(url), options });
      const language = new URL(url).searchParams.get('language');
      return language === 'zh-CN'
        ? jsonResponse({
            title: '千与千寻',
            original_title: '千と千尋の神隠し',
            overview: '',
            poster_path: '/poster.jpg',
            release_date: '2001-07-20',
            vote_average: 8.536,
            vote_count: 19528,
            genres: [{ name: '动画' }, { name: '奇幻' }],
            runtime: 125,
            credits: { crew: [{ job: 'Director', name: '宫崎骏' }, { job: 'Producer', name: '铃木敏夫' }] },
          })
        : jsonResponse({ overview: 'An English fallback synopsis.' });
    },
  };

  const movie = await fetchTmdb({ type: 'movie', id: '129' }, ctx);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.href.startsWith('https://api.themoviedb.org/3/movie/129?'));
  assert.equal(calls[0].url.searchParams.get('append_to_response'), 'credits');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
  assert.equal(calls[0].url.searchParams.has('api_key'), false);
  assert.equal(movie.id, 'movie:129');
  assert.equal(movie.title, '千与千寻');
  assert.equal(movie.originalTitle, '千と千尋の神隠し');
  assert.equal(movie.creator, '宫崎骏');
  assert.equal(movie.overview, 'An English fallback synopsis.');
  assert.equal(movie.overviewSource, undefined);
  assert.equal(movie.date, '2001-07-20');
  assert.equal(movie.year, '2001');
  assert.deepEqual(movie.rating, { value: 8.5, scale: 10, votes: 19528 });
  assert.deepEqual(movie.genres, ['动画', '奇幻']);
  assert.deepEqual(movie.details, [{ label: '片长', value: '2 小时 5 分钟' }]);
  assert.equal(movie.coverRemote, 'https://image.tmdb.org/t/p/w780/poster.jpg');
  assert.equal(movie.sourceUrl, 'https://www.themoviedb.org/movie/129');
});

test('TMDB series lookup supports an API key and summarizes seasons and episodes', async () => {
  const ctx = {
    env: { TMDB_API_KEY: 'v3-key' },
    async fetch(url) {
      const request = new URL(url);
      assert.equal(request.pathname, '/3/tv/89905');
      assert.equal(request.searchParams.get('api_key'), 'v3-key');
      assert.equal(request.searchParams.get('language'), 'zh-CN');
      return jsonResponse({
        name: '正常人',
        original_name: 'Normal People',
        overview: '一段反复靠近又分开的关系。',
        first_air_date: '2020-04-26',
        vote_average: 8.11,
        vote_count: 1428,
        genres: [{ name: '剧情' }, { name: '爱情' }],
        created_by: [{ name: 'Sally Rooney' }],
        number_of_seasons: 1,
        number_of_episodes: 12,
        poster_path: '/normal.jpg',
      });
    },
  };
  const series = await fetchTmdb({ type: 'series', id: '89905' }, ctx);
  assert.equal(series.id, 'series:89905');
  assert.equal(series.creator, 'Sally Rooney');
  assert.equal(series.creatorRole, '主创');
  assert.equal(series.rating.value, 8.1);
  assert.deepEqual(series.details, [{ label: '篇幅', value: '1 季 · 12 集' }]);
  assert.equal(series.sourceUrl, 'https://www.themoviedb.org/tv/89905');
});

test('TMDB credentials are required and missing credentials stay actionable', async () => {
  await assert.rejects(
    () => fetchTmdb({ type: 'movie', id: '129' }, { env: {}, fetch: () => assert.fail('must not fetch') }),
    /TMDB_READ_ACCESS_TOKEN.*TMDB_API_KEY/,
  );
});

test('Bangumi anime lookup normalizes title, cover, rating, tags and credits', async () => {
  const ctx = {
    fetch: async (url, options = {}) => {
      assert.equal(String(url), 'https://api.bgm.tv/v0/subjects/400602');
      assert.equal(options.method, 'GET');
      assert.match(options.headers['User-Agent'], /^EchoShelf\/1\.0 /);
      return jsonResponse({
        id: 400602,
        type: 2,
        name: '葬送のフリーレン',
        name_cn: '葬送的芙莉莲',
        summary: '第一段。\r\n\r\n第二段。',
        date: '',
        platform: 'TV',
        eps: 28,
        total_episodes: 36,
        rating: { rank: 43, total: 37556, score: 8.5, count: {} },
        images: { large: 'https://lain.bgm.tv/pic/cover/l/sample.jpg', common: 'https://lain.bgm.tv/r/400/pic/cover/l/sample.jpg' },
        tags: [
          { name: '奇幻', count: 100 },
          { name: '治愈', count: 300 },
          { name: '公路片', count: 200 },
          { name: 'MADHouse', count: 50 },
          { name: '旅行', count: 20 },
        ],
        meta_tags: ['TV', '日本'],
        infobox: [
          { key: '导演', value: '斎藤圭一郎' },
          { key: '动画制作', value: 'MADHOUSE' },
          { key: '放送开始', value: '2023年9月29日' },
        ],
      });
    },
  };
  const anime = await fetchBangumi({ type: 'anime', id: '400602' }, ctx);
  assert.equal(anime.id, 'anime:400602');
  assert.equal(anime.type, 'anime');
  assert.equal(anime.sourceName, 'Bangumi');
  assert.equal(anime.title, '葬送的芙莉莲');
  assert.equal(anime.originalTitle, '葬送のフリーレン');
  assert.equal(anime.creatorRole, '导演');
  assert.equal(anime.creator, '斎藤圭一郎');
  assert.equal(anime.overview, '第一段。\n\n第二段。');
  assert.equal(anime.date, '2023-09-29');
  assert.equal(anime.year, '2023');
  assert.deepEqual(anime.rating, { value: 8.5, scale: 10, votes: 37556, source: 'Bangumi' });
  assert.deepEqual(anime.genres, ['治愈', '公路片', '奇幻', 'MADHouse']);
  assert.deepEqual(anime.details, [
    { label: '形式', value: 'TV' },
    { label: '集数', value: '28 集' },
    { label: '动画制作', value: 'MADHOUSE' },
    { label: 'Bangumi 排名', value: '#43' },
  ]);
  assert.equal(anime.coverRemote, 'https://lain.bgm.tv/pic/cover/l/sample.jpg');
  assert.equal(anime.sourceUrl, 'https://bgm.tv/subject/400602');
});

test('Bangumi anime lookup rejects non-anime subjects', async () => {
  const ctx = { fetch: async () => jsonResponse({ id: 1, type: 3, name: 'Not anime' }) };
  await assert.rejects(() => fetchBangumi({ type: 'anime', id: '1' }, ctx), /不是动画类型/);
});

test('Bangumi manga lookup maps authors, publisher, magazine and rating', async () => {
  const ctx = {
    fetch: async url => {
      assert.equal(String(url), 'https://api.bgm.tv/v0/subjects/305429');
      return jsonResponse({
        id: 305429,
        type: 1,
        name: '葬送のフリーレン',
        name_cn: '葬送的芙莉莲',
        summary: '冒险结束之后的故事。',
        date: '2020-08-18',
        platform: '漫画',
        eps: 0,
        volumes: 0,
        rating: { rank: 527, total: 3121, score: 8, count: {} },
        images: { large: 'https://lain.bgm.tv/pic/cover/l/manga.jpg' },
        tags: [
          { name: '漫画', count: 1080 },
          { name: '旅行', count: 693 },
          { name: '寿命论', count: 674 },
          { name: '奇幻', count: 653 },
          { name: '治愈', count: 592 },
        ],
        meta_tags: ['日本', '漫画'],
        infobox: [
          { key: '原作', value: '山田鐘人' },
          { key: '作画', value: 'アベツカサ' },
          { key: '出版社', value: '小学館' },
          { key: '连载杂志', value: '週刊少年サンデー' },
        ],
      });
    },
  };
  const manga = await fetchBangumi({ type: 'manga', id: '305429' }, ctx);
  assert.equal(manga.id, 'manga:305429');
  assert.equal(manga.type, 'manga');
  assert.equal(manga.sourceName, 'Bangumi');
  assert.equal(manga.creatorRole, '作者');
  assert.equal(manga.creator, '山田鐘人、アベツカサ');
  assert.equal(manga.date, '2020-08-18');
  assert.deepEqual(manga.rating, { value: 8, scale: 10, votes: 3121, source: 'Bangumi' });
  assert.deepEqual(manga.genres, ['漫画', '旅行', '寿命论', '奇幻']);
  assert.deepEqual(manga.details, [
    { label: '出版社', value: '小学館' },
    { label: '连载杂志', value: '週刊少年サンデー' },
    { label: 'Bangumi 排名', value: '#527' },
  ]);
  assert.equal(manga.sourceUrl, 'https://bgm.tv/subject/305429');
});

test('Bangumi manga lookup rejects non-manga book subjects', async () => {
  const ctx = { fetch: async () => jsonResponse({ id: 1, type: 1, platform: '小说', name: 'A novel', meta_tags: [] }) };
  await assert.rejects(() => fetchBangumi({ type: 'manga', id: '1' }, ctx), /不是漫画类型/);
});

test('book lookup prefers Hardcover rating while Open Library supplies metadata', async () => {
  const requested = [];
  const ctx = {
    env: { GOOGLE_BOOKS_API_KEY: 'books-key', HARDCOVER_TOKEN: 'Bearer hc_test_token' },
    async fetch(url, options = {}) {
      const address = String(url);
      requested.push(address);
      if (address === 'https://api.hardcover.app/v1/graphql') {
        assert.equal(options.method, 'POST');
        assert.equal(options.headers.Authorization, 'Bearer hc_test_token');
        assert.equal(options.headers['Content-Type'], 'application/json');
        const body = JSON.parse(options.body);
        assert.match(body.query, /query HardcoverRating/);
        assert.match(body.query, /editions\(where: \{isbn_13: \{_eq: \$isbn\}\}, limit: 10\)/);
        assert.match(body.query, /rating\s+ratings_count/);
        assert.deepEqual(body.variables, { isbn: '9781250169440' });
        return jsonResponse({
          data: {
            editions: [
              { id: 1, book: { id: 10, title: 'Call Me by Your Name', slug: 'call-me-by-your-name', rating: 4.38, ratings_count: 4321 } },
              { id: 2, book: { id: 11, title: 'Another edition', slug: 'another-edition', rating: 3.9, ratings_count: 12 } },
            ],
          },
        });
      }
      if (address.startsWith('https://www.googleapis.com/books/v1/volumes?')) {
        assert.equal(new URL(address).searchParams.get('q'), 'isbn:9781250169440');
        assert.equal(new URL(address).searchParams.get('key'), 'books-key');
        return jsonResponse({
          items: [{
            id: 'volume-id',
            volumeInfo: {
              title: 'Google title',
              authors: ['André Aciman'],
              averageRating: 4.26,
              ratingsCount: 321,
              pageCount: 256,
              infoLink: 'https://books.google.com/books?id=volume-id',
              categories: ['Fiction'],
            },
          }],
        });
      }
      assert.match(address, /^https:\/\/openlibrary\.org\//);
      if (address.includes('/isbn/')) return jsonResponse({
        title: 'Call Me by Your Name',
        authors: [{ key: '/authors/OL1A' }],
        publish_date: 'Oct 03, 2017',
        number_of_pages: 256,
        publishers: ['Picador'],
        covers: [10833705],
        works: [{ key: '/works/OL1W' }],
      });
      if (address.endsWith('/works/OL1W.json')) return jsonResponse({
        description: { type: '/type/text', value: '<p>A summer in <b>Italy</b>.</p>' },
        subjects: ['LGBT', 'Italy', 'Summer', 'Love', 'Romance', 'Coming of age'],
      });
      if (address.endsWith('/authors/OL1A.json')) return jsonResponse({ name: 'André Aciman' });
      throw new Error('Unexpected URL ' + address);
    },
  };

  const book = await fetchBook({ type: 'book', id: '978-1-250-16944-0' }, ctx);
  assert.equal(requested.length, 5);
  assert.equal(book.id, 'book:9781250169440');
  assert.equal(book.source, 'openlibrary');
  assert.equal(book.sourceName, 'Open Library');
  assert.equal(book.creator, 'André Aciman');
  assert.equal(book.overview, 'A summer in Italy.');
  assert.deepEqual(book.overviewSource, { name: 'Open Library', url: 'https://openlibrary.org/isbn/9781250169440' });
  assert.equal(book.date, '2017-10-03');
  assert.equal(book.year, '2017');
  assert.deepEqual(book.rating, { value: 4.4, scale: 5, votes: 4321, source: 'Hardcover' });
  assert.deepEqual(book.details, [{ label: '页数', value: '256 页' }, { label: '出版社', value: 'Picador' }]);
  assert.deepEqual(book.genres, ['LGBT', 'Italy', 'Summer', 'Love', 'Romance']);
  assert.equal(book.coverRemote, 'https://covers.openlibrary.org/b/id/10833705-L.jpg?default=false');
});

test('book rating falls back to Google Books when Hardcover is not configured', async () => {
  const ctx = {
    env: { GOOGLE_BOOKS_API_KEY: 'books-key' },
    async fetch(url) {
      const address = String(url);
      if (address.startsWith('https://www.googleapis.com/books/v1/volumes?')) return jsonResponse({
        items: [{
          id: 'fallback-volume',
          volumeInfo: {
            title: 'Fallback Book',
            authors: ['Test Author'],
            description: 'Metadata supplied by Google Books.',
            publishedDate: '2020-05-01',
            averageRating: 4.26,
            ratingsCount: 321,
            infoLink: 'https://books.google.com/books?id=fallback-volume',
          },
        }],
      });
      if (address.startsWith('https://openlibrary.org/')) return jsonResponse({ error: 'notfound' }, 404);
      throw new Error('Unexpected URL ' + address);
    },
  };
  const book = await fetchBook({ type: 'book', id: '9780306406157' }, ctx);
  assert.equal(book.sourceName, 'Google Books');
  assert.equal(book.title, 'Fallback Book');
  assert.deepEqual(book.rating, { value: 4.3, scale: 5, votes: 321, source: 'Google Books' });
});

test('Hardcover enrichment is optional when no token is configured', async () => {
  const result = await fetchHardcoverRating('9781250169440', {
    env: {},
    fetch: () => assert.fail('Hardcover must not be requested without a token'),
  });
  assert.equal(result.rating, null);
  assert.match(result.note, /未配置 HARDCOVER_TOKEN/);
});

test('RAWG game lookup uses RAWG_API_TOKEN and maps game metadata', async () => {
  const calls = [];
  const ctx = {
    env: { RAWG_API_TOKEN: 'rawg-test-key' },
    async fetch(url, options = {}) {
      const request = new URL(url);
      calls.push(request);
      assert.equal(request.origin + request.pathname, 'https://api.rawg.io/api/games/274755');
      assert.equal(request.searchParams.get('key'), 'rawg-test-key');
      assert.equal(options.method, 'GET');
      assert.equal(options.body, undefined);
      assert.equal(options.headers.Authorization, undefined);
      assert.match(options.headers['User-Agent'], /^EchoShelf\/1\.0 /);
      return jsonResponse({
        id: 274755,
        name: 'Hades',
        name_original: 'Hades',
        slug: 'hades-2018',
        released: '2020-09-17',
        background_image: 'https://media.rawg.io/media/games/hades/background.jpg',
        rating: 4.48,
        rating_top: 5,
        ratings_count: 3210,
        metacritic: 93,
        description_raw: 'Defy the god of the dead.\nEscape the Underworld.',
        description: '<p>This formatted description should not be used.</p>',
        genres: [{ name: 'Action' }, { name: 'Indie' }, { name: 'RPG' }],
        tags: [{ name: 'Roguelike' }, { name: 'Atmospheric' }, { name: 'action' }, null],
        developers: [{ name: 'Supergiant Games' }],
        publishers: [{ name: 'Supergiant Games' }],
        platforms: [
          { platform: { name: 'PC' } },
          { platform: { name: 'PlayStation 5' } },
          { platform: { name: 'Nintendo Switch' } },
          { platform: { name: 'Xbox Series S/X' } },
        ],
      });
    },
  };
  const game = await fetchRawg({ type: 'game', id: '274755' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(game.id, 'game:274755');
  assert.equal(game.type, 'game');
  assert.equal(game.source, 'rawg');
  assert.equal(game.sourceName, 'RAWG');
  assert.equal(game.sourceId, '274755');
  assert.equal(game.title, 'Hades');
  assert.equal(game.originalTitle, '');
  assert.equal(game.creatorRole, '开发商');
  assert.equal(game.creator, 'Supergiant Games');
  assert.equal(game.overview, 'Defy the god of the dead.\nEscape the Underworld.');
  assert.equal(game.date, '2020-09-17');
  assert.equal(game.year, '2020');
  assert.deepEqual(game.rating, { value: 4.5, scale: 5, votes: 3210, source: 'RAWG' });
  assert.deepEqual(game.genres, ['Action', 'Indie', 'RPG', 'Roguelike']);
  assert.deepEqual(game.details, [
    { label: '平台', value: 'PC、PlayStation 5、Nintendo Switch' },
    { label: 'Metacritic', value: '93 / 100' },
  ]);
  assert.equal(game.coverRemote, 'https://media.rawg.io/media/games/hades/background.jpg');
  assert.equal(game.sourceUrl, 'https://rawg.io/games/hades-2018');
  assert.equal(JSON.stringify(game).includes('rawg-test-key'), false);
});

test('RAWG accepts the RAWG_KEY alias and falls back to descriptions and publishers', async () => {
  const ctx = {
    env: { RAWG_KEY: 'rawg-alias-key' },
    async fetch(url) {
      const request = new URL(url);
      assert.equal(request.origin + request.pathname, 'https://api.rawg.io/api/games/3328');
      assert.equal(request.searchParams.get('key'), 'rawg-alias-key');
      return jsonResponse({
        id: 3328,
        slug: 'the-witcher-3-wild-hunt',
        name: 'The Witcher 3: Wild Hunt',
        name_original: 'Wiedźmin 3: Dziki Gon',
        released: '2015-05-19',
        background_image: null,
        rating: 0,
        ratings_count: 0,
        description_raw: '',
        description: '<p>You are Geralt &amp; a monster hunter.</p><p>Track down the Child of Prophecy.</p>',
        genres: [],
        tags: [],
        developers: [],
        publishers: [{ name: 'CD PROJEKT RED' }],
        platforms: [],
      });
    },
  };
  const game = await fetchRawg({ type: 'game', id: '3328' }, ctx);
  assert.equal(game.title, 'The Witcher 3: Wild Hunt');
  assert.equal(game.originalTitle, 'Wiedźmin 3: Dziki Gon');
  assert.equal(game.creatorRole, '发行商');
  assert.equal(game.creator, 'CD PROJEKT RED');
  assert.equal(game.overview, 'You are Geralt & a monster hunter.\n\nTrack down the Child of Prophecy.');
  assert.equal(game.rating, null);
  assert.equal(game.coverRemote, '');
  assert.deepEqual(game.genres, []);
  assert.deepEqual(game.details, []);
  assert.equal(game.sourceUrl, 'https://rawg.io/games/the-witcher-3-wild-hunt');
});

test('RAWG accepts the RAWG_API_KEY alias', async () => {
  const game = await fetchRawg({ type: 'game', id: '3328' }, {
    env: { RAWG_API_KEY: 'rawg-key-alias' },
    async fetch(url) {
      assert.equal(new URL(url).searchParams.get('key'), 'rawg-key-alias');
      return jsonResponse({ id: 3328, name: 'The Witcher 3: Wild Hunt', slug: 'the-witcher-3-wild-hunt' });
    },
  });
  assert.equal(game.sourceName, 'RAWG');
  assert.equal(game.title, 'The Witcher 3: Wild Hunt');
});

test('RAWG lookup requires an API key', async () => {
  await assert.rejects(
    () => fetchRawg({ type: 'game', id: '274755' }, { env: { RAWG_API_KEY: '   ' }, fetch: () => assert.fail('must not fetch') }),
    /缺少 RAWG_API_TOKEN/,
  );
});

test('RAWG errors do not expose the API key', async () => {
  await assert.rejects(
    () => fetchRawg({ type: 'game', id: '274755' }, {
      env: { RAWG_API_KEY: 'rawg-private-key' },
      fetch: async () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }),
    }),
    error => {
      assert.match(error.message, /RAWG 返回 HTTP 401 Unauthorized/);
      assert.equal(error.message.includes('rawg-private-key'), false);
      return true;
    },
  );
});

test('album lookup uses a Discogs release with token auth, rating and cover', async () => {
  const ctx = {
    env: { DISCOGS_TOKEN: 'Discogs token=test-token' },
    async fetch(url, options = {}) {
      const address = String(url);
      assert.equal(address, 'https://api.discogs.com/releases/6665216');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, 'Discogs token=test-token');
      assert.match(options.headers['User-Agent'], /^EchoShelf\/1\.0 /);
      return jsonResponse({
        id: 6665216,
        title: 'Carrie & Lowell',
        artists: [{ name: 'Sufjan Stevens', join: '' }],
        released: '2015-03-31',
        year: 2015,
        notes: 'Gatefold sleeve.<br>Includes a lyric booklet.',
        community: { rating: { average: 4.26, count: 42 } },
        styles: ['Indie Folk', 'Indie Pop', 'Indie Folk'],
        genres: ['Folk, World, & Country', 'Rock'],
        images: [
          { type: 'secondary', uri: 'https://i.discogs.com/secondary.jpg' },
          { type: 'primary', uri: 'https://i.discogs.com/primary.jpg' },
        ],
        formats: [{ name: 'CD', descriptions: ['Album'] }],
        labels: [{ name: 'Asthmatic Kitty Records', catno: 'AKR 099' }],
        uri: 'https://www.discogs.com/release/6665216-Sufjan-Stevens-Carrie-Lowell',
      });
    },
  };

  const album = await fetchAlbum({ type: 'album', id: '6665216' }, ctx);
  assert.equal(album.id, 'album:6665216');
  assert.equal(album.source, 'discogs');
  assert.equal(album.sourceName, 'Discogs');
  assert.equal(album.creator, 'Sufjan Stevens');
  assert.equal(album.date, '2015-03-31');
  assert.deepEqual(album.rating, { value: 4.3, scale: 5, votes: 42 });
  assert.deepEqual(album.genres, ['Indie Folk', 'Indie Pop', 'Folk, World, & Country', 'Rock']);
  assert.equal(album.overview, 'Gatefold sleeve.\nIncludes a lyric booklet.');
  assert.equal(album.overviewSource, undefined);
  assert.deepEqual(album.details, [{ label: '版本', value: 'CD · Album' }, { label: '厂牌', value: 'Asthmatic Kitty Records · AKR 099' }]);
  assert.equal(album.coverRemote, 'https://i.discogs.com/primary.jpg');
  assert.deepEqual(album.coverHeaders, { Authorization: 'Discogs token=test-token' });
  assert.equal(album.sourceUrl, 'https://www.discogs.com/release/6665216-Sufjan-Stevens-Carrie-Lowell');
});

test('Discogs album lookup requires a personal access token', async () => {
  await assert.rejects(
    () => fetchAlbum({ type: 'album', id: '6665216' }, { env: {}, fetch: () => assert.fail('must not fetch') }),
    /缺少 DISCOGS_TOKEN/,
  );
});

test('ENVIRONMENT parser accepts dotenv-style assignments without executing content', () => {
  const parsed = parseEnvironment([
    '\uFEFF# local API credentials',
    'GOOGLE_BOOKS_API_KEY=google-test-key',
    'export TMDB_READ_ACCESS_TOKEN="header.payload.signature"',
    "SINGLE='literal # value' # trailing comment",
    'INLINE=plain-value # comment',
    'ESCAPED="a\\"b\\\\c"',
    'EMPTY=',
  ].join('\n'));
  assert.deepEqual(parsed, {
    GOOGLE_BOOKS_API_KEY: 'google-test-key',
    TMDB_READ_ACCESS_TOKEN: 'header.payload.signature',
    SINGLE: 'literal # value',
    INLINE: 'plain-value',
    ESCAPED: 'a"b\\c',
    EMPTY: '',
  });
});

test('ENVIRONMENT errors identify the line without echoing a secret', () => {
  for (const [source, pattern] of [
    ['NOT VALID', /第 1 行格式无效/],
    ['BAD KEY=super-secret-value', /变量名无效/],
    ['TOKEN="super-secret-value', /双引号没有闭合/],
    ['TOKEN="super-secret-value" trailing', /多余内容/],
    ["TOKEN='super-secret-value", /单引号没有闭合/],
  ]) {
    assert.throws(() => parseEnvironment(source), error => {
      assert.match(error.message, pattern);
      assert.equal(error.message.includes('super-secret-value'), false);
      return true;
    });
  }
});

test('real process environment overrides ENVIRONMENT file values', () => {
  const fileValues = parseEnvironment('GOOGLE_BOOKS_API_KEY=file-google\nTMDB_READ_ACCESS_TOKEN="file-tmdb"\nFILE_ONLY=present');
  const resolved = resolveEnvironment(fileValues, { TMDB_READ_ACCESS_TOKEN: 'shell-tmdb' });
  assert.equal(resolved.GOOGLE_BOOKS_API_KEY, 'file-google');
  assert.equal(resolved.TMDB_READ_ACCESS_TOKEN, 'shell-tmdb');
  assert.equal(resolved.FILE_ONLY, 'present');
});

test('ENVIRONMENT is read fresh on every load and may be absent', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'echo-env-test-'));
  try {
    const file = path.join(directory, 'ENVIRONMENT');
    await writeFile(file, 'TMDB_READ_ACCESS_TOKEN="first-value"\n', 'utf8');
    assert.equal((await loadEnvironmentFile(file)).TMDB_READ_ACCESS_TOKEN, 'first-value');
    await writeFile(file, 'TMDB_READ_ACCESS_TOKEN="second-value"\n', 'utf8');
    assert.equal((await loadEnvironmentFile(file)).TMDB_READ_ACCESS_TOKEN, 'second-value');
    assert.deepEqual(await loadEnvironmentFile(path.join(directory, 'MISSING')), {});
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('cover dimension reader handles PNG headers without image packages', () => {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(780, 16);
  png.writeUInt32BE(1170, 20);
  assert.deepEqual(imageDimensions(png, 'png'), { width: 780, height: 1170 });
  assert.equal(imageDimensions(Buffer.from('not an image'), 'jpg'), null);
});

test('cover downloads forward provider authentication without storing it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'echo-cover-test-'));
  try {
    let authorization = '';
    const ctx = {
      staticDir: directory,
      async fetch(url, options = {}) {
        assert.equal(String(url), 'https://i.discogs.com/primary.jpg');
        authorization = options.headers.Authorization;
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          headers: { 'content-type': 'image/jpeg' },
        });
      },
    };
    const cover = await cacheCover('album-6665216', 'https://i.discogs.com/primary.jpg', null, ctx, {
      Authorization: 'Discogs token=test-token',
    });
    assert.equal(authorization, 'Discogs token=test-token');
    assert.deepEqual(cover, { src: '/echo/covers/album-6665216.jpg', source: 'i.discogs.com' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
