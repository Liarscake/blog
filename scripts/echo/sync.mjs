#!/usr/bin/env node
/**
 * Update the echo catalogue from personal Markdown sources.
 *
 * Hand-edited works live as one Markdown file per work under
 * data/echo/sources/. Each file has TOML front matter for the type and id;
 * its body is the personal review. By default only personal fields are merged
 * into the cached catalogue; --fetch-with-api / -f refreshes provider metadata.
 * Local API credentials are read from the git-ignored ENVIRONMENT file on every run.
 */

import { access, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');

export const PATHS = Object.freeze({
  sourcesDir: path.join(ROOT, 'data', 'echo', 'sources'),
  catalogue: path.join(ROOT, 'data', 'echo', 'catalog.json'),
  staticDir: path.join(ROOT, 'static'),
  environment: path.join(ROOT, 'ENVIRONMENT'),
});

export const DEFAULT_USER_AGENT = 'EchoShelf/1.0 (https://www.liarscake.com)';
const MEDIA_TYPES = new Set(['movie', 'series', 'anime', 'manga', 'game', 'book', 'album']);
export const SOURCE_DIRECTORIES = Object.freeze({
  movie: 'movies',
  series: 'series',
  anime: 'anime',
  manga: 'manga',
  game: 'games',
  book: 'books',
  album: 'albums',
});
export const WORK_STATUSES = Object.freeze(['none', 'want', 'in_progress', 'done']);
const STATUS_ALIASES = new Map([
  ['none', 'none'],
  ['want', 'want'], ['想要', 'want'],
  ['in_progress', 'in_progress'], ['in-progress', 'in_progress'], ['watching', 'in_progress'], ['进行中', 'in_progress'],
  ['done', 'done'], ['watched', 'done'], ['completed', 'done'], ['回响', 'done'], ['看过', 'done'],
]);
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w780';

export class SyncError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SyncError';
  }
}

/** Parse the small KEY=value subset used by the git-ignored root ENVIRONMENT file. */
export function parseEnvironment(text) {
  const values = {};
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const invalid = (lineNumber, reason) => new SyncError('ENVIRONMENT 第 ' + (lineNumber + 1) + ' 行' + reason);

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    if (/^export\s+/.test(line)) line = line.replace(/^export\s+/, '');
    const equals = line.indexOf('=');
    if (equals < 1) throw invalid(index, '格式无效，应为 KEY=value');
    const key = line.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw invalid(index, '的变量名无效');
    const raw = line.slice(equals + 1).trim();
    let value = '';

    if (raw.startsWith('"')) {
      let closed = false;
      let cursor = 1;
      for (; cursor < raw.length; cursor += 1) {
        const character = raw[cursor];
        if (character === '\\') {
          cursor += 1;
          if (cursor >= raw.length) break;
          const escaped = raw[cursor];
          const escapes = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"', "'": "'", '$': '$' };
          value += Object.hasOwn(escapes, escaped) ? escapes[escaped] : '\\' + escaped;
        } else if (character === '"') {
          closed = true;
          break;
        } else {
          value += character;
        }
      }
      if (!closed) throw invalid(index, '的双引号没有闭合');
      const trailing = raw.slice(cursor + 1).trim();
      if (trailing && !trailing.startsWith('#')) throw invalid(index, '的双引号后存在多余内容');
    } else if (raw.startsWith("'")) {
      const closing = raw.indexOf("'", 1);
      if (closing < 0) throw invalid(index, '的单引号没有闭合');
      value = raw.slice(1, closing);
      const trailing = raw.slice(closing + 1).trim();
      if (trailing && !trailing.startsWith('#')) throw invalid(index, '的单引号后存在多余内容');
    } else {
      value = raw.replace(/\s+#.*$/, '').trim();
    }
    values[key] = value;
  }
  return values;
}

/** Read ENVIRONMENT on every run. A missing file is allowed for deployments using real env vars. */
export async function loadEnvironmentFile(file = PATHS.environment) {
  try {
    return parseEnvironment(await readFile(file, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return {};
    if (error instanceof SyncError) throw error;
    throw new SyncError('无法读取 ENVIRONMENT：' + (error && error.message ? error.message : '未知错误'));
  }
}

/** Values already present in the process environment take precedence over the file. */
export function resolveEnvironment(fileValues, ambient = process.env) {
  return { ...fileValues, ...ambient };
}

const asText = value => (typeof value === 'string' ? value.trim() : '');

/** Convert API prose to plain text without interpreting it as HTML. */
export function plainText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}

function roundOne(value) {
  return Math.round(Number(value) * 10) / 10;
}

function uniqueText(values, limit = Infinity) {
  const seen = new Set();
  const result = [];
  for (const raw of values || []) {
    const value = asText(String(raw)).replace(/\s+/g, ' ');
    const key = value.toLocaleLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

function extractYear(value) {
  const match = asText(value).match(/(?:^|\D)(\d{4})(?:\D|$)/);
  return match ? match[1] : '';
}

/** Normalize common catalogue date shapes to YYYY-MM-DD where possible. */
export function normalizeDate(value) {
  const raw = asText(value);
  if (!raw) return '';
  const iso = raw.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
  if (iso) return [iso[1], iso[2], iso[3]].filter(Boolean).join('-');
  // Open Library often writes English month names. Only parse that known shape;
  // permissive Date.parse would turn prose such as "circa 1984" into January 1.
  const monthName = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  const namedDate = new RegExp('^(?:' + monthName + '\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+' + monthName + '\\.?,?\\s+\\d{4})$', 'i');
  if (namedDate.test(raw)) {
    const parsed = Date.parse(raw.replace(/\./g, '') + ' UTC');
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  }
  return raw;
}

export function normalizeIsbn(value) {
  const isbn = String(value ?? '').trim().toUpperCase().replace(/[-\s]/g, '');
  if (/^\d{9}[\dX]$/.test(isbn) || /^\d{13}$/.test(isbn)) return isbn;
  throw new SyncError('ISBN 应为 10 位或 13 位，可包含连字符');
}

function validateEntryId(type, rawId) {
  const id = String(rawId ?? '').trim();
  if (!id) throw new SyncError('缺少 id');
  if (type === 'movie' || type === 'series') {
    if (!/^[1-9]\d*$/.test(id)) throw new SyncError('TMDB 编号应为正整数');
    return id;
  }
  if (type === 'anime' || type === 'manga') {
    if (!/^[1-9]\d*$/.test(id)) throw new SyncError('Bangumi 条目 ID 应为正整数');
    return id;
  }
  if (type === 'game') {
    return id;
  }
  if (type === 'book') return normalizeIsbn(id);
  if (!/^[1-9]\d*$/.test(id)) throw new SyncError('专辑 id 应为 Discogs release 编号（正整数）');
  return id;
}

/** Validate one source record and resolve convenience aliases to canonical ids. */
export function normalizeSourceEntry(entry, position = '条目') {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new SyncError(position + ' 不是对象');
  if (entry.type !== undefined && typeof entry.type !== 'string') throw new SyncError(position + ' 的 type 应为文本字符串');
  const type = asText(entry.type).toLowerCase();
  if (!MEDIA_TYPES.has(type)) {
    throw new SyncError(position + ' 的 type 应为 movie、series、anime、manga、game、book 或 album');
  }
  let id;
  try {
    id = validateEntryId(type, entry.id);
  } catch (error) {
    throw new SyncError(position + '：' + error.message);
  }
  if (entry.status !== undefined && typeof entry.status !== 'string') throw new SyncError(position + ' 的 status 应为文本字符串');
  const rawStatus = asText(entry.status).toLowerCase();
  const status = rawStatus ? STATUS_ALIASES.get(rawStatus) : 'none';
  if (!status) throw new SyncError(position + ' 的 status 应为 none、want、in_progress 或 done（也可填写想要、进行中、回响）');
  if (entry.overview !== undefined && typeof entry.overview !== 'string') throw new SyncError(position + ' 的 overview 应为文本字符串');
  if (entry.review !== undefined && typeof entry.review !== 'string') throw new SyncError(position + ' 的 review 应为文本字符串');
  if (entry.demo !== undefined && typeof entry.demo !== 'boolean') throw new SyncError(position + ' 的 demo 应为 true 或 false');
  const overview = typeof entry.overview === 'string' ? entry.overview.replace(/\r\n?/g, '\n').trim() : '';
  const review = typeof entry.review === 'string' ? entry.review.replace(/\r\n?/g, '\n').trim() : '';
  return { type, id, demo: entry.demo === true, status, review, overview };
}

/** Validate an in-memory source list. Markdown files are read through loadSourceEntries. */
export function normalizeSources(raw) {
  if (!raw || !Array.isArray(raw.items)) throw new SyncError('来源数据需要包含 items 数组');
  const seen = new Set();
  return raw.items.map((entry, index) => {
    const position = '第 ' + (index + 1) + ' 条';
    const normalized = normalizeSourceEntry(entry, position);
    const key = normalized.type + ':' + normalized.id;
    if (seen.has(key)) throw new SyncError(position + '重复：' + key);
    seen.add(key);
    return normalized;
  });
}

function decodeTomlBasicString(raw, position, key) {
  let value = '';
  const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  for (let cursor = 1; cursor < raw.length; cursor += 1) {
    const character = raw[cursor];
    if (character === '"') {
      const trailing = raw.slice(cursor + 1).trim();
      if (trailing && !trailing.startsWith('#')) throw new SyncError(position + ' 的 ' + key + ' 在引号后存在多余内容');
      return value;
    }
    if (character === '\n') throw new SyncError(position + ' 的 ' + key + ' 双引号没有闭合');
    if (character !== '\\') {
      value += character;
      continue;
    }
    cursor += 1;
    if (cursor >= raw.length) throw new SyncError(position + ' 的 ' + key + ' 转义不完整');
    const escaped = raw[cursor];
    if (Object.hasOwn(escapes, escaped)) {
      value += escapes[escaped];
      continue;
    }
    if (escaped === 'u' || escaped === 'U') {
      const digits = escaped === 'u' ? 4 : 8;
      const hex = raw.slice(cursor + 1, cursor + 1 + digits);
      if (!new RegExp('^[0-9a-fA-F]{' + digits + '}$').test(hex)) throw new SyncError(position + ' 的 ' + key + ' 含无效的 Unicode 转义');
      const codePoint = Number.parseInt(hex, 16);
      if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) throw new SyncError(position + ' 的 ' + key + ' 含无效的 Unicode 码点');
      value += String.fromCodePoint(codePoint);
      cursor += digits;
      continue;
    }
    throw new SyncError(position + ' 的 ' + key + ' 含不支持的转义：\\' + escaped);
  }
  throw new SyncError(position + ' 的 ' + key + ' 双引号没有闭合');
}

function decodeTomlLiteralString(raw, position, key) {
  const closing = raw.indexOf("'", 1);
  if (closing < 0) throw new SyncError(position + ' 的 ' + key + ' 单引号没有闭合');
  const trailing = raw.slice(closing + 1).trim();
  if (trailing && !trailing.startsWith('#')) throw new SyncError(position + ' 的 ' + key + ' 在引号后存在多余内容');
  return raw.slice(1, closing);
}

/** Parse the documented TOML-style front matter delimited by +++ lines. */
export function parseSourceToml(text, position = '来源文件') {
  const fields = {};
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!match) throw new SyncError(position + ' 的 front matter 第 ' + (index + 1) + ' 行应为 key = value');
    const key = match[1];
    if (Object.hasOwn(fields, key)) throw new SyncError(position + ' 的 front matter 重复字段：' + key);
    const raw = match[2].trim();
    let value;
    if (raw.startsWith('"')) {
      value = decodeTomlBasicString(raw, position, key);
    } else if (raw.startsWith("'")) {
      value = decodeTomlLiteralString(raw, position, key);
    } else {
      const bare = raw.replace(/\s+#.*$/, '').trim();
      if (!bare) throw new SyncError(position + ' 的 ' + key + ' 缺少值');
      if (bare === 'true' || bare === 'false') value = bare === 'true';
      else if (/^[1-9]\d*$/.test(bare)) value = bare;
      else if (/^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}/.test(bare)) value = bare;
      else throw new SyncError(position + ' 的 ' + key + ' 使用了不支持的 TOML 值；文本请使用引号');
    }
    fields[key] = value;
  }
  const allowed = new Set(['type', 'id', 'overview', 'status', 'demo']);
  for (const key of Object.keys(fields)) {
    if (!allowed.has(key)) throw new SyncError(position + ' 的 front matter 含未知字段：' + key);
  }
  return fields;
}

/** Parse one work file: front matter supplies metadata and the body is the review. */
export function parseSourceMarkdown(text, position = '来源文件') {
  const document = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = document.split('\n');
  if (lines[0].trim() !== '+++') throw new SyncError(position + ' 必须以 +++ 开头的 front matter 起始');
  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '+++') {
      closing = index;
      break;
    }
  }
  if (closing < 0) throw new SyncError(position + ' 的 front matter 缺少结尾 +++');
  const fields = parseSourceToml(lines.slice(1, closing).join('\n'), position);
  if (!Object.hasOwn(fields, 'type')) throw new SyncError(position + ' 的 front matter 缺少 type');
  if (!Object.hasOwn(fields, 'id')) throw new SyncError(position + ' 的 front matter 缺少 id');
  const review = lines.slice(closing + 1).join('\n').trim();
  return normalizeSourceEntry({
    type: fields.type,
    id: fields.id,
    overview: fields.overview ?? '',
    status: fields.status ?? '',
    demo: fields.demo,
    review,
  }, position);
}

async function findMarkdownFiles(directory, relative = '') {
  let entries;
  try {
    entries = await readdir(path.join(directory, relative), { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT' && !relative) throw new SyncError('来源目录不存在：' + directory);
    throw new SyncError('无法读取来源目录 ' + (relative || directory) + '：' + (error && error.message ? error.message : '未知错误'));
  }
  entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  const files = [];
  for (const entry of entries) {
    const child = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) files.push(...await findMarkdownFiles(directory, child));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(child);
  }
  return files;
}

/** Recursively load every Markdown work under data/echo/sources/. */
export async function loadSourceEntries(directory = PATHS.sourcesDir) {
  const files = await findMarkdownFiles(directory);
  const entries = [];
  const seen = new Map();
  for (const file of files) {
    const display = file.split(path.sep).join('/');
    let text;
    try {
      text = await readFile(path.join(directory, file), 'utf8');
    } catch (error) {
      throw new SyncError('无法读取 ' + display + '：' + (error && error.message ? error.message : '未知错误'));
    }
    const entry = parseSourceMarkdown(text, display);
    const key = entry.type + ':' + entry.id;
    if (seen.has(key)) throw new SyncError(display + ' 重复：' + key + '（已在 ' + seen.get(key) + ' 定义）');
    seen.set(key, display);
    entries.push(entry);
  }
  return entries;
}

async function request(url, ctx, { headers = {}, timeout = 25000, label = '网络', method = 'GET', body } = {}) {
  const fetchImpl = ctx.fetch || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetchImpl(String(url), {
      method,
      redirect: 'follow',
      signal: controller.signal,
      ...(body === undefined ? {} : { body }),
      headers: {
        'User-Agent': ctx.userAgent || DEFAULT_USER_AGENT,
        ...headers,
      },
    });
    if (!response.ok) {
      const status = response.status ? response.status + ' ' + (response.statusText || '') : '';
      throw new SyncError(label + ' 返回 HTTP ' + status.trim());
    }
    return response;
  } catch (error) {
    if (error instanceof SyncError) throw error;
    if (error && error.name === 'AbortError') throw new SyncError(label + ' 请求超时');
    throw new SyncError(label + ' 请求失败：' + (error && error.message ? error.message : '未知错误'));
  } finally {
    clearTimeout(timer);
  }
}

async function requestJson(url, ctx, options = {}) {
  const response = await request(url, ctx, {
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  });
  const body = await response.text();
  try {
    return JSON.parse(body);
  } catch {
    throw new SyncError((options.label || '数据源') + ' 返回了无法解析的 JSON');
  }
}

function tmdbCredentials(env) {
  const token = asText(env.TMDB_READ_ACCESS_TOKEN);
  const apiKey = asText(env.TMDB_API_KEY);
  if (!token && !apiKey) {
    throw new SyncError('缺少 TMDB_READ_ACCESS_TOKEN（推荐）或 TMDB_API_KEY');
  }
  return { token, apiKey };
}

async function tmdbDetails(kind, id, language, credentials, ctx) {
  const endpoint = kind === 'movie' ? 'movie' : 'tv';
  const url = new URL('https://api.themoviedb.org/3/' + endpoint + '/' + id);
  url.searchParams.set('language', language);
  url.searchParams.set('append_to_response', 'credits');
  const headers = {};
  if (credentials.token) headers.Authorization = 'Bearer ' + credentials.token;
  else url.searchParams.set('api_key', credentials.apiKey);
  return requestJson(url, ctx, { headers, label: 'TMDB' });
}

function tmdbRating(data) {
  const votes = Number(data.vote_count) || 0;
  const value = Number(data.vote_average);
  if (votes <= 0 || !Number.isFinite(value) || value <= 0) return null;
  return { value: roundOne(value), scale: 10, votes };
}

function minutesLabel(minutes) {
  const total = Number(minutes);
  if (!Number.isFinite(total) || total <= 0) return '';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return rest + ' 分钟';
  return hours + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '');
}

/** TMDB movie or TV details by numeric TMDB id. */
export async function fetchTmdb(entry, ctx) {
  const id = validateEntryId(entry.type, entry.id);
  const credentials = tmdbCredentials(ctx.env || {});
  const language = asText(ctx.env && ctx.env.TMDB_LANGUAGE) || 'zh-CN';
  const data = await tmdbDetails(entry.type, id, language, credentials, ctx);

  let fallback = {};
  if (!asText(data.overview) && language.toLowerCase() !== 'en-us') {
    try {
      fallback = await tmdbDetails(entry.type, id, 'en-US', credentials, ctx);
    } catch (error) {
      if (ctx.onNote) ctx.onNote('英文简介补充失败：' + error.message);
    }
  }

  const isMovie = entry.type === 'movie';
  const title = asText(data.title ?? data.name) || asText(fallback.title ?? fallback.name);
  if (!title) throw new SyncError('TMDB 没有返回可用的标题');
  const originalTitle = asText(data.original_title ?? data.original_name);
  const localizedOverview = asText(data.overview);
  const overview = localizedOverview || asText(fallback.overview);
  const date = normalizeDate(isMovie ? data.release_date : data.first_air_date);
  const genres = uniqueText((data.genres || []).map(genre => genre && genre.name));
  const posterPath = asText(data.poster_path) || asText(fallback.poster_path);
  const sourceUrl = 'https://www.themoviedb.org/' + (isMovie ? 'movie' : 'tv') + '/' + id;

  let creator = '';
  const details = [];
  if (isMovie) {
    const crew = (data.credits && Array.isArray(data.credits.crew)) ? data.credits.crew : [];
    creator = uniqueText(crew.filter(person => person && person.job === 'Director').map(person => person.name)).join('、');
    const runtime = minutesLabel(data.runtime);
    if (runtime) details.push({ label: '片长', value: runtime });
  } else {
    creator = uniqueText((data.created_by || []).map(person => person && person.name)).join('、');
    const span = [];
    if (Number(data.number_of_seasons) > 0) span.push(Number(data.number_of_seasons) + ' 季');
    if (Number(data.number_of_episodes) > 0) span.push(Number(data.number_of_episodes) + ' 集');
    if (span.length) details.push({ label: '篇幅', value: span.join(' · ') });
  }

  return {
    id: entry.type + ':' + id,
    type: entry.type,
    source: 'tmdb',
    sourceName: 'TMDB',
    sourceId: id,
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : '',
    creatorRole: isMovie ? '导演' : '主创',
    creator,
    overview,
    date,
    year: extractYear(date),
    rating: tmdbRating(data),
    genres,
    details,
    sourceUrl,
    coverRemote: posterPath ? TMDB_IMAGE_BASE + (posterPath.startsWith('/') ? posterPath : '/' + posterPath) : '',
  };
}

function infoboxValue(infobox, keys) {
  if (!Array.isArray(infobox)) return '';
  const entry = infobox.find(item => item && keys.includes(asText(item.key)));
  if (!entry) return '';
  const values = Array.isArray(entry.value) ? entry.value : [entry.value];
  return values.map(value => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object') return asText(value.v ?? value.value);
    return '';
  }).filter(Boolean).join('、');
}

/** Bangumi lookup for ACG sub-kinds: anime uses type 2 and manga uses book type 1 with platform 漫画. */
export async function fetchBangumi(entry, ctx) {
  const kind = entry.type;
  const id = validateEntryId(kind, entry.id);
  const data = await requestJson('https://api.bgm.tv/v0/subjects/' + id, ctx, { label: 'Bangumi' });
  const platform = asText(data.platform);
  const metaTags = Array.isArray(data.meta_tags) ? data.meta_tags : [];
  if (kind === 'anime' && Number(data.type) !== 2) {
    throw new SyncError('Bangumi 条目不是动画类型（type=2）');
  }
  if (kind === 'manga' && (Number(data.type) !== 1 || !(platform === '漫画' || metaTags.includes('漫画')))) {
    throw new SyncError('Bangumi 条目不是漫画类型');
  }
  const originalTitle = asText(data.name);
  const localizedTitle = asText(data.name_cn);
  const title = localizedTitle || originalTitle;
  if (!title) throw new SyncError('Bangumi 没有返回可用的标题');

  let creator = '';
  let creatorRole = '';
  let studio = '';
  if (kind === 'anime') {
    const director = infoboxValue(data.infobox, ['导演', '监督', '总导演', '总监督']);
    studio = infoboxValue(data.infobox, ['动画制作', '制作公司']);
    creator = director || studio;
    creatorRole = director ? '导演' : studio ? '动画制作' : '';
  } else {
    const authors = uniqueText([
      infoboxValue(data.infobox, ['原作']),
      infoboxValue(data.infobox, ['作画']),
      infoboxValue(data.infobox, ['作者']),
    ]);
    creator = authors.join('、');
    creatorRole = creator ? '作者' : '';
  }
  let date = normalizeDate(data.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const rawDate = infoboxValue(data.infobox, kind === 'anime' ? ['放送开始', '上映日'] : ['发售日', '连载开始', '开始']);
    const match = rawDate.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (match) date = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
  }

  const rawRating = Number(data.rating && data.rating.score);
  const votes = Number(data.rating && data.rating.total) || 0;
  const rating = Number.isFinite(rawRating) && rawRating > 0 && votes > 0
    ? { value: roundOne(rawRating), scale: 10, votes, source: 'Bangumi' }
    : null;
  const rank = Number(data.rating && data.rating.rank) || 0;
  const tags = (Array.isArray(data.tags) ? data.tags : [])
    .filter(tag => tag && tag.name && Number(tag.count) > 0)
    .sort((a, b) => Number(b.count) - Number(a.count));
  const genres = uniqueText(tags.map(tag => tag.name), 4);
  if (!genres.length) genres.push(...uniqueText(data.meta_tags || [], 4));

  const details = [];
  const episodes = Number(data.eps) || Number(data.total_episodes) || 0;
  if (kind === 'anime') {
    if (platform) details.push({ label: '形式', value: platform });
    if (episodes) details.push({ label: '集数', value: episodes + ' 集' });
    if (studio) details.push({ label: '动画制作', value: studio });
  } else {
    const publisher = infoboxValue(data.infobox, ['出版社']);
    const magazine = infoboxValue(data.infobox, ['连载杂志']);
    const volumes = Number(data.volumes) || 0;
    if (publisher) details.push({ label: '出版社', value: publisher });
    if (magazine) details.push({ label: '连载杂志', value: magazine });
    if (volumes) details.push({ label: '册数', value: volumes + ' 册' });
    if (episodes) details.push({ label: '话数', value: episodes + ' 话' });
  }
  if (rank > 0) details.push({ label: 'Bangumi 排名', value: '#' + rank });
  const images = data.images || {};
  const coverRemote = asText(images.large) || asText(images.medium) || asText(images.common) || '';

  return {
    id: kind + ':' + id,
    type: kind,
    source: 'bangumi',
    sourceName: 'Bangumi',
    sourceId: id,
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : '',
    creatorRole,
    creator,
    overview: plainText(data.summary),
    date,
    year: extractYear(date),
    rating,
    genres,
    details,
    sourceUrl: 'https://bgm.tv/subject/' + id,
    coverRemote,
  };
}

/** RAWG game lookup using an API key in the query string. */
export async function fetchRawg(entry, ctx) {
  const id = validateEntryId('game', entry.id);
  const env = ctx.env || {};
  const apiKey = asText(env.RAWG_API_TOKEN) || asText(env.RAWG_API_KEY) || asText(env.RAWG_KEY);
  if (!apiKey) throw new SyncError('缺少 RAWG_API_TOKEN 或 RAWG_API_KEY（RAWG API Key）');
  const url = new URL('https://api.rawg.io/api/games/' + id);
  url.searchParams.set('key', apiKey);
  const data = await requestJson(url, ctx, { label: 'RAWG' });
  const title = asText(data.name);
  if (!title) throw new SyncError('RAWG 没有返回可用的游戏标题');
  const originalTitle = asText(data.name_original);
  const date = normalizeDate(data.released);
  const rawRating = Number(data.rating);
  const votes = Number(data.ratings_count) || 0;
  const rating = Number.isFinite(rawRating) && rawRating > 0
    ? { value: roundOne(rawRating), scale: 5, votes, source: 'RAWG' }
    : null;
  const genres = uniqueText([
    ...(Array.isArray(data.genres) ? data.genres : []).map(genre => asText(genre && genre.name)),
    ...(Array.isArray(data.tags) ? data.tags : []).map(tag => asText(tag && tag.name)),
  ], 4);
  const developers = uniqueText((Array.isArray(data.developers) ? data.developers : []).map(company => asText(company && company.name)));
  const publishers = uniqueText((Array.isArray(data.publishers) ? data.publishers : []).map(company => asText(company && company.name)));
  const creatorRole = developers.length ? '开发商' : publishers.length ? '发行商' : '';
  const creator = (developers.length ? developers : publishers).join('、');
  const details = [];
  const platforms = uniqueText((Array.isArray(data.platforms) ? data.platforms : []).map(item => asText(item && item.platform && item.platform.name)), 3);
  if (platforms.length) details.push({ label: '平台', value: platforms.join('、') });
  const metacritic = Number(data.metacritic) || 0;
  if (metacritic > 0) details.push({ label: 'Metacritic', value: metacritic + ' / 100' });
  const slug = asText(data.slug);
  return {
    id: 'game:' + id,
    type: 'game',
    source: 'rawg',
    sourceName: 'RAWG',
    sourceId: id,
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : '',
    creatorRole,
    creator,
    overview: plainText(asText(data.description_raw) || asText(data.description)),
    date,
    year: extractYear(date),
    rating,
    genres,
    details,
    sourceUrl: slug ? 'https://rawg.io/games/' + slug : 'https://rawg.io/games/' + id,
    coverRemote: asText(data.background_image),
  };
}

function compactIsbn(value) {
  return String(value ?? '').replace(/[\s-]/g, '');
}

async function googleBooksVolume(isbn, ctx) {
  try {
    const url = new URL('https://www.googleapis.com/books/v1/volumes');
    url.searchParams.set('q', 'isbn:' + isbn);
    url.searchParams.set('maxResults', '5');
    const key = asText(ctx.env && ctx.env.GOOGLE_BOOKS_API_KEY);
    if (key) url.searchParams.set('key', key);
    const data = await requestJson(url, ctx, { label: 'Google Books' });
    const volumes = Array.isArray(data.items) ? data.items : [];
    const match = volumes.find(volume => {
      const identifiers = (volume && volume.volumeInfo && volume.volumeInfo.industryIdentifiers) || [];
      return identifiers.some(identifier => compactIsbn(identifier.identifier) === isbn);
    }) || volumes[0];
    return {
      volume: match && match.volumeInfo
        ? { ...match.volumeInfo, id: match.id || match.volumeInfo.id }
        : null,
      error: '',
    };
  } catch (error) {
    return { volume: null, error: error.message };
  }
}

/** Hardcover catalog rating (0–5) for the work behind an ISBN edition. */
export async function fetchHardcoverRating(isbn, ctx) {
  const env = ctx.env || {};
  const configured = asText(env.HARDCOVER_TOKEN) || asText(env.HARDCOVER_API_KEY);
  if (!configured) return { rating: null, note: '未配置 HARDCOVER_TOKEN，Hardcover 评分留空' };
  const token = configured.replace(/^Bearer\s+/i, '').trim();
  if (!token) return { rating: null, note: 'Hardcover 令牌为空，评分留空' };

  const field = isbn.length === 13 ? 'isbn_13' : 'isbn_10';
  const query = [
    'query HardcoverRating($isbn: String!) {',
    '  editions(where: {' + field + ': {_eq: $isbn}}, limit: 10) {',
    '    id',
    '    book {',
    '      id',
    '      title',
    '      slug',
    '      rating',
    '      ratings_count',
    '    }',
    '  }',
    '}',
  ].join('\n');
  const payload = await requestJson('https://api.hardcover.app/v1/graphql', ctx, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables: { isbn } }),
    label: 'Hardcover',
  });
  if (Array.isArray(payload.errors) && payload.errors.length) {
    const message = asText(payload.errors[0] && payload.errors[0].message) || '未知错误';
    throw new SyncError('Hardcover GraphQL 错误：' + message);
  }
  const editions = payload && payload.data && Array.isArray(payload.data.editions) ? payload.data.editions : [];
  if (!editions.length) return { rating: null, note: 'Hardcover 未收录该 ISBN，评分留空' };

  const candidates = editions
    .map(edition => edition && edition.book)
    .filter(book => book && Number.isFinite(Number(book.rating)) && Number(book.rating) > 0)
    .sort((a, b) => Number(b.ratings_count || 0) - Number(a.ratings_count || 0));
  if (!candidates.length) return { rating: null, note: 'Hardcover 暂无可用评分' };
  const best = candidates[0];
  return {
    rating: {
      value: roundOne(best.rating),
      scale: 5,
      votes: Number(best.ratings_count) || 0,
      source: 'Hardcover',
    },
    note: '',
  };
}

async function openLibraryBook(isbn, ctx) {
  const edition = await requestJson('https://openlibrary.org/isbn/' + encodeURIComponent(isbn) + '.json', ctx, {
    label: 'Open Library',
  });
  if (!edition || typeof edition !== 'object' || !edition.title) throw new SyncError('Open Library 没有这本 ISBN 的记录');

  let work = {};
  const workKey = edition.works && edition.works[0] && asText(edition.works[0].key);
  if (workKey) {
    try {
      work = await requestJson('https://openlibrary.org' + workKey + '.json', ctx, { label: 'Open Library' });
    } catch (error) {
      if (ctx.onNote) ctx.onNote('作品详情补充失败：' + error.message);
    }
  }

  const authors = [];
  for (const author of (edition.authors || []).slice(0, 5)) {
    if (!author) continue;
    if (author.name) {
      authors.push(author.name);
      continue;
    }
    const key = asText(author.key);
    if (!key) continue;
    try {
      const person = await requestJson('https://openlibrary.org' + key + '.json', ctx, { label: 'Open Library' });
      if (person && person.name) authors.push(person.name);
    } catch (error) {
      if (ctx.onNote) ctx.onNote('作者信息补充失败：' + error.message);
    }
  }

  const rawDescription = work.description;
  const description = typeof rawDescription === 'string'
    ? rawDescription
    : rawDescription && typeof rawDescription.value === 'string' ? rawDescription.value : '';
  const coverId = (edition.covers || []).find(value => Number.isInteger(value) && value > 0);
  const coverRemote = coverId
    ? 'https://covers.openlibrary.org/b/id/' + coverId + '-L.jpg?default=false'
    : '';

  return {
    title: asText(edition.title),
    authors: uniqueText(authors).join('、'),
    overview: plainText(description),
    date: normalizeDate(edition.publish_date),
    pages: Number(edition.number_of_pages) || null,
    publisher: uniqueText(edition.publishers || []).join('、'),
    subjects: uniqueText(work.subjects || [], 5),
    coverRemote,
  };
}

/** Open Library supplies the bibliographic record; Google Books can enrich its rating or fill gaps. */
export async function fetchBook(entry, ctx) {
  const isbn = validateEntryId('book', entry.id);
  const googleTask = googleBooksVolume(isbn, ctx);
  const hardcoverTask = fetchHardcoverRating(isbn, ctx).catch(error => ({
    rating: null,
    note: 'Hardcover 评分获取失败（' + error.message + '），已忽略',
  }));
  let book = null;
  let openLibraryError = '';
  try {
    book = await openLibraryBook(isbn, ctx);
  } catch (error) {
    openLibraryError = error.message;
  }
  const [google, hardcover] = await Promise.all([googleTask, hardcoverTask]);
  if (hardcover.note && ctx.onNote) ctx.onNote(hardcover.note);

  if (!book && !google.volume) {
    throw new SyncError('图书查询失败：' + openLibraryError + '；Google Books：' + (google.error || '未找到该 ISBN'));
  }
  if (book && !google.volume && google.error && ctx.onNote) {
    ctx.onNote('Google Books 暂不可用（' + google.error + '），评分留空');
  }

  const volume = google.volume || {};
  const title = (book && book.title) || asText(volume.title);
  if (!title) throw new SyncError('图书数据源没有返回可用标题');
  const overview = (book && book.overview) || plainText(volume.description);
  const openLibraryUrl = 'https://openlibrary.org/isbn/' + isbn;
  const googleUrl = asText(volume.infoLink).startsWith('https://')
    ? volume.infoLink
    : 'https://books.google.com/books?id=' + encodeURIComponent(asText(volume.id));
  const sourceUrl = book ? openLibraryUrl : googleUrl;
  const ratingValue = Number(volume.averageRating);
  const googleRating = Number.isFinite(ratingValue) && ratingValue > 0
    ? {
        value: roundOne(ratingValue),
        scale: 5,
        votes: Number(volume.ratingsCount) || 0,
        source: 'Google Books',
      }
    : null;
  // Hardcover is the preferred book rating source; Google Books remains the fallback.
  const rating = hardcover.rating || googleRating;
  const pages = Number(book && book.pages) || Number(volume.pageCount) || null;
  const publisher = (book && book.publisher) || asText(volume.publisher);
  const genres = book && book.subjects.length
    ? book.subjects
    : uniqueText(volume.categories || [], 5);
  const googleCover = asText(volume.imageLinks && volume.imageLinks.thumbnail).replace(/^http:/, 'https:');
  const coverRemote = (book && book.coverRemote) || googleCover || 'https://covers.openlibrary.org/b/isbn/' + isbn + '-L.jpg?default=false';
  const details = [];
  if (pages) details.push({ label: '页数', value: pages + ' 页' });
  if (publisher) details.push({ label: '出版社', value: publisher });

  return {
    id: 'book:' + isbn,
    type: 'book',
    source: book ? 'openlibrary' : 'googlebooks',
    sourceName: book ? 'Open Library' : 'Google Books',
    sourceId: isbn,
    title,
    originalTitle: '',
    creatorRole: '作者',
    creator: (book && book.authors) || uniqueText(volume.authors || []).join('、'),
    overview,
    overviewSource: overview ? (book && book.overview
      ? { name: 'Open Library', url: openLibraryUrl }
      : { name: 'Google Books', url: googleUrl }) : null,
    date: normalizeDate((book && book.date) || volume.publishedDate),
    year: extractYear((book && book.date) || volume.publishedDate),
    rating,
    genres,
    details,
    sourceUrl,
    coverRemote,
  };
}

/** Discogs release lookup, authenticated with a personal access token. */
export async function fetchAlbum(entry, ctx) {
  const id = validateEntryId('album', entry.id);
  const env = ctx.env || {};
  const configured = asText(env.DISCOGS_TOKEN) || asText(env.DISCOGS_API_TOKEN);
  if (!configured) throw new SyncError('缺少 DISCOGS_TOKEN（Discogs 个人访问令牌）');
  const token = configured.replace(/^Discogs\s+token=/i, '').trim();
  if (!token) throw new SyncError('Discogs 令牌为空');
  const authorization = 'Discogs token=' + token;
  const data = await requestJson('https://api.discogs.com/releases/' + id, ctx, {
    headers: { Authorization: authorization },
    label: 'Discogs',
  });
  const title = asText(data.title);
  if (!title) throw new SyncError('Discogs 没有返回可用的专辑标题');
  const artistCredit = (data.artists || []).map(artist => {
    if (!artist) return '';
    return (asText(artist.name) || asText(artist.anv)) + asText(artist.join);
  }).join('').trim();
  const genres = uniqueText([...(data.styles || []), ...(data.genres || [])], 4);
  const rawRating = data.community && data.community.rating ? Number(data.community.rating.average) : NaN;
  const votes = data.community && data.community.rating ? Number(data.community.rating.count) || 0 : 0;
  const rating = Number.isFinite(rawRating) && rawRating > 0 && votes > 0
    ? {
        value: roundOne(rawRating),
        scale: 5,
        votes,
      }
    : null;
  const date = normalizeDate(asText(data.released) || (data.year ? String(data.year) : ''));
  const details = [];
  const firstFormat = (data.formats || []).find(format => format && format.name);
  if (firstFormat) {
    const format = uniqueText([firstFormat.name, ...(firstFormat.descriptions || [])]).join(' · ');
    if (format) details.push({ label: '版本', value: format });
  }
  const firstLabel = (data.labels || []).find(label => label && label.name);
  if (firstLabel) {
    const label = [asText(firstLabel.name), asText(firstLabel.catno)].filter(Boolean).join(' · ');
    details.push({ label: '厂牌', value: label });
  }
  const images = Array.isArray(data.images) ? data.images : [];
  const primaryImage = images.find(image => image && image.type === 'primary') || images[0];
  const coverRemote = asText(primaryImage && primaryImage.uri) || asText(data.thumb);
  const sourceUrl = asText(data.uri).startsWith('https://')
    ? data.uri
    : 'https://www.discogs.com/release/' + id;
  return {
    id: 'album:' + id,
    type: 'album',
    source: 'discogs',
    sourceName: 'Discogs',
    sourceId: id,
    title,
    originalTitle: '',
    creatorRole: '艺人',
    creator: artistCredit,
    overview: plainText(data.notes),
    date,
    year: extractYear(date),
    rating,
    genres,
    details,
    sourceUrl,
    coverRemote,
    coverHeaders: { Authorization: authorization },
  };
}

async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function imageExtension(contentType) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  return {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
  }[mime] || '';
}

/** Read pixel dimensions from common cover formats without an image dependency. */
export function imageDimensions(bytes, extension) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10) return null;
  if (extension === 'png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (bytes.length < 24) return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (extension === 'gif') {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (extension === 'jpg' && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      let marker = bytes[offset + 1];
      while (marker === 0xff && offset + 2 < bytes.length) {
        offset += 1;
        marker = bytes[offset + 1];
      }
      offset += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2) break;
      if (sof.has(marker) && offset + 7 <= bytes.length) {
        return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
      }
      offset += length;
    }
    return null;
  }
  if (extension === 'webp' && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP' && bytes.length >= 30) {
    const chunk = bytes.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X') {
      return {
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
      };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

/** Download a cover once; later runs keep the cached file unless --force-covers is set. */
export async function cacheCover(key, remote, oldCover, ctx, sourceHeaders = {}) {
  const staticDir = ctx.staticDir || PATHS.staticDir;
  if (oldCover && oldCover.src && !ctx.forceCovers) {
    const oldFile = path.join(staticDir, oldCover.src.replace(/^\//, ''));
    if (await fileExists(oldFile)) {
      if (oldCover.width && oldCover.height) return oldCover;
      const dimensions = imageDimensions(await readFile(oldFile), path.extname(oldFile).slice(1).toLowerCase());
      return dimensions ? { ...oldCover, ...dimensions } : oldCover;
    }
  }
  const response = await request(remote, ctx, {
    timeout: 30000,
    label: '封面',
    headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', ...sourceHeaders },
  });
  const contentType = response.headers.get('content-type');
  const extension = imageExtension(contentType);
  if (!extension) throw new SyncError('封面服务器返回的不是支持的图片格式（' + (contentType || '未知类型') + '）');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new SyncError('封面文件为空');
  if (bytes.length > 20 * 1024 * 1024) throw new SyncError('封面文件超过 20 MB');
  const folder = path.join(staticDir, 'echo', 'covers');
  await mkdir(folder, { recursive: true });
  const fileName = key + '.' + extension;
  const target = path.join(folder, fileName);
  const temporary = target + '.tmp-' + process.pid;
  await writeFile(temporary, bytes);
  await rename(temporary, target);
  if (oldCover && oldCover.src && oldCover.src !== '/echo/covers/' + fileName) {
    const oldFile = path.join(staticDir, oldCover.src.replace(/^\//, ''));
    if (path.dirname(path.resolve(oldFile)) === path.resolve(folder)) await unlink(oldFile).catch(() => {});
  }
  const dimensions = imageDimensions(bytes, extension);
  return {
    src: '/echo/covers/' + fileName,
    source: new URL(remote).hostname,
    ...(dimensions || {}),
  };
}

const providers = {
  movie: fetchTmdb,
  series: fetchTmdb,
  anime: fetchBangumi,
  manga: fetchBangumi,
  game: fetchRawg,
  book: fetchBook,
  album: fetchAlbum,
};

function coverKey(item) {
  if (item.type === 'album') return 'album-' + item.sourceId.toLowerCase();
  return item.type + '-' + String(item.sourceId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const MANUAL_OVERVIEW_SOURCE = Object.freeze({ name: '站主手动补充', url: '', manual: true });

/** Merge personal Markdown fields and cache the fetched synopsis for offline restoration. */
function applyPersonalFields(item, entry) {
  item.demo = entry.demo;
  item.status = entry.status;
  item.review = entry.review;
  const manual = item.overviewSource && item.overviewSource.manual;
  if (entry.overview) {
    if (!manual && typeof item.overview === 'string') {
      item.remoteOverview = item.overview;
      if (item.overviewSource) item.remoteOverviewSource = { ...item.overviewSource };
      else delete item.remoteOverviewSource;
    }
    item.overview = entry.overview;
    item.overviewSource = { ...MANUAL_OVERVIEW_SOURCE };
  } else if (manual) {
    if (typeof item.remoteOverview === 'string') item.overview = item.remoteOverview;
    if (item.remoteOverviewSource) item.overviewSource = { ...item.remoteOverviewSource };
    else delete item.overviewSource;
    delete item.remoteOverview;
    delete item.remoteOverviewSource;
  } else {
    delete item.remoteOverview;
    delete item.remoteOverviewSource;
  }
  return item;
}

/** Drop per-field provenance repeated by older cached records. */
function normalizeCachedItem(item) {
  const normalized = { ...item };
  if (normalized.type !== 'book' && !(normalized.overviewSource && normalized.overviewSource.manual)) {
    delete normalized.overviewSource;
  }
  if (normalized.rating && normalized.rating.source === normalized.sourceName) {
    const { source, ...rating } = normalized.rating;
    normalized.rating = rating;
  }
  if (!WORK_STATUSES.includes(normalized.status)) normalized.status = 'none';
  if (typeof normalized.review !== 'string') normalized.review = '';
  if (typeof normalized.overview !== 'string') normalized.overview = '';
  delete normalized.completedAt;
  return normalized;
}

async function readJsonFile(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (fallback !== null && error && error.code === 'ENOENT') return fallback;
    throw new SyncError(path.basename(file) + ' 不是有效的 JSON：' + error.message);
  }
}

/** Parse command-line flags; API access is opt-in. */
export function parseSyncOptions(args = []) {
  const list = Array.from(args);
  if (list.includes('--help') || list.includes('-h')) return { help: true, fetchWithApi: false, forceCovers: false };
  const allowed = new Set(['--fetch-with-api', '-f', '--force-covers']);
  const unknown = list.filter(arg => !allowed.has(arg));
  if (unknown.length) throw new SyncError('未知参数：' + unknown.join(' ') + '。使用 --help 查看说明。');
  const fetchWithApi = list.includes('--fetch-with-api') || list.includes('-f');
  const forceCovers = list.includes('--force-covers');
  if (forceCovers && !fetchWithApi) throw new SyncError('--force-covers 只能与 --fetch-with-api 或 -f 一起使用');
  return { help: false, fetchWithApi, forceCovers };
}

function helpText() {
  return [
    '回响 · 数据同步',
    '',
    '用法：',
    '  node scripts/echo/sync.mjs [--fetch-with-api | -f] [--force-covers]',
    '',
    '默认模式：只读取 Markdown 并更新已有 catalog.json 中的评价、状态、手动简介等个人属性，不请求 API。',
    '抓取模式：加 --fetch-with-api 或 -f 时调用各数据源 API，刷新元数据并同步个人属性。',
    '',
    '输入：data/echo/sources/ 下的全部 Markdown（一件作品一个 .md）',
    '输出：data/echo/catalog.json 与 static/echo/covers/',
    '凭据：自动读取根目录 ENVIRONMENT（KEY=value；真实环境变量优先）',
    '',
    '环境变量：',
    '  TMDB_READ_ACCESS_TOKEN  TMDB v4 API 读取令牌（推荐）',
    '  TMDB_API_KEY           TMDB v3 API Key（与上一项二选一）',
    '  TMDB_LANGUAGE          可选，默认 zh-CN',
    '  GOOGLE_BOOKS_API_KEY   可选，用于补充图书评分',
    '  HARDCOVER_TOKEN        Hardcover API Token（read:catalog），优先提供图书评分',
    '  DISCOGS_TOKEN          Discogs 个人访问令牌（音乐必填）',
    '  RAWG_API_TOKEN         RAWG API Key（游戏必填，也兼容 RAWG_API_KEY / RAWG_KEY）',
    '  ECHO_USER_AGENT        可选，发送给 Bangumi、Discogs 与 RAWG 的自定义 User-Agent',
    '',
    '选项：',
    '  --fetch-with-api, -f  使用 API 重新抓取全部作品元数据，并更新个人属性',
    '  --force-covers        即使本地已有封面也重新下载（需同时使用 --fetch-with-api 或 -f）',
    '  --help                显示本说明',
  ].join('\n');
}

export async function syncEcho(options = {}) {
  const fetchWithApi = options.fetchWithApi === true;
  if (options.forceCovers && !fetchWithApi) throw new SyncError('--force-covers 只能与 --fetch-with-api 或 -f 一起使用');
  const fetchImpl = options.fetch || globalThis.fetch;
  const sourcesDir = options.sourcesDir || PATHS.sourcesDir;
  const cataloguePath = options.cataloguePath || PATHS.catalogue;
  const entries = await loadSourceEntries(sourcesDir);
  const previous = await readJsonFile(cataloguePath, { items: [] });
  const oldItems = new Map((Array.isArray(previous.items) ? previous.items : []).map(item => [item.id, item]));
  const baseContext = {
    env: options.env || process.env,
    fetch: fetchImpl,
    forceCovers: Boolean(options.forceCovers),
    staticDir: options.staticDir || PATHS.staticDir,
    userAgent: asText(options.env && options.env.ECHO_USER_AGENT) || DEFAULT_USER_AGENT,
  };
  const items = [];
  const warnings = [];
  let updated = 0;
  let reused = 0;

  if (!fetchWithApi) {
    for (const entry of entries) {
      const id = entry.type + ':' + entry.id;
      const old = oldItems.get(id);
      if (options.onProgress) options.onProgress('fetch-local', entry);
      if (old) {
        const cached = { ...old };
        delete cached.completedAt;
        const item = applyPersonalFields(cached, entry);
        items.push(item);
        updated += 1;
        if (options.onProgress) options.onProgress('local', item, []);
      } else {
        const message = 'catalog.json 中没有该作品的缓存；请使用 --fetch-with-api 或 -f 首次抓取';
        warnings.push(id + '：' + message);
        if (options.onProgress) options.onProgress('failed', entry, [message]);
      }
    }
  } else {
    for (const entry of entries) {
      const id = entry.type + ':' + entry.id;
      const old = oldItems.get(id);
      const notes = [];
      const ctx = { ...baseContext, onNote: note => notes.push(note) };
      if (options.onProgress) options.onProgress('fetch', entry);
      try {
        const fresh = await providers[entry.type](entry, ctx);
        const { coverRemote, coverHeaders, ...item } = fresh;
        applyPersonalFields(item, entry);
        const key = coverKey(item);
        if (coverRemote) {
          try {
            item.cover = await cacheCover(key, coverRemote, old && old.cover, ctx, coverHeaders);
          } catch (error) {
            item.cover = old && old.cover ? old.cover : null;
            const message = item.cover ? '新封面下载失败，保留旧封面：' + error.message : '封面下载失败：' + error.message;
            warnings.push(id + '：' + message);
            notes.push(message);
          }
        } else {
          item.cover = null;
        }
        items.push(item);
        updated += 1;
        if (options.onProgress) options.onProgress('updated', item, notes);
      } catch (error) {
        const message = error && error.message ? error.message : '未知错误';
        if (old) {
          const kept = applyPersonalFields(normalizeCachedItem(old), entry);
          items.push(kept);
          reused += 1;
          warnings.push(id + '：' + message + '；沿用上次缓存');
          if (options.onProgress) options.onProgress('reused', kept, [message + '；沿用上次缓存']);
        } else {
          warnings.push(id + '：' + message);
          if (options.onProgress) options.onProgress('failed', entry, [message]);
        }
      }
    }
  }

  const catalogue = {
    version: 1,
    generateTime: new Date().toISOString(),
    items,
  };
  await mkdir(path.dirname(cataloguePath), { recursive: true });
  const temporary = cataloguePath + '.tmp-' + process.pid;
  await writeFile(temporary, JSON.stringify(catalogue, null, 2) + '\n', 'utf8');
  await rename(temporary, cataloguePath);
  return {
    mode: fetchWithApi ? 'api' : 'local',
    catalogue,
    warnings,
    updated,
    reused,
    failed: entries.length - items.length,
    entries,
  };
}

async function main() {
  const options = parseSyncOptions(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  if (typeof fetch !== 'function') throw new SyncError('需要 Node.js 22 或更新版本（内置 fetch）');

  const environment = resolveEnvironment(await loadEnvironmentFile());
  const labels = { movie: '电影', series: '剧集', anime: '番剧', manga: '漫画', game: '游戏', book: '书籍', album: '音乐' };
  console.log(options.fetchWithApi
    ? '正在同步「回响」（API 抓取模式）…'
    : '正在同步「回响」（本地个人属性模式，不请求 API）…');
  const result = await syncEcho({
    env: environment,
    fetchWithApi: options.fetchWithApi,
    forceCovers: options.forceCovers,
    onProgress(status, value, notes = []) {
      if (status === 'local') {
        console.log('  ↻ ' + (labels[value.type] || value.type) + '  ' + value.title + '（本地属性已更新）');
      } else if (status === 'updated') {
        console.log('  ✓ ' + (labels[value.type] || value.type) + '  ' + value.title + '  [' + value.sourceName + ']');
        for (const note of notes) console.log('     · ' + note);
      } else if (status === 'reused') {
        console.log('  ↺ ' + (labels[value.type] || value.type) + '  ' + value.title + '（沿用缓存）');
        for (const note of notes) console.log('     · ' + note);
      } else if (status === 'failed') {
        console.log('  ✗ ' + value.type + ' ' + value.id + '：' + notes.join('；'));
      }
    },
  });
  console.log('');
  console.log(result.mode === 'api'
    ? '完成：抓取更新 ' + result.updated + ' 件，沿用 ' + result.reused + ' 件，失败 ' + result.failed + ' 件。'
    : '完成：本地更新 ' + result.updated + ' 件，失败 ' + result.failed + ' 件；未调用任何数据源 API。');
  console.log('已写入 ' + path.relative(ROOT, PATHS.catalogue));
  if (result.failed > 0) {
    console.error('有 ' + result.failed + ' 条新条目未能同步，请根据上面的提示修正后重试。');
    process.exitCode = 1;
  }
}

/**
 * Node's built-in fetch only reads HTTP(S)_PROXY when NODE_USE_ENV_PROXY is set
 * before startup. Restart once with that flag so a workstation proxy just works.
 */
function restartWithEnvironmentProxy() {
  const proxy = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']
    .some(name => asText(process.env[name]));
  if (!proxy || process.env.NODE_USE_ENV_PROXY === '1' || process.env.ECHO_PROXY_READY === '1') return false;
  const result = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_USE_ENV_PROXY: '1',
      ECHO_PROXY_READY: '1',
    },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!restartWithEnvironmentProxy()) {
      main().catch(error => {
        console.error('同步失败：' + (error && error.message ? error.message : String(error)));
        process.exitCode = 1;
      });
    }
  } catch (error) {
    console.error('同步失败：' + (error && error.message ? error.message : String(error)));
    process.exitCode = 1;
  }
}
