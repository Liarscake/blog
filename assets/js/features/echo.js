// Page controller for /echo/. The cards are rendered by Hugo; this module adds
// instant filtering, search, a detail sheet and a small gap-free cover mosaic.

const TYPE_META = {
    movie: { label: '电影', icon: 'echo-i-film', dateLabel: '上映日期', creatorLabel: '导演', ratio: '2 / 3', width: 780, height: 1170 },
    series: { label: '剧集', icon: 'echo-i-tv', dateLabel: '首播日期', creatorLabel: '主创', ratio: '2 / 3', width: 780, height: 1170 },
    anime: { label: '番剧', icon: 'echo-i-sparkles', dateLabel: '首播日期', creatorLabel: '导演', ratio: '2 / 3', width: 780, height: 1170 },
    manga: { label: '漫画', icon: 'echo-i-book', dateLabel: '连载开始', creatorLabel: '作者', ratio: '2 / 3', width: 600, height: 900 },
    game: { label: '游戏', icon: 'echo-i-gamepad', dateLabel: '发行日期', creatorLabel: '开发商', ratio: '16 / 9', width: 1280, height: 720 },
    book: { label: '书籍', icon: 'echo-i-book', dateLabel: '出版日期', creatorLabel: '作者', ratio: '2 / 3', width: 600, height: 900 },
    album: { label: '音乐', icon: 'echo-i-music', dateLabel: '发行日期', creatorLabel: '艺人', ratio: '1 / 1', width: 600, height: 600 },
};

const ACG_KINDS = new Set(['anime', 'manga', 'game']);
const FILTER_LABELS = { all: '回声', movie: '电影', series: '剧集', acg: 'ACG', book: '书籍', album: '音乐' };

const STATUS_META = {
    none: { label: '', className: 'echo-state--none', checked: false, hidden: true },
    want: { label: '想要', className: 'echo-state--want', checked: false, hidden: false },
    in_progress: { label: '进行中', className: 'echo-state--in_progress', checked: false, hidden: false },
    done: { label: '回响', className: 'echo-state--done', checked: true, hidden: false },
};

const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase();

const formatDate = value => {
    const raw = String(value ?? '').trim();
    const match = raw.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
    if (!match) return raw;
    if (!match[2]) return match[1] + ' 年';
    if (!match[3]) return match[1] + ' 年 ' + Number(match[2]) + ' 月';
    return match[1] + ' 年 ' + Number(match[2]) + ' 月 ' + Number(match[3]) + ' 日';
};

const safeHttpUrl = value => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
        const url = new URL(raw, window.location.href);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch {
        return '';
    }
};

let lastEchoOrder = null;

const randomIndex = max => {
    if (max <= 1) return 0;
    const cryptoApi = window.crypto;
    if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
        return Math.floor(Math.random() * max);
    }
    const range = 0x100000000;
    const limit = range - (range % max);
    const value = new Uint32Array(1);
    do {
        cryptoApi.getRandomValues(value);
    } while (value[0] >= limit);
    return value[0] % max;
};

const shuffle = items => {
    const result = [...items];
    for (let index = result.length - 1; index > 0; index -= 1) {
        const swapIndex = randomIndex(index + 1);
        [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
    }
    return result;
};

const sameOrder = (left, right) => Array.isArray(left) && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);

const readPreviousOrder = key => {
    try {
        const parsed = JSON.parse(window.sessionStorage.getItem(key) || 'null');
        return Array.isArray(parsed) ? parsed.map(String) : null;
    } catch {
        return null;
    }
};

const rememberOrder = (key, order) => {
    try {
        window.sessionStorage.setItem(key, JSON.stringify(order));
    } catch {
        // Storage can be unavailable in strict privacy modes; the in-memory order still works.
    }
};

const shuffleEchoCards = nodes => {
    if (nodes.length < 2) {
        lastEchoOrder = nodes.map(node => node.dataset.echoId || '');
        return [...nodes];
    }
    const key = 'echo-order:' + window.location.pathname;
    const original = nodes.map(node => node.dataset.echoId || '');
    const previous = readPreviousOrder(key) || lastEchoOrder;
    const avoid = previous || original;
    let ordered = shuffle(nodes);
    let ids = ordered.map(node => node.dataset.echoId || '');
    for (let attempt = 0; attempt < 32 && sameOrder(ids, avoid); attempt += 1) {
        ordered = shuffle(nodes);
        ids = ordered.map(node => node.dataset.echoId || '');
    }
    if (sameOrder(ids, avoid)) {
        ordered = [...ordered.slice(1), ordered[0]];
        ids = ordered.map(node => node.dataset.echoId || '');
    }
    lastEchoOrder = ids;
    rememberOrder(key, ids);
    return ordered;
};

export default function initEcho(root, cleanups) {
    if (!root || typeof root.querySelector !== 'function') return null;
    const page = root.querySelector('[data-echo-page]');
    if (!page) return null;

    let catalogue = { items: [] };
    try {
        const holder = page.querySelector('#echo-catalog');
        const parsed = JSON.parse((holder && holder.textContent) || '{}');
        if (parsed && Array.isArray(parsed.items)) catalogue = parsed;
    } catch (error) {
        console.error('Echo: 无法读取回声目录。', error);
        return null;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let disposed = false;
    let layoutFrame = 0;
    let overviewFrame = 0;
    let overviewExpanded = false;
    let overviewOverflowing = false;
    let overviewFullText = '';
    let overviewPreviewText = '';
    let lastTrigger = null;
    let lastReviewTrigger = null;
    let reviewOpen = false;
    let reviewClosing = false;
    let reviewCloseTimer = 0;
    // The server-rendered empty state stays in place when there is nothing to filter.
    if (!catalogue.items.length) return null;

    const grid = page.querySelector('[data-echo-grid]');
    const controls = page.querySelector('[data-echo-controls]');
    const searchInput = page.querySelector('[data-echo-search-input]');
    const clearButton = page.querySelector('[data-echo-search-clear]');
    const status = page.querySelector('[data-echo-status]');
    const noResults = page.querySelector('[data-echo-no-results]');
    const resetButton = page.querySelector('[data-echo-reset]');
    const dialog = page.querySelector('#echo-sheet');
    const sheetPanel = dialog ? dialog.querySelector('.echo-sheet-panel') : null;
    const sheetBody = dialog ? dialog.querySelector('.echo-sheet-body') : null;
    const sheetActions = dialog ? dialog.querySelector('.echo-sheet-actions') : null;
    const overviewSection = dialog ? dialog.querySelector('[data-echo-sheet-overview]') : null;
    const overviewHeader = dialog ? dialog.querySelector('[data-echo-overview-header]') : null;
    const overviewViewport = dialog ? dialog.querySelector('[data-echo-overview-viewport]') : null;
    const overviewText = dialog ? dialog.querySelector('[data-echo-sheet-overview-text]') : null;
    const overviewSource = dialog ? dialog.querySelector('[data-echo-sheet-overview-source]') : null;
    const overviewToggle = dialog ? dialog.querySelector('[data-echo-overview-toggle]') : null;
    const reviewEntry = dialog ? dialog.querySelector('[data-echo-review-open]') : null;
    const reviewView = dialog ? dialog.querySelector('[data-echo-review-view]') : null;
    const reviewBack = dialog ? dialog.querySelector('[data-echo-review-back]') : null;
    const reviewWork = dialog ? dialog.querySelector('[data-echo-review-work]') : null;
    const reviewScroll = dialog ? dialog.querySelector('[data-echo-review-scroll]') : null;
    const reviewText = dialog ? dialog.querySelector('[data-echo-sheet-review-text]') : null;
    const itemNodes = shuffleEchoCards(grid ? Array.from(grid.querySelectorAll('[data-echo-item]')) : []);
    if (grid) {
        for (const node of itemNodes) grid.append(node);
    }
    const filterInputs = controls ? Array.from(controls.querySelectorAll('input[name="echo-kind"]')) : [];
    const byId = new Map(catalogue.items.map(item => [item.id, item]));
    const searchable = itemNodes.map(node => ({
        node,
        kind: node.dataset.kind || '',
        text: normalize(node.dataset.echoSearch || ''),
    }));
    const searchableByNode = new Map(searchable.map(entry => [entry.node, entry]));
    const numberFormat = new Intl.NumberFormat('zh-CN');

    if (controls) controls.hidden = false;

    const scheduleLayout = () => {
        if (disposed || layoutFrame) return;
        layoutFrame = window.requestAnimationFrame(() => {
            layoutFrame = 0;
            layoutMosaic();
        });
    };

    // CSS grid rows are one pixel tall. Each visible card spans its own height plus
    // the next gap, which packs posters, books and square album sleeves naturally.
    const layoutMosaic = () => {
        if (!grid || disposed) return;
        const style = window.getComputedStyle(grid);
        const gap = parseFloat(style.getPropertyValue('--echo-row-gap')) || 40;
        grid.classList.add('is-masonry');
        for (const node of itemNodes) {
            if (node.hidden) {
                node.style.gridRowEnd = '';
                continue;
            }
            node.style.gridRowEnd = 'auto';
            const height = node.getBoundingClientRect().height;
            const span = Math.max(1, Math.ceil(height + gap));
            node.style.gridRowEnd = 'span ' + span;
        }
    };

    // Keep the whole detail card inside its maximum height. A long synopsis is
    // previewed in the collapsed state, then gets its own scroll area when full.
    const resetOverviewDisclosure = () => {
        overviewExpanded = false;
        overviewOverflowing = false;
        overviewFullText = '';
        overviewPreviewText = '';
        if (sheetPanel) sheetPanel.style.removeProperty('height');
        if (!overviewSection || !overviewViewport || !overviewText || !overviewToggle) return;
        overviewSection.classList.remove('is-collapsed', 'is-scrollable', 'is-measuring');
        overviewText.style.removeProperty('--echo-overview-lines');
        overviewText.style.removeProperty('--echo-overview-line-height');
        overviewViewport.removeAttribute('tabindex');
        overviewViewport.removeAttribute('role');
        overviewViewport.removeAttribute('aria-label');
        overviewViewport.scrollTop = 0;
        overviewToggle.hidden = true;
        overviewToggle.setAttribute('aria-expanded', 'false');
    };

    const applyOverviewDisclosure = () => {
        if (!overviewSection || !overviewViewport || !overviewToggle) return;
        const scrollFullText = overviewOverflowing && overviewExpanded;
        const visibleText = overviewOverflowing && !overviewExpanded ? overviewPreviewText : overviewFullText;
        if (overviewText && visibleText && overviewText.textContent !== visibleText) overviewText.textContent = visibleText;
        overviewSection.classList.toggle('is-collapsed', overviewOverflowing && !overviewExpanded);
        overviewSection.classList.toggle('is-scrollable', scrollFullText);
        overviewToggle.hidden = !overviewOverflowing;
        overviewToggle.setAttribute('aria-expanded', String(overviewOverflowing && overviewExpanded));
        if (scrollFullText) {
            overviewViewport.setAttribute('tabindex', '0');
            overviewViewport.setAttribute('role', 'region');
            overviewViewport.setAttribute('aria-label', '完整简介，可滚动阅读');
        } else {
            overviewViewport.removeAttribute('tabindex');
            overviewViewport.removeAttribute('role');
            overviewViewport.removeAttribute('aria-label');
            if (!overviewExpanded) overviewViewport.scrollTop = 0;
        }
    };

    const layoutOverview = () => {
        overviewFrame = 0;
        if (disposed || !dialog || !dialog.open || !sheetPanel || !sheetBody
            || !overviewSection || !overviewHeader || !overviewViewport || !overviewText || !overviewToggle) return;
        if (overviewSection.hidden || !overviewFullText.trim()) {
            overviewOverflowing = false;
            sheetPanel.style.removeProperty('height');
            applyOverviewDisclosure();
            return;
        }

        const previousScrollTop = overviewExpanded ? overviewViewport.scrollTop : 0;
        if (overviewText.textContent !== overviewFullText) overviewText.textContent = overviewFullText;
        overviewSection.classList.remove('is-collapsed', 'is-scrollable', 'is-measuring');
        overviewText.style.removeProperty('--echo-overview-lines');
        overviewText.style.removeProperty('--echo-overview-line-height');
        overviewViewport.removeAttribute('tabindex');
        overviewViewport.removeAttribute('role');
        overviewViewport.removeAttribute('aria-label');
        overviewToggle.hidden = false;

        const textStyle = window.getComputedStyle(overviewText);
        const lineHeight = parseFloat(textStyle.lineHeight);
        if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
            overviewOverflowing = false;
            sheetPanel.style.removeProperty('height');
            applyOverviewDisclosure();
            return;
        }

        const viewportHeight = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
        const resolvedMaxHeight = parseFloat(window.getComputedStyle(sheetPanel).maxHeight);
        const cardMaxHeight = Number.isFinite(resolvedMaxHeight) ? resolvedMaxHeight : viewportHeight;
        let maxLines = 1;

        // Temporarily remove the height cap so the browser reports the real
        // height of the complete card, not its clipped/scrollable height.
        sheetPanel.style.height = 'auto';
        sheetPanel.style.maxHeight = 'none';
        try {
            const naturalHeight = overviewText.scrollHeight;
            const naturalCardHeight = sheetPanel.offsetHeight;
            overviewOverflowing = naturalCardHeight > cardMaxHeight + 0.5;

            if (overviewOverflowing) {
                // Find the largest whole-line preview that keeps every part of
                // the card, including its bottom action, inside the card cap.
                let low = 1;
                let high = Math.max(1, Math.ceil(naturalHeight / lineHeight));
                let best = 0;
                while (low <= high) {
                    const candidate = Math.floor((low + high) / 2);
                    overviewSection.classList.add('is-measuring');
                    overviewText.style.setProperty('--echo-overview-lines', String(candidate));
                    overviewText.style.setProperty('--echo-overview-line-height', lineHeight + 'px');
                    if (sheetPanel.offsetHeight <= cardMaxHeight + 0.5) {
                        best = candidate;
                        low = candidate + 1;
                    } else {
                        high = candidate - 1;
                    }
                }
                maxLines = Math.max(1, best);
            }
        } finally {
            sheetPanel.style.removeProperty('max-height');
            sheetPanel.style.removeProperty('height');
        }

        if (overviewOverflowing) {
            // A preserved blank line can land exactly on the clamped edge. The
            // browser would then draw its ellipsis alone on that line, so end the
            // preview on the last line that actually contains text instead.
            if (overviewText.textContent.includes('\n') && typeof document.createRange === 'function') {
                overviewSection.classList.remove('is-measuring');
                overviewText.style.removeProperty('--echo-overview-lines');
                overviewText.style.removeProperty('--echo-overview-line-height');
                const range = document.createRange();
                range.selectNodeContents(overviewText);
                const blocks = Array.from(range.getClientRects()).filter(rect => rect.width > 0.5 && rect.height > 0);
                if (blocks.length) {
                    const firstTop = blocks[0].top;
                    const layoutWidth = parseFloat(textStyle.width);
                    const measuredWidth = overviewText.getBoundingClientRect().width;
                    const visualScale = layoutWidth > 0 && measuredWidth > 0 ? measuredWidth / layoutWidth : 1;
                    const occupied = blocks.map(block => {
                        const start = Math.max(0, Math.round((block.top - firstTop) / visualScale / lineHeight));
                        const span = Math.max(1, Math.round(block.height / visualScale / lineHeight));
                        return [start, start + span - 1];
                    });
                    const hasTextOnLine = line => occupied.some(([start, end]) => line >= start && line <= end);

                    // Uppercase mini-headings are part of some RAWG synopses.
                    // Keep the preview from ending with a heading and nothing under it.
                    const headingLines = [];
                    const textNode = overviewText.firstChild;
                    const content = overviewText.textContent;
                    let lineStart = 0;
                    for (const rawLine of content.split(/\r?\n/)) {
                        const raw = rawLine.trim();
                        const offset = lineStart + rawLine.indexOf(raw);
                        const separator = content.slice(lineStart + rawLine.length).match(/^\r?\n/);
                        lineStart += rawLine.length + (separator ? separator[0].length : 0);
                        if (!raw || raw !== raw.toUpperCase() || raw === raw.toLowerCase() || !/\p{L}/u.test(raw)) continue;
                        range.setStart(textNode, offset);
                        range.setEnd(textNode, offset + raw.length);
                        for (const rect of range.getClientRects()) {
                            if (rect.width <= 0.5 || rect.height <= 0) continue;
                            headingLines.push(Math.max(0, Math.round((rect.top - firstTop) / visualScale / lineHeight)));
                        }
                    }
                    const isHeadingOnlyLine = line => headingLines.includes(line);
                    while (maxLines > 1 && (!hasTextOnLine(maxLines - 1) || isHeadingOnlyLine(maxLines - 1))) maxLines -= 1;
                }
                if (range.detach) range.detach();
            }

            // Render the preview as ordinary paragraph text so it keeps the
            // exact same typeface and rasterization as the expanded synopsis.
            overviewSection.classList.remove('is-measuring');
            overviewText.style.removeProperty('--echo-overview-lines');
            overviewText.style.removeProperty('--echo-overview-line-height');
            const fullText = overviewFullText;
            const lineBudget = maxLines * lineHeight + 0.5;
            const withEllipsis = value => {
                const trimmed = value.trimEnd();
                if (!trimmed) return '…';
                if (trimmed.endsWith('…') || trimmed.endsWith('...')) return trimmed;
                return trimmed.replace(/[.,;:!?，。；：！？]+$/u, '') + '…';
            };
            let low = 1;
            let high = fullText.length;
            let bestCut = 0;
            while (low <= high) {
                const probe = Math.floor((low + high) / 2);
                let cut = probe;
                if (cut > 0 && cut < fullText.length) {
                    const code = fullText.charCodeAt(cut - 1);
                    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
                }
                const before = fullText.charAt(cut - 1);
                const after = fullText.charAt(cut);
                if (/[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after)) {
                    const prefix = fullText.slice(0, cut);
                    const boundary = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('\t'), prefix.lastIndexOf('\n'));
                    if (boundary > 0) cut = boundary;
                }
                const baseText = fullText.slice(0, cut).trimEnd() || Array.from(fullText)[0] || '';
                overviewText.textContent = withEllipsis(baseText);
                if (overviewText.scrollHeight <= lineBudget) {
                    bestCut = cut;
                    low = probe + 1;
                } else {
                    high = probe - 1;
                }
            }
            const previewBase = fullText.slice(0, bestCut).trimEnd() || Array.from(fullText)[0] || '';
            overviewPreviewText = withEllipsis(previewBase);
            overviewText.textContent = overviewPreviewText;
            overviewText.style.setProperty('--echo-overview-lines', String(maxLines));
            overviewText.style.setProperty('--echo-overview-line-height', lineHeight + 'px');
            sheetPanel.style.height = cardMaxHeight + 'px';
        } else {
            overviewPreviewText = overviewFullText;
            overviewText.textContent = overviewFullText;
            sheetPanel.style.removeProperty('height');
        }
        applyOverviewDisclosure();
        if (overviewOverflowing && overviewExpanded) overviewViewport.scrollTop = previousScrollTop;
    };

    const scheduleOverviewLayout = () => {
        if (disposed || overviewFrame || !dialog || !dialog.open) return;
        overviewFrame = window.requestAnimationFrame(() => {
            layoutOverview();
        });
    };

    const selectedKind = () => {
        const selected = filterInputs.find(input => input.checked);
        return selected ? selected.value : 'all';
    };

    const updateResults = () => {
        const kind = selectedKind();
        const rawQuery = searchInput ? searchInput.value : '';
        const terms = normalize(rawQuery).trim().split(/\s+/).filter(Boolean);
        let visible = 0;

        for (const entry of searchable) {
            const kindMatches = kind === 'all'
                || entry.kind === kind
                || (kind === 'acg' && ACG_KINDS.has(entry.kind));
            const textMatches = terms.every(term => entry.text.includes(term));
            const matches = kindMatches && textMatches;
            entry.node.hidden = !matches;
            if (matches) visible += 1;
        }

        if (clearButton) clearButton.hidden = rawQuery.length === 0;
        if (status) {
            if (visible === 0) status.textContent = '没有找到相关回声';
            else if (terms.length) status.textContent = '找到 ' + visible + ' 声相关回声';
            else if (kind === 'all') status.textContent = '共 ' + visible + ' 声回声';
            else status.textContent = (FILTER_LABELS[kind] || '回声') + ' · ' + visible + ' 件';
        }
        if (noResults) noResults.hidden = visible !== 0;
        scheduleLayout();
    };

    const closeSheet = () => {
        if (dialog && dialog.open) dialog.close();
    };

    const setText = (node, value) => {
        if (node) node.textContent = value == null ? '' : String(value);
    };

    const setReviewBackgroundInert = makeInert => {
        for (const node of [sheetBody, sheetActions]) {
            if (!node) continue;
            if (makeInert) {
                node.setAttribute('inert', '');
                node.setAttribute('aria-hidden', 'true');
            } else {
                node.removeAttribute('inert');
                node.removeAttribute('aria-hidden');
            }
        }
    };

    const resetReviewView = () => {
        if (reviewCloseTimer) {
            window.clearTimeout(reviewCloseTimer);
            reviewCloseTimer = 0;
        }
        reviewOpen = false;
        reviewClosing = false;
        lastReviewTrigger = null;
        if (reviewView) {
            reviewView.classList.remove('is-leaving');
            reviewView.hidden = true;
        }
        if (reviewEntry) reviewEntry.setAttribute('aria-expanded', 'false');
        if (reviewScroll) reviewScroll.scrollTop = 0;
        setReviewBackgroundInert(false);
    };

    const openReviewView = trigger => {
        if (reviewOpen || reviewClosing || !reviewView) return;
        lastReviewTrigger = trigger || reviewEntry;
        reviewOpen = true;
        reviewView.classList.remove('is-leaving');
        reviewView.hidden = false;
        if (reviewEntry) reviewEntry.setAttribute('aria-expanded', 'true');
        setReviewBackgroundInert(true);
        if (reviewScroll) reviewScroll.scrollTop = 0;
        if (reviewBack) reviewBack.focus({ preventScroll: true });
    };

    const closeReviewView = () => {
        if (!reviewOpen || reviewClosing) return;
        const target = lastReviewTrigger || reviewEntry;
        const finish = () => {
            if (!reviewClosing) return;
            resetReviewView();
            if (!signal.aborted && target && target.isConnected) target.focus({ preventScroll: true });
        };
        reviewClosing = true;
        reviewView.classList.add('is-leaving');
        const animation = window.getComputedStyle(reviewView);
        const duration = parseFloat(animation.animationDuration);
        if (animation.animationName === 'none' || !Number.isFinite(duration) || duration <= 0) {
            finish();
            return;
        }
        reviewCloseTimer = window.setTimeout(finish, Math.ceil(duration * 1000) + 40);
    };

    const fillSheet = item => {
        resetReviewView();
        const meta = TYPE_META[item.type] || TYPE_META.movie;
        const cover = item.cover && item.cover.src ? item.cover : null;
        const art = dialog.querySelector('[data-echo-sheet-art]');
        const image = dialog.querySelector('[data-echo-sheet-image]');
        const width = Number(cover && cover.width) || meta.width;
        const height = Number(cover && cover.height) || meta.height;

        if (art && image) {
            art.hidden = !cover;
            art.style.setProperty('--echo-ratio', width + ' / ' + height);
            if (cover) {
                image.src = cover.src;
                image.width = width;
                image.height = height;
                image.alt = '《' + item.title + '》封面';
            } else {
                image.removeAttribute('src');
                image.alt = '';
            }
        }

        setText(dialog.querySelector('[data-echo-sheet-kind]'), meta.label);
        const iconUse = dialog.querySelector('[data-echo-sheet-icon]');
        if (iconUse) iconUse.setAttribute('href', '#' + meta.icon);
        const state = STATUS_META[item.status] || STATUS_META.none;
        const stateBadge = dialog.querySelector('[data-echo-sheet-state]');
        if (stateBadge) {
            stateBadge.className = 'echo-state ' + state.className;
            stateBadge.hidden = state.hidden;
        }
        setText(dialog.querySelector('[data-echo-sheet-state-text]'), state.label);
        const stateCheck = dialog.querySelector('[data-echo-sheet-state-check]');
        if (stateCheck) stateCheck.hidden = !state.checked;
        const demo = dialog.querySelector('[data-echo-sheet-demo]');
        if (demo) demo.hidden = !item.demo;
        setText(dialog.querySelector('#echo-sheet-title'), item.title);

        const original = dialog.querySelector('[data-echo-sheet-original]');
        if (original) {
            const hasOriginal = Boolean(item.originalTitle && item.originalTitle !== item.title);
            original.hidden = !hasOriginal;
            original.textContent = hasOriginal ? '原名 · ' + item.originalTitle : '';
        }

        const facts = dialog.querySelector('[data-echo-sheet-facts]');
        if (facts) {
            facts.replaceChildren();
            const addFact = (label, value) => {
                if (!label || value == null || String(value).trim() === '') return;
                const text = String(value);
                const visualLength = Array.from(text).reduce((sum, character) => sum + (character.codePointAt(0) > 0x2e80 ? 2 : 1), 0);
                const row = document.createElement('div');
                row.className = 'echo-fact' + (visualLength > 16 ? ' echo-fact--wide' : '');
                const term = document.createElement('dt');
                term.textContent = label;
                const detail = document.createElement('dd');
                detail.textContent = text;
                row.append(term, detail);
                facts.append(row);
            };
            addFact(item.creatorRole || meta.creatorLabel, item.creator);
            addFact(meta.dateLabel, formatDate(item.date));
            if (item.rating) {
                let score = Number(item.rating.value).toFixed(1) + ' / ' + item.rating.scale;
                if (Number(item.rating.votes) > 0) score += ' · ' + numberFormat.format(Number(item.rating.votes)) + ' 人评分';
                addFact((item.rating.source || item.sourceName || '') + ' 评分', score);
            }
            for (const detail of item.details || []) addFact(detail.label, detail.value);
        }

        resetOverviewDisclosure();
        const hasOverview = typeof item.overview === 'string' && item.overview.trim() !== '';
        overviewFullText = hasOverview ? item.overview : '';
        overviewPreviewText = overviewFullText;
        if (overviewSection) overviewSection.hidden = !hasOverview;
        setText(overviewText, overviewFullText);
        if (overviewSource) {
            const source = item.overviewSource || { name: item.sourceName, url: item.sourceUrl };
            const href = safeHttpUrl(source.url);
            overviewSource.hidden = !hasOverview || !href;
            if (href) {
                overviewSource.href = href;
                setText(overviewSource.querySelector('[data-echo-sheet-overview-source-text]'), '简介来自 ' + (source.name || '数据源'));
            } else {
                overviewSource.removeAttribute('href');
                setText(overviewSource.querySelector('[data-echo-sheet-overview-source-text]'), '');
            }
        }

        const tags = dialog.querySelector('[data-echo-sheet-tags]');
        if (tags) {
            tags.replaceChildren();
            const genres = Array.isArray(item.genres) ? item.genres.filter(Boolean) : [];
            tags.hidden = genres.length === 0;
            for (const genre of genres) {
                const tag = document.createElement('li');
                tag.className = 'echo-tag';
                tag.textContent = String(genre);
                tags.append(tag);
            }
        }

        const hasReview = typeof item.review === 'string' && item.review.trim() !== '';
        if (reviewEntry) {
            reviewEntry.hidden = !hasReview;
            reviewEntry.setAttribute('aria-expanded', 'false');
        }
        setText(reviewWork, hasReview ? '《' + item.title + '》' : '');
        setText(reviewText, hasReview ? item.review.replace(/\r\n?/g, '\n').trim() : '');

        const source = dialog.querySelector('[data-echo-sheet-source]');
        const sourceLabel = dialog.querySelector('[data-echo-sheet-source-label]');
        const sourceUrl = safeHttpUrl(item.sourceUrl);
        if (source) {
            source.hidden = !sourceUrl;
            if (sourceUrl) source.href = sourceUrl;
        }
        setText(sourceLabel, '前往 ' + (item.sourceName || '来源'));
    };

    const openSheet = (id, trigger) => {
        const item = byId.get(id);
        if (!item || !dialog) return;
        lastTrigger = trigger || null;
        fillSheet(item);
        if (typeof dialog.showModal === 'function') {
            if (!dialog.open) dialog.showModal();
        } else {
            dialog.setAttribute('open', '');
        }
        if (sheetBody) sheetBody.scrollTop = 0;
        document.body.classList.add('echo-sheet-open');
        layoutOverview();
    };

    page.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        const opener = target.closest('[data-echo-open]');
        if (opener && page.contains(opener)) {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openSheet(opener.getAttribute('data-echo-open'), opener);
            return;
        }
        const reviewTrigger = target.closest('[data-echo-review-open]');
        if (reviewTrigger && page.contains(reviewTrigger)) {
            openReviewView(reviewTrigger);
            return;
        }
        if (target.closest('[data-echo-review-back]')) {
            closeReviewView();
            return;
        }
        if (target.closest('[data-echo-close]')) {
            closeSheet();
            return;
        }
        if (target.closest('[data-echo-search-clear]') && searchInput) {
            searchInput.value = '';
            updateResults();
            searchInput.focus({ preventScroll: true });
            return;
        }
        if (target.closest('[data-echo-reset]')) {
            if (searchInput) searchInput.value = '';
            for (const input of filterInputs) input.checked = input.value === 'all';
            updateResults();
            if (searchInput) searchInput.focus({ preventScroll: true });
        }
    }, { signal });

    page.addEventListener('change', event => {
        if (event.target instanceof HTMLInputElement && event.target.name === 'echo-kind') updateResults();
    }, { signal });

    if (searchInput) searchInput.addEventListener('input', updateResults, { signal });
    if (overviewToggle) {
        overviewToggle.addEventListener('click', () => {
            if (!overviewOverflowing) return;
            overviewExpanded = !overviewExpanded;
            applyOverviewDisclosure();
        }, { signal });
    }
    if (dialog) {
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !reviewOpen) return;
            event.preventDefault();
            event.stopPropagation();
            closeReviewView();
        }, { capture: true, signal });
        dialog.addEventListener('cancel', event => {
            if (!reviewOpen) return;
            event.preventDefault();
            closeReviewView();
        }, { signal });
        dialog.addEventListener('close', () => {
            resetReviewView();
            document.body.classList.remove('echo-sheet-open');
            if (!signal.aborted && lastTrigger && lastTrigger.isConnected) {
                lastTrigger.focus({ preventScroll: true });
            }
        }, { signal });
        dialog.addEventListener('click', event => {
            if (event.target === dialog) closeSheet();
        }, { signal });
    }

    // A page restored from the back/forward cache keeps its old DOM, so shuffle it again.
    window.addEventListener('pageshow', event => {
        if (!event.persisted || signal.aborted || itemNodes.length < 2) return;
        const ordered = shuffleEchoCards(itemNodes);
        if (grid) {
            for (const node of ordered) grid.append(node);
        }
        itemNodes.splice(0, itemNodes.length, ...ordered);
        searchable.splice(0, searchable.length, ...ordered.map(node => searchableByNode.get(node)).filter(Boolean));
        updateResults();
    }, { signal });

    window.addEventListener('resize', scheduleLayout, { passive: true, signal });
    window.addEventListener('resize', scheduleOverviewLayout, { passive: true, signal });
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleOverviewLayout, { passive: true, signal });
    }
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
            if (!signal.aborted) {
                scheduleLayout();
                scheduleOverviewLayout();
            }
        });
    }

    for (const image of grid ? grid.querySelectorAll('img') : []) {
        if (!image.complete) image.addEventListener('load', scheduleLayout, { once: true, signal });
    }

    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        resetReviewView();
        controller.abort();
        if (layoutFrame) window.cancelAnimationFrame(layoutFrame);
        if (overviewFrame) window.cancelAnimationFrame(overviewFrame);
        if (dialog && dialog.open) dialog.close();
        document.body.classList.remove('echo-sheet-open');
    };
    if (Array.isArray(cleanups)) cleanups.push(cleanup);

    updateResults();
    scheduleLayout();
    return cleanup;
}
