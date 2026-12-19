// PJAX support for LoveIt 0.4.4: swaps main.main, then re-initializes the
// page-level theme features and loads assets the new page needs.
import Theme from './core.js';
import initToc from './features/toc.js';
import initCode from './features/code.js';
import initGallery from './features/gallery.js';
import initMath from './features/math.js';
import initDiagrams from './features/mermaid.js';
import initEcharts from './features/echarts.js';
import initMapbox from './features/mapbox.js';
import { getScrollTop, prefersReducedMotion } from './util.js';

const SELECTORS = ['title', 'main.main'];
const LINK_SELECTOR = [
    'a[href]',
    ':not([target="_blank" i])',
    ':not([download])',
    ':not([data-pjax="false"])',
    ':not([href^="#"])',
    ':not([href^="mailto:" i])',
    ':not([href^="javascript:" i])',
    ':not([href^="tel:" i])',
].join('');

const SIGN_IN_PARAMS = ['code', 'giscus', 'utterances'];

let activePage = null;
let sequence = 0;
let pendingHref = null;
let pjax = null;
// Origin, path and query of the page whose content is currently rendered.
let renderedPageUrl = '';

// Assets currently being loaded, keyed by their absolute URL.
const pendingAssets = new Map();

const normalizeUrl = (raw, base) => {
    try {
        const url = new URL(raw, base);
        url.hash = '';
        return url.href;
    } catch (_err) {
        return raw;
    }
};

const isStylesheet = element => /(?:^|\s)stylesheet(?:\s|$)/i.test(element.getAttribute('rel') || '');

const currentAssetUrls = () => {
    const urls = new Set();
    for (const element of document.querySelectorAll('link[href], script[src]')) {
        if (element.localName === 'link') {
            if (!isStylesheet(element)) continue;
            urls.add(normalizeUrl(element.getAttribute('href'), document.baseURI));
        } else {
            urls.add(normalizeUrl(element.getAttribute('src'), document.baseURI));
        }
    }
    return urls;
};

const collectNewAssets = (newDoc, baseUrl) => {
    const styles = [];
    const scripts = [];
    const seen = new Set();
    for (const element of newDoc.querySelectorAll('link[href]')) {
        if (!isStylesheet(element) || element.closest('main.main, template')) continue;
        const raw = element.getAttribute('href');
        if (!raw) continue;
        const key = normalizeUrl(raw, baseUrl);
        const id = `style:${key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        styles.push({ key, element, kind: 'style' });
    }
    for (const element of newDoc.querySelectorAll('script[src]')) {
        if (element.hasAttribute('nomodule') || element.closest('main.main, template')) continue;
        const raw = element.getAttribute('src');
        if (!raw) continue;
        const key = normalizeUrl(raw, baseUrl);
        const id = `script:${key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        scripts.push({ key, element, kind: 'script' });
    }
    return { styles, scripts };
};

const copyAttributes = (from, to, names) => {
    for (const name of names) {
        if (from.hasAttribute(name)) to.setAttribute(name, from.getAttribute(name));
    }
};

const loadAsset = entry => {
    const existing = pendingAssets.get(entry.key);
    if (existing) return existing;
    let resolvePromise;
    const promise = new Promise(resolve => {
        resolvePromise = resolve;
    });
    pendingAssets.set(entry.key, promise);
    promise.then(() => {
        if (pendingAssets.get(entry.key) === promise) pendingAssets.delete(entry.key);
    });
    if (entry.kind === 'style') {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = entry.key;
        copyAttributes(entry.element, link, ['integrity', 'crossorigin', 'referrerpolicy', 'media']);
        link.addEventListener('load', () => resolvePromise(true), { once: true });
        link.addEventListener('error', () => {
            console.error(`LoveIt PJAX: failed to load stylesheet ${entry.key}`);
            resolvePromise(false);
        }, { once: true });
        document.head.appendChild(link);
    } else {
        const script = document.createElement('script');
        script.src = entry.key;
        // Dynamically inserted scripts are async by default; keep their order.
        script.async = false;
        copyAttributes(entry.element, script, ['integrity', 'crossorigin', 'referrerpolicy', 'type']);
        script.addEventListener('load', () => resolvePromise(true), { once: true });
        script.addEventListener('error', () => {
            console.error(`LoveIt PJAX: failed to load script ${entry.key}`);
            resolvePromise(false);
        }, { once: true });
        document.head.appendChild(script);
    }
    return promise;
};

const ensurePageAssets = async (newDoc, baseUrl) => {
    const { styles, scripts } = collectNewAssets(newDoc, baseUrl);
    const existing = currentAssetUrls();
    const autoInitScripts = new Set();
    const waits = [];
    for (const entry of styles) {
        const pending = pendingAssets.get(entry.key);
        if (pending) waits.push(pending);
        else if (!existing.has(entry.key)) waits.push(loadAsset(entry));
    }
    for (const entry of scripts) {
        const pending = pendingAssets.get(entry.key);
        if (pending) {
            // A script still loading after this swap executes on the new DOM and initializes itself.
            autoInitScripts.add(entry.key);
            waits.push(pending);
        } else if (!existing.has(entry.key)) {
            autoInitScripts.add(entry.key);
            waits.push(loadAsset(entry));
        }
    }
    await Promise.all(waits);
    return { autoInitScripts };
};

const readConfig = newDoc => {
    const holder = newDoc.getElementById('loveit-config');
    if (!holder) return null;
    try {
        const config = JSON.parse(holder.textContent || '');
        return config && typeof config === 'object' ? config : null;
    } catch (err) {
        console.error('LoveIt PJAX: failed to parse the page config.', err);
        return null;
    }
};

const cleanupActivePage = () => {
    // Retire the comments observer and hashchange listener of the server-rendered page.
    const stopInitialComments = window.__loveitPjaxStopInitialComments;
    if (typeof stopInitialComments === 'function') {
        window.__loveitPjaxStopInitialComments = null;
        try {
            stopInitialComments();
        } catch (err) {
            console.error('LoveIt PJAX: failed to stop the initial comments.', err);
        }
    }
    const page = activePage;
    activePage = null;
    if (!page) return;
    for (const cleanup of page.cleanups.reverse()) {
        try {
            cleanup();
        } catch (err) {
            console.error('LoveIt PJAX: cleanup failed.', err);
        }
    }
    page.cleanups.length = 0;
};

const isCommentsRequested = root => {
    const params = new URLSearchParams(window.location.search);
    if (SIGN_IN_PARAMS.some(name => params.has(name))) return true;
    const hash = window.location.hash.slice(1);
    if (!hash) return false;
    let id = hash;
    try {
        id = decodeURIComponent(hash);
    } catch (_err) {
        // Keep the hash as it is for a malformed escape.
    }
    const target = document.getElementById(hash) || document.getElementById(id);
    return !target || root.contains(target);
};

function initGiscus(theme) {
    const giscusConfig = theme.config.comment && theme.config.comment.giscus;
    const container = document.getElementById('giscus');
    if (!giscusConfig || !container) return;
    const script = document.createElement('script');
    script.src = 'https://giscus.app/client.js';
    script.setAttribute('data-repo', giscusConfig.repo);
    script.setAttribute('data-repo-id', giscusConfig.repoId);
    script.setAttribute('data-category', giscusConfig.category);
    script.setAttribute('data-category-id', giscusConfig.categoryId);
    script.setAttribute('data-lang', giscusConfig.lang);
    script.setAttribute('data-mapping', giscusConfig.mapping);
    script.setAttribute('data-reactions-enabled', giscusConfig.reactionsEnabled);
    script.setAttribute('data-emit-metadata', giscusConfig.emitMetadata);
    script.setAttribute('data-input-position', giscusConfig.inputPosition);
    if (giscusConfig.lazyLoading) script.setAttribute('data-loading', 'lazy');
    script.setAttribute('data-theme', theme.isDark ? giscusConfig.darkTheme : giscusConfig.lightTheme);
    script.crossOrigin = 'anonymous';
    script.async = true;
    container.appendChild(script);
    theme.switchThemeEventSet.add(() => {
        const iframe = document.querySelector('iframe.giscus-frame');
        if (!iframe || !iframe.contentWindow) return;
        iframe.contentWindow.postMessage({
            giscus: {
                setConfig: {
                    theme: theme.isDark ? giscusConfig.darkTheme : giscusConfig.lightTheme,
                },
            },
        }, 'https://giscus.app');
    });
}

function initCommentsPage(theme, cleanups) {
    const root = document.getElementById('comments');
    if (!root) return;
    if (!root.querySelector('.comment')) root.removeAttribute('data-pending');
    let disposed = false;
    let started = false;
    let observer = null;
    let stopRelease = null;
    const timers = new Set();

    function onHashChange() {
        if (!disposed && isCommentsRequested(root)) start(true);
    }

    function releaseRoom() {
        if (stopRelease) {
            stopRelease();
            stopRelease = null;
        }
        if (disposed || !root.isConnected) return;
        const comment = root.querySelector('.comment');
        if (!comment) {
            root.removeAttribute('data-pending');
            return;
        }
        const page = document.documentElement;
        let released = false;
        let resizeObserver;
        const stop = () => {
            if (released) return;
            released = true;
            if (resizeObserver) resizeObserver.disconnect();
            window.removeEventListener('scroll', release);
            if (stopRelease === stop) stopRelease = null;
        };
        const release = () => {
            if (released) return;
            if (disposed || !root.isConnected || !comment.isConnected) {
                stop();
                return;
            }
            const end = root.getBoundingClientRect().bottom - parseFloat(getComputedStyle(root).paddingBottom);
            const empty = end - comment.getBoundingClientRect().bottom;
            const maxScrollTop = Math.max(page.scrollHeight - empty - page.clientHeight, 0);
            if (page.scrollTop > maxScrollTop + 1) return;
            root.removeAttribute('data-pending');
            stop();
        };
        resizeObserver = new ResizeObserver(release);
        stopRelease = stop;
        resizeObserver.observe(comment);
        window.addEventListener('scroll', release, { passive: true });
        release();
    }

    function start(requested) {
        if (disposed || started) return;
        started = true;
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        window.removeEventListener('hashchange', onHashChange);
        try {
            initGiscus(theme);
        } catch (err) {
            console.error('LoveIt PJAX: the giscus comment system failed to start.', err);
        }
        if (!root.hasAttribute('data-pending')) return;
        if (requested) {
            const timer = window.setTimeout(() => {
                timers.delete(timer);
                if (!disposed) releaseRoom();
            }, 3000);
            timers.add(timer);
        } else {
            releaseRoom();
        }
    }

    cleanups.push(() => {
        disposed = true;
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        window.removeEventListener('hashchange', onHashChange);
        for (const timer of timers) window.clearTimeout(timer);
        timers.clear();
        if (stopRelease) {
            stopRelease();
            stopRelease = null;
        }
    });

    observer = new IntersectionObserver(entries => {
        if (!disposed && entries.some(entry => entry.isIntersecting)) start(false);
    }, { rootMargin: '400px 0px' });
    if (isCommentsRequested(root)) {
        start(true);
        return;
    }
    window.addEventListener('hashchange', onHashChange);
    observer.observe(root);
}

function initTypeitPage(theme, root, cleanups) {
    const typeitConfig = theme.config.typeit;
    if (!typeitConfig || !typeitConfig.data) return;
    const groups = Object.values(typeitConfig.data)
        .map(group => group.filter(id => {
            const element = document.getElementById(id);
            return element && root.contains(element);
        }))
        .filter(group => group.length > 0);
    if (!groups.length) return;
    const data = theme.data || {};
    if (prefersReducedMotion()) {
        for (const id of groups.flat()) {
            const element = document.getElementById(id);
            if (!element) continue;
            const strings = data[id];
            const html = Array.isArray(strings) ? strings.join('<br>') : (strings ?? '');
            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
                const template = document.createElement('template');
                template.innerHTML = html;
                element.value = template.content.textContent;
            } else {
                element.innerHTML = html;
            }
        }
        return;
    }
    if (typeof window.TypeIt !== 'function') {
        console.error('LoveIt PJAX: TypeIt is not loaded.');
        return;
    }
    const speed = typeitConfig.speed ? typeitConfig.speed : 100;
    const cursorSpeed = typeitConfig.cursorSpeed ? typeitConfig.cursorSpeed : 1000;
    const cursorChar = typeitConfig.cursorChar ? typeitConfig.cursorChar : '|';
    const instances = new Set();
    const destroyTimers = new Set();
    cleanups.push(() => {
        for (const timer of destroyTimers) window.clearTimeout(timer);
        destroyTimers.clear();
        for (const instance of instances) {
            try {
                instance.destroy();
            } catch (_err) {
                // Already destroyed.
            }
        }
        instances.clear();
    });
    const startGroup = group => {
        const typeOne = index => {
            const id = group[index];
            const element = document.getElementById(id);
            if (!element || !root.contains(element)) return;
            const instance = new window.TypeIt(`#${id}`, {
                strings: data[id],
                speed: speed,
                cursorSpeed: cursorSpeed,
                cursorChar: cursorChar,
                lifeLike: true,
                waitUntilVisible: true,
                afterComplete: current => {
                    instances.delete(current);
                    if (index === group.length - 1) {
                        if (typeitConfig.duration >= 0) {
                            const timer = window.setTimeout(() => {
                                destroyTimers.delete(timer);
                                try {
                                    current.destroy();
                                } catch (_err) {
                                    // Already destroyed.
                                }
                            }, typeitConfig.duration);
                            destroyTimers.add(timer);
                        }
                        return;
                    }
                    try {
                        current.destroy();
                    } catch (_err) {
                        // Already destroyed.
                    }
                    typeOne(index + 1);
                },
            });
            instances.add(instance);
            instance.go();
        };
        typeOne(0);
    };
    groups.forEach(startGroup);
}

let prismHookRegistered = false;

const isPrismWrappableLanguage = language => {
    if (!language) return false;
    return !['text', 'plaintext', 'plain', 'none', 'null', 'undefined'].includes(language.toLowerCase());
};

const prismEncode = text => text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/\u00a0/g, ' ');

const renderPrismLines = tokens => {
    const lines = [[]];
    const pushText = (text, stack) => {
        const parts = String(text).split('\n');
        parts.forEach((part, index) => {
            if (index > 0) lines.push([]);
            if (part) lines[lines.length - 1].push({ text: part, stack });
        });
    };
    const walk = (item, stack) => {
        if (typeof item === 'string') {
            pushText(item, stack);
            return;
        }
        if (Array.isArray(item)) {
            item.forEach(child => walk(child, stack));
            return;
        }
        if (item && typeof item === 'object' && typeof item.type === 'string') {
            const classes = ['token', item.type];
            if (Array.isArray(item.alias)) classes.push(...item.alias);
            else if (item.alias) classes.push(item.alias);
            const nextStack = stack.concat(classes.join(' '));
            const content = item.content;
            if (Array.isArray(content)) content.forEach(child => walk(child, nextStack));
            else walk(content, nextStack);
            return;
        }
        if (item != null) pushText(item, stack);
    };
    walk(tokens, []);
    return lines.map((segments, index) => {
        let html = '';
        for (const segment of segments) {
            let open = '';
            let close = '';
            for (const classes of segment.stack) {
                open += `<span class="${classes}">`;
                close = `</span>${close}`;
            }
            html += `${open}${prismEncode(segment.text)}${close}`;
        }
        // Chroma puts the line break inside the line span; copy reads textContent.
        if (index < lines.length - 1) html += '\n';
        return `<span class="line"><span class="cl">${html}</span></span>`;
    }).join('');
};

const registerPrismHook = () => {
    if (prismHookRegistered || !window.Prism || !window.Prism.hooks) return;
    prismHookRegistered = true;
    window.Prism.hooks.add('complete', env => {
        const code = env.element;
        if (
            !env.grammar
            || typeof env.code !== 'string'
            || !code
            || !code.closest
            || !code.closest('.code-block')
        ) return;
        const tokens = window.Prism.tokenize(env.code, env.grammar);
        code.innerHTML = renderPrismLines(tokens);
        code.setAttribute('data-prism-highlighted', env.language || '');
    });
};

const initPrismPage = root => {
    if (!root || !window.Prism || typeof window.Prism.highlightElement !== 'function') return;
    registerPrismHook();
    for (const code of root.querySelectorAll('.code-block .highlight pre > code')) {
        if (code.hasAttribute('data-prism-highlighted') || code.hasAttribute('data-prism-managed')) continue;
        // Hugo/Chroma may rewrite the lexer class (renpy -> gdscript3/fallback),
        // so the fence language recorded on LoveIt's code header is authoritative.
        const block = code.closest('.code-block');
        const header = block ? block.querySelector('.code-header') : null;
        const headerMatch = header && (header.getAttribute('class') || '').match(/\blanguage-([^\s]+)/);
        const codeMatch = (code.getAttribute('class') || '').match(/\blanguage-([^\s]+)/);
        const language = headerMatch ? headerMatch[1] : (codeMatch ? codeMatch[1] : (code.getAttribute('data-lang') || ''));
        if (!isPrismWrappableLanguage(language)) continue;
        const raw = code.textContent;
        if (!raw) continue;
        code.setAttribute('data-prism-managed', '');
        if (!codeMatch || codeMatch[1] !== language) {
            code.className = code.className
                .replace(/\blanguage-[^\s]+/g, '')
                .trim()
                .concat(` language-${language}`)
                .trim();
        }
        code.setAttribute('data-lang', language);
        // Clear Chroma's token spans first so hooks such as keep-markup do not
        // preserve the old spans, then let Prism tokenize the raw code.
        code.textContent = raw;
        window.Prism.highlightElement(code);
    }
};

const safe = (label, fn) => {
    try {
        fn();
    } catch (err) {
        console.error(`LoveIt PJAX: the ${label} feature failed to start.`, err);
    }
};

const initPage = (theme, root, cleanups, autoInitScripts, newDoc, baseUrl) => {
    const config = theme.config;
    safe('raw', () => theme.initRaw());
    safe('twemoji', () => theme.initTwemoji());
    safe('details', () => theme.initDetails());
    if (root.querySelector('.code-block')) safe('code', () => initCode());
    safe('prism', () => initPrismPage(root));
    if (config.lightgallery) safe('gallery', () => initGallery());
    if (config.math) safe('math', () => initMath(theme));
    if (config.mermaid || (typeof window.mermaid !== 'undefined' && root.querySelector('.mermaid'))) {
        safe('mermaid', () => initDiagrams(theme));
    }
    if (config.echarts) safe('echarts', () => initEcharts(theme));
    if (config.typeit) safe('typeit', () => initTypeitPage(theme, root, cleanups));
    if (config.mapbox) safe('mapbox', () => initMapbox(theme));

    if (root.querySelector('[data-sharer]')) {
        const sharerElement = Array.from(newDoc.querySelectorAll('script[src]'))
            .find(element => /sharer/i.test(element.getAttribute('src') || ''));
        const sharerKey = sharerElement ? normalizeUrl(sharerElement.getAttribute('src'), baseUrl) : '';
        const autoInitialized = sharerKey && autoInitScripts.has(sharerKey);
        if (typeof window.Sharer === 'undefined') {
            console.error('LoveIt PJAX: Sharer.js is not loaded.');
        } else if (!autoInitialized && typeof window.Sharer.init === 'function') {
            safe('share', () => window.Sharer.init());
        }
    }

    if (document.getElementById('TableOfContents')) safe('toc', () => initToc(theme));
    safe('comments', () => initCommentsPage(theme, cleanups));
};

const syncChrome = newDoc => {
    const freshMenu = new Map();
    for (const element of newDoc.querySelectorAll('#header-desktop .menu-inner > a.menu-item')) {
        freshMenu.set(element.getAttribute('href'), element);
    }
    for (const element of document.querySelectorAll('#header-desktop .menu-inner > a.menu-item')) {
        const fresh = freshMenu.get(element.getAttribute('href'));
        if (fresh) element.classList.toggle('active', fresh.classList.contains('active'));
    }

    const menuToggle = document.getElementById('menu-toggle-mobile');
    if (menuToggle) {
        menuToggle.classList.remove('active');
        menuToggle.setAttribute('aria-expanded', 'false');
    }
    const mobileMenu = document.getElementById('menu-mobile');
    if (mobileMenu) mobileMenu.classList.remove('active');
    document.body.classList.remove('blur');

    const viewComments = document.getElementById('view-comments');
    if (viewComments) {
        const hasComments = Boolean(document.querySelector('main.main #comments'));
        const parent = document.getElementById(hasComments ? 'fixed-buttons' : 'fixed-buttons-hidden');
        if (parent && viewComments.parentElement !== parent) parent.appendChild(viewComments);
        viewComments.setAttribute('href', hasComments ? '#comments' : '#');
    }
};

const trackPageView = () => {
    if (typeof window.gtag !== 'function') return;
    window.gtag('event', 'page_view', {
        page_title: document.title,
        page_location: window.location.href,
        page_path: window.location.pathname + window.location.search,
    });
};

const findHashTarget = (hash) => {
    const raw = hash.startsWith('#') ? hash.slice(1) : hash;
    if (!raw) return null;
    let decoded = raw;
    try {
        decoded = decodeURIComponent(raw);
    } catch (_err) {
        // Keep the raw fragment for a malformed escape.
    }
    return document.getElementById(raw)
        || document.getElementById(decoded)
        || document.getElementsByName(decoded)[0]
        || null;
};

const scrollToHash = () => {
    const target = findHashTarget(window.location.hash);
    if (!target) return false;
    target.scrollIntoView();
    return true;
};

const setupPageEventBridges = () => {
    let scrollFrame = 0;
    window.addEventListener('scroll', () => {
        if (!activePage || scrollFrame) return;
        scrollFrame = window.requestAnimationFrame(() => {
            scrollFrame = 0;
            if (!activePage) return;
            activePage.theme.newScrollTop = getScrollTop();
            activePage.theme.dispatch(activePage.theme.scrollEventSet);
        });
    }, { passive: true });

    let resizeTimer = 0;
    window.addEventListener('resize', () => {
        if (resizeTimer) return;
        resizeTimer = window.setTimeout(() => {
            resizeTimer = 0;
            if (!activePage) return;
            activePage.theme.dispatch(activePage.theme.resizeEventSet);
        }, 100);
    }, false);

    new MutationObserver(() => {
        if (!activePage) return;
        const isDark = document.body.getAttribute('theme') === 'dark';
        if (isDark === activePage.theme.isDark) return;
        activePage.theme.isDark = isDark;
        activePage.theme.dispatch(activePage.theme.switchThemeEventSet);
    }).observe(document.body, { attributes: true, attributeFilter: ['theme'] });
};

const startPjax = () => {
    safe('prism', () => initPrismPage(document.querySelector('main.main')));
    if (typeof window.Pjax !== 'function') {
        console.error('LoveIt PJAX: Pjax is not loaded.');
        return;
    }
    setupPageEventBridges();
    renderedPageUrl = normalizeUrl(window.location.href, window.location.href);
    pjax = new window.Pjax({
        elements: LINK_SELECTOR,
        selectors: SELECTORS,
        cacheBust: false,
    });
    // Pjax reloads the page even when history traversal only changes the
    // fragment of the page already on screen (e.g. Back after a TOC link or
    // the comments button). Keep the DOM and let the browser handle it.
    const loadUrl = pjax.loadUrl;
    if (typeof loadUrl === 'function') {
        pjax.loadUrl = function (url, options) {
            if (
                options
                && options.history === false
                && (options.backward || options.forward)
                && normalizeUrl(url, window.location.href) === renderedPageUrl
            ) {
                if (!scrollToHash() && Array.isArray(options.scrollPos)) {
                    window.scrollTo(options.scrollPos[0], options.scrollPos[1]);
                }
                return;
            }
            return loadUrl.call(this, url, options);
        };
    }
    window.loveitPjax = pjax;

    // Fragment links stay in the document. Remember the scroll position of
    // the entry being left so Back restores it (scrollRestoration is manual).
    // Capture first so APlayer's anchor smooth-scroll handler sees the click
    // as handled and leaves history to this controller.
    document.addEventListener('click', event => {
        if (
            event.defaultPrevented
            || event.button !== 0
            || event.metaKey
            || event.ctrlKey
            || event.shiftKey
            || event.altKey
        ) return;
        const link = event.target && typeof event.target.closest === 'function'
            ? event.target.closest('a[href]')
            : null;
        if (!link || link.hasAttribute('download')) return;
        const linkTarget = link.getAttribute('target');
        if (linkTarget && linkTarget !== '_self') return;
        const raw = link.getAttribute('href');
        if (!raw) return;
        let url;
        try {
            url = new URL(raw, window.location.href);
        } catch (_err) {
            return;
        }
        if (
            url.origin !== window.location.origin
            || url.pathname + url.search !== window.location.pathname + window.location.search
            || url.hash.length < 2
        ) return;
        const target = findHashTarget(url.hash);
        if (!target) return;
        event.preventDefault();
        if (url.href === window.location.href) {
            target.scrollIntoView();
            return;
        }
        const state = history.state && typeof history.state === 'object' ? history.state : {};
        const uid = state.uid != null ? state.uid : (pjax && pjax.lastUid != null ? pjax.lastUid : Date.now());
        history.replaceState({
            ...state,
            url: state.url || normalizeUrl(window.location.href, window.location.href),
            title: state.title || document.title,
            uid,
            scrollPos: [window.scrollX, window.scrollY],
        }, document.title);
        history.pushState({
            url: url.href,
            title: document.title,
            uid,
            scrollPos: null,
        }, document.title, url.href);
        target.scrollIntoView();
        window.dispatchEvent(new Event('hashchange'));
    }, true);

    document.addEventListener('pjax:send', event => {
        pendingHref = event.triggerElement && event.triggerElement.href ? event.triggerElement.href : null;
    });

    document.addEventListener('pjax:error', event => {
        const target = (event.request && event.request.responseURL) || pendingHref;
        if (!target || target === window.location.href) {
            window.location.reload();
        } else {
            window.location.href = target;
        }
    });

    document.addEventListener('pjax:success', event => {
        const request = event.request;
        const html = request && request.responseText;
        if (typeof html !== 'string') {
            window.location.reload();
            return;
        }
        pjax.refresh();
        const currentSequence = ++sequence;
        cleanupActivePage();

        let newDoc;
        try {
            newDoc = new DOMParser().parseFromString(html, 'text/html');
        } catch (err) {
            console.error('LoveIt PJAX: failed to parse the new page.', err);
            window.location.reload();
            return;
        }
        if (
            newDoc.documentElement.lang !== document.documentElement.lang
            || newDoc.documentElement.dir !== document.documentElement.dir
            || !newDoc.querySelector('main.main')
        ) {
            window.location.reload();
            return;
        }
        const config = readConfig(newDoc);
        if (!config) {
            console.error('LoveIt PJAX: the new page has no readable LoveIt config; reloading.');
            window.location.reload();
            return;
        }

        renderedPageUrl = normalizeUrl(window.location.href, window.location.href);
        syncChrome(newDoc);
        trackPageView();

        const baseUrl = (request && request.responseURL) || window.location.href;
        (async () => {
            let assetInfo = { autoInitScripts: new Set() };
            try {
                assetInfo = await ensurePageAssets(newDoc, baseUrl);
            } catch (err) {
                console.error('LoveIt PJAX: failed to load page assets.', err);
            }
            if (currentSequence !== sequence) return;
            try {
                const root = document.querySelector('main.main');
                if (!root) throw new Error('main.main is missing');
                window.config = config;
                const cleanups = [];
                const theme = new Theme();
                activePage = { theme, cleanups };
                initPage(theme, root, cleanups, assetInfo.autoInitScripts, newDoc, baseUrl);
                pjax.refresh();
                if (window.location.hash) {
                    window.requestAnimationFrame(() => {
                        if (currentSequence === sequence) scrollToHash();
                    });
                }
            } catch (err) {
                console.error('LoveIt PJAX: failed to initialize the new page.', err);
                cleanupActivePage();
                window.location.reload();
            }
        })();
    });
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startPjax, { once: true });
} else {
    startPjax();
}