(() => {
  'use strict';

  /* ------------------------------------------------------------------------
     Constants and state
     ------------------------------------------------------------------------ */
  const STORAGE_KEY = 'folio.notebook.v1';
  const THEME_KEY = 'folio.theme';
  const PREVIEW_KEY = 'folio.preview';
  const PAGES_KEY = 'folio.pages';

  const MAX_TITLE_LENGTH = 80;
  const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
  const MAX_ZIP_BYTES = 60 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  const MAX_IMAGE_DIMENSION = 1600;
  const MAX_ZIP_PAGES = 100;
  const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024;
  const MAX_ZIP_UNPACKED_BYTES = 96 * 1024 * 1024;
  const MAX_MANIFEST_BYTES = 1024 * 1024;

  const IMAGE_MIME_BY_EXT = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    avif: 'image/avif',
    bmp: 'image/bmp'
  };

  const IMAGE_EXT_BY_MIME = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'image/bmp': 'bmp'
  };

  const els = {};
  let state = { pages: [], activePageId: null };
  let theme = 'light';
  let previewVisible = true;
  let pagesVisible = true;
  let toastTimeout = null;
  let toastLeaveTimeout = null;
  let saveTimer = null;
  let previewFrame = null;
  let outlineScrollFrame = null;
  let exporting = false;
  let exportMenuOpen = false;
  let copyResetTimer = null;
  let lastDeleted = null;
  let loadWarning = null;
  let libsWarned = false;
  let persistErrorNotified = false;

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */
  const pad2 = (value) => String(value).padStart(2, '0');

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function slugify(value, fallback = 'page') {
    const slug = String(value == null ? '' : value)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return slug || fallback;
  }

  function headingSlug(value) {
    return String(value == null ? '' : value)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  function encodeAssetRef(ref) {
    return String(ref == null ? '' : ref)
      .split('/')
      .map((segment) =>
        encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
      )
      .join('/');
  }

  function stripBom(text) {
    return String(text || '').replace(/^\uFEFF/, '');
  }

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
  }

  function plural(count, singular, pluralForm) {
    return count === 1 ? singular : pluralForm || `${singular}s`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatLongDate() {
    try {
      return new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }).format(new Date());
    } catch (error) {
      return new Date().toLocaleDateString();
    }
  }

  function dateStamp() {
    const now = new Date();
    return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function storageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function imageMimeFromName(name) {
    const clean = String(name || '').split('#')[0].split('?')[0];
    const match = clean.match(/\.([a-z0-9]+)$/i);
    if (!match) return '';
    return IMAGE_MIME_BY_EXT[match[1].toLowerCase()] || '';
  }

  function extensionForType(type) {
    const clean = String(type || '').toLowerCase();
    return IMAGE_EXT_BY_MIME[clean] || '';
  }

  function isImageDataUrl(value) {
    return typeof value === 'string' && /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9=+-]+)*,/i.test(value);
  }

  function normalizeAssetKey(ref) {
    if (typeof ref !== 'string') return null;
    let clean = ref.trim().replace(/\\/g, '/');
    if (!clean) return null;
    clean = clean.split('#')[0].split('?')[0];
    while (clean.startsWith('./')) clean = clean.slice(2);
    if (!clean || clean.startsWith('/') || clean.startsWith('//')) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) return null;
    try {
      clean = decodeURIComponent(clean);
    } catch (error) {
      /* Keep the un-decoded path. */
    }
    const parts = clean.split('/');
    if (parts.some((part) => part === '..')) return null;
    clean = parts.filter((part) => part && part !== '.').join('/');
    return clean || null;
  }

  function displayTitle(page) {
    const title = page && typeof page.title === 'string' ? page.title.replace(/\s+/g, ' ').trim() : '';
    return title || 'Untitled page';
  }

  function wordLabel(count) {
    return `${formatNumber(count)} ${plural(count, 'word')}`;
  }

  /* ------------------------------------------------------------------------
     Notebook pages and first-run notebook
     ------------------------------------------------------------------------ */
  function createSeedIllustration() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 330">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8ecd9"/><stop offset="1" stop-color="#f2d7bd"/></linearGradient>
  <linearGradient id="far" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b9cfb8"/><stop offset="1" stop-color="#9dbda6"/></linearGradient>
  <linearGradient id="mid" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7da590"/><stop offset="1" stop-color="#5f8c79"/></linearGradient>
  <linearGradient id="near" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#31574c"/><stop offset="1" stop-color="#203c34"/></linearGradient>
</defs>
<rect width="800" height="330" fill="url(#sky)"/>
<circle cx="566" cy="126" r="112" fill="#f1a43c" opacity=".16"/>
<circle cx="566" cy="126" r="82" fill="#f1a43c" opacity=".32"/>
<circle cx="566" cy="126" r="58" fill="#eb6843"/>
<path d="M0 238 C104 198 212 198 306 224 C418 254 512 218 626 198 C700 185 756 190 800 202 L800 330 L0 330 Z" fill="url(#far)"/>
<path d="M0 268 C112 238 232 250 348 264 C466 278 566 246 676 240 C726 238 768 244 800 252 L800 330 L0 330 Z" fill="url(#mid)"/>
<path d="M0 300 C134 278 278 292 416 296 C548 300 652 280 800 286 L800 330 L0 330 Z" fill="url(#near)"/>
<path d="M398 330 C426 310 474 302 494 286 C512 272 474 260 498 248 C514 240 530 236 546 234" fill="none" stroke="#f5e8d6" stroke-width="15" stroke-linecap="round" opacity=".72"/>
<g fill="none" stroke="#2c5147" stroke-width="2.6" stroke-linecap="round" opacity=".42">
  <path d="M92 88c11-9 22-9 33 0 11-9 22-9 33 0"/>
  <path d="M188 116c8-7 16-7 24 0 8-7 16-7 24 0"/>
  <path d="M120 140c6-5 12-5 18 0 6-5 12-5 18 0"/>
</g>
<g fill="#f8ecd9" opacity=".55">
  <circle cx="70" cy="220" r="2"/><circle cx="694" cy="86" r="2.2"/><circle cx="722" cy="112" r="1.6"/><circle cx="304" cy="70" r="1.8"/><circle cx="264" cy="150" r="1.5"/><circle cx="744" cy="166" r="2"/>
</g>
</svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function createSeedState() {
    const now = Date.now();
    const illustration = createSeedIllustration();

    const welcome = [
      '# A quieter place to write.',
      '',
      'Folio is a calm Markdown notebook that lives entirely in your browser. No account, no upload, no noise — just your words and a clear view of them.',
      '',
      '![Warm sun over layered green hills](assets/quiet-morning.svg "A quiet morning · illustration")',
      '',
      '> **Local by design.** Every page stays in this browser. Your notes never leave this device unless you export them.',
      '',
      '## Everything you need, nothing more',
      '',
      '- **Write** in plain Markdown with a focused, distraction-free editor.',
      '- **Arrange** your thoughts across as many notebook pages as you like.',
      '- **Share** any page as a ZIP bundle, a polished HTML file, or a print-ready PDF.',
      '',
      '### A small ritual to try',
      '',
      '- [x] Rename this page in the title field above.',
      '- [x] Press **Copy text** to copy the whole page at once.',
      '- [ ] Drop an image into the editor, then export a ZIP to see it packed inside.',
      '',
      '```js',
      'const note = {',
      '  where: "this browser",',
      '  format: "Markdown",',
      '  ready: true',
      '};',
      '```',
      '',
      '*Tip: switch to dark mode any time with the moon button in the top bar.*'
    ].join('\n');

    const fieldNotes = [
      '# Field notes',
      '',
      'A page for loose thoughts, lists, and things worth remembering.',
      '',
      '## Today',
      '',
      '- [x] Morning walk before the city woke up',
      '- [ ] Finish the chapter on slow mornings',
      '- [ ] Call the bookshop about the order',
      '',
      '## Something I noticed',
      '',
      '> The light changes fastest just before it settles.',
      '',
      '| Time | Light | Feeling |',
      '| --- | --- | --- |',
      '| 6:40 | Soft gold | Curious |',
      '| 7:15 | Clear white | Awake |',
      '| 8:00 | Bright | Ready |',
      '',
      '**Next:** add a sketch or a photo from the walk.'
    ].join('\n');

    const readingList = [
      '# Reading list',
      '',
      'Books and essays waiting on the nightstand.',
      '',
      '## In progress',
      '',
      '1. *The Creative Act* — Rick Rubin',
      '2. *A Field Guide to Getting Lost* — Rebecca Solnit',
      '3. *Four Thousand Weeks* — Oliver Burkeman',
      '',
      '## Up next',
      '',
      '- [ ] *Braiding Sweetgrass* — Robin Wall Kimmerer',
      '- [ ] *The Art of Noticing* — Rob Walker',
      '- [ ] *Several Short Sentences About Writing* — Verlyn Klinkenborg',
      '',
      '---',
      '',
      '*“Read not to contradict, but to weigh and consider.”* — Francis Bacon'
    ].join('\n');

    const pages = [
      {
        id: makeId(),
        title: 'Welcome to Folio',
        content: welcome,
        assets: {
          'assets/quiet-morning.svg': { type: 'image/svg+xml', dataUrl: illustration }
        },
        createdAt: now - 5000,
        updatedAt: now
      },
      {
        id: makeId(),
        title: 'Field notes',
        content: fieldNotes,
        assets: {},
        createdAt: now - 86400000,
        updatedAt: now - 86400000
      },
      {
        id: makeId(),
        title: 'Reading list',
        content: readingList,
        assets: {},
        createdAt: now - 172800000,
        updatedAt: now - 172800000
      }
    ];

    return { pages, activePageId: pages[0].id };
  }

  function normalizeAssets(rawAssets) {
    const out = {};
    if (!rawAssets || typeof rawAssets !== 'object' || Array.isArray(rawAssets)) return out;
    Object.keys(rawAssets).slice(0, 200).forEach((key) => {
      const value = rawAssets[key];
      if (!value || typeof value !== 'object') return;
      const cleanKey = normalizeAssetKey(key);
      if (!cleanKey) return;
      const dataUrl = typeof value.dataUrl === 'string' ? value.dataUrl : '';
      if (!isImageDataUrl(dataUrl)) return;
      const mimeMatch = dataUrl.match(/^data:([^;,]+)/i);
      const type = (mimeMatch ? mimeMatch[1] : value.type || 'image/png').toLowerCase();
      if (!type.startsWith('image/')) return;
      out[cleanKey] = { type, dataUrl };
    });
    return out;
  }

  function createPage(data = {}) {
    const now = Date.now();
    return {
      id: typeof data.id === 'string' && data.id ? data.id : makeId(),
      title: typeof data.title === 'string' ? data.title.slice(0, MAX_TITLE_LENGTH) : 'Untitled page',
      content: typeof data.content === 'string' ? data.content : '',
      assets: normalizeAssets(data.assets),
      createdAt: Number.isFinite(data.createdAt) ? data.createdAt : now,
      updatedAt: Number.isFinite(data.updatedAt) ? data.updatedAt : now
    };
  }

  function normalizeStoredPage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return createPage({
      id: raw.id,
      title: raw.title,
      content: raw.content,
      assets: raw.assets,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt
    });
  }

  function loadState() {
    const raw = storageGet(STORAGE_KEY);
    if (!raw) return createSeedState();
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.pages)) throw new Error('Invalid notebook');
      const seen = new Set();
      const pages = [];
      parsed.pages.forEach((item) => {
        const page = normalizeStoredPage(item);
        if (!page) return;
        if (seen.has(page.id)) page.id = makeId();
        seen.add(page.id);
        pages.push(page);
      });
      if (!pages.length) throw new Error('Empty notebook');
      const activePageId = pages.some((page) => page.id === parsed.activePageId)
        ? parsed.activePageId
        : pages[0].id;
      return { pages, activePageId };
    } catch (error) {
      loadWarning = 'Saved notebook data could not be read. A fresh notebook was opened.';
      return createSeedState();
    }
  }

  /* ------------------------------------------------------------------------
     DOM references
     ------------------------------------------------------------------------ */
  function cacheElements() {
    const id = (value) => document.getElementById(value);
    els.copyBtn = id('copyBtn');
    els.copyIcon = id('copyIcon');
    els.copyLabel = id('copyLabel');
    els.importBtn = id('importBtn');
    els.importInput = id('importInput');
    els.imageInput = id('imageInput');
    els.pagesPanel = id('pagesPanel');
    els.pagesToggle = id('pagesToggle');
    els.pagesToggleLabel = id('pagesToggleLabel');
    els.pagesCollapseBtn = id('pagesCollapseBtn');
    els.previewToggle = id('previewToggle');
    els.previewToggleIcon = id('previewToggleIcon');
    els.previewToggleLabel = id('previewToggleLabel');
    els.exportWrap = id('exportWrap');
    els.exportBtn = id('exportBtn');
    els.exportIcon = id('exportIcon');
    els.exportLabel = id('exportLabel');
    els.exportMenu = id('exportMenu');
    els.themeToggle = id('themeToggle');
    els.themeIcon = id('themeIcon');
    els.workspace = id('workspace');
    els.pageList = id('pageList');
    els.pageCount = id('pageCount');
    els.newPageBtn = id('newPageBtn');
    els.pageTitle = id('pageTitle');
    els.pageIndex = id('pageIndex');
    els.saveState = id('saveState');
    els.saveIcon = id('saveIcon');
    els.saveStateText = id('saveStateText');
    els.editorPanel = id('editorPanel');
    els.editorToolbar = id('editorToolbar');
    els.editorWrap = id('editorWrap');
    els.markdownEditor = id('markdownEditor');
    els.positionInfo = id('positionInfo');
    els.wordCountFoot = id('wordCountFoot');
    els.charCountFoot = id('charCountFoot');
    els.previewPanel = id('previewPanel');
    els.previewCollapseBtn = id('previewCollapseBtn');
    els.previewScroll = id('previewScroll');
    els.previewContent = id('previewContent');
    els.emptyPreview = id('emptyPreview');
    els.previewCountLabel = id('previewCountLabel');
    els.outlineNav = id('outlineNav');
    els.outlineList = id('outlineList');
    els.outlineEmpty = id('outlineEmpty');
    els.statWords = id('statWords');
    els.statRead = id('statRead');
    els.statLines = id('statLines');
    els.storageSize = id('storageSize');
    els.toastRegion = id('toastRegion');
  }

  function getActivePage() {
    return state.pages.find((page) => page.id === state.activePageId) || state.pages[0] || null;
  }

  function librariesReady() {
    return Boolean(window.marked && window.DOMPurify && window.JSZip && window.html2pdf);
  }

  function showLibraryWarningOnce() {
    if (libsWarned) return;
    libsWarned = true;
    showToast('Preview tools did not load. Check your connection, then reload.', 'error', { duration: 6000 });
  }

  /* ------------------------------------------------------------------------
     Theme, pages and preview visibility (all only change when the user asks)
     ------------------------------------------------------------------------ */
  function applyTheme(nextTheme, { persist = true } = {}) {
    theme = nextTheme === 'dark' ? 'dark' : 'light';
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    els.themeIcon.className = `fa-solid ${isDark ? 'fa-sun' : 'fa-moon'}`;
    const action = isDark ? 'Switch to light mode' : 'Switch to dark mode';
    els.themeToggle.setAttribute('aria-label', action);
    els.themeToggle.title = action;
    els.themeToggle.setAttribute('aria-pressed', String(isDark));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#0f1412' : '#f1ece2');
    if (persist) storageSet(THEME_KEY, theme);
  }

  function setPagesVisible(visible, { persist = true } = {}) {
    pagesVisible = Boolean(visible);
    els.workspace.classList.toggle('pages-collapsed', !pagesVisible);
    els.pagesPanel.hidden = !pagesVisible;
    els.pagesToggle.setAttribute('aria-expanded', String(pagesVisible));
    els.pagesCollapseBtn.setAttribute('aria-expanded', String(pagesVisible));
    const action = pagesVisible ? 'Hide pages' : 'Show pages';
    els.pagesToggle.title = action;
    els.pagesToggle.setAttribute('aria-label', action);
    els.pagesToggleLabel.textContent = action;
    if (persist) storageSet(PAGES_KEY, pagesVisible ? 'open' : 'closed');
  }

  function setPreviewVisible(visible, { persist = true, refresh = true } = {}) {
    previewVisible = Boolean(visible);
    els.workspace.classList.toggle('preview-collapsed', !previewVisible);
    els.previewPanel.hidden = !previewVisible;
    els.previewToggle.setAttribute('aria-expanded', String(previewVisible));
    const action = previewVisible ? 'Hide preview' : 'Show preview';
    els.previewToggle.title = action;
    els.previewToggle.setAttribute('aria-label', action);
    els.previewToggleLabel.textContent = action;
    els.previewToggleIcon.className = `fa-solid ${previewVisible ? 'fa-eye-slash' : 'fa-eye'}`;
    if (persist) storageSet(PREVIEW_KEY, previewVisible ? 'open' : 'closed');
    if (previewVisible && refresh) updatePreview();
  }

  /* ------------------------------------------------------------------------
     Saving
     ------------------------------------------------------------------------ */
  function setSaveState(status) {
    const states = {
      saved: {
        icon: 'fa-circle-check',
        text: 'Saved',
        cls: '',
        title: 'Saved in this browser'
      },
      saving: {
        icon: 'fa-arrow-rotate-right fa-spin',
        text: 'Saving…',
        cls: 'is-saving',
        title: 'Saving to this browser'
      },
      error: {
        icon: 'fa-triangle-exclamation',
        text: 'Not saved',
        cls: 'is-error',
        title: 'Not saved. Browser storage is full or unavailable.'
      }
    };
    const config = states[status] || states.saved;
    els.saveState.classList.remove('is-saving', 'is-error');
    if (config.cls) els.saveState.classList.add(config.cls);
    els.saveIcon.className = `fa-solid ${config.icon}`;
    els.saveStateText.textContent = config.text;
    els.saveState.title = config.title;
  }

  function updateStorageLine(byteCount) {
    els.storageSize.textContent = formatBytes(byteCount);
  }

  function persistNow({ announce = true } = {}) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const payload = JSON.stringify({
      version: 1,
      activePageId: state.activePageId,
      pages: state.pages,
      savedAt: Date.now()
    });
    try {
      window.localStorage.setItem(STORAGE_KEY, payload);
      persistErrorNotified = false;
      updateStorageLine(payload.length * 2);
      if (announce) setSaveState('saved');
      return true;
    } catch (error) {
      els.storageSize.textContent = 'Unavailable';
      if (announce) setSaveState('error');
      return false;
    }
  }

  function notifyPersistFailureOnce() {
    if (persistErrorNotified) return;
    persistErrorNotified = true;
    showToast('Could not save to browser storage. It may be full or blocked. Export the page to keep it safe.', 'error', { duration: 6000 });
  }

  function schedulePersist() {
    setSaveState('saving');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const ok = persistNow({ announce: true });
      if (!ok) notifyPersistFailureOnce();
    }, 280);
  }

  /* ------------------------------------------------------------------------
     Statistics and cursor position
     ------------------------------------------------------------------------ */
  function getStats(text) {
    const source = typeof text === 'string' ? text : '';
    const plain = source
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, ' $1 ')
      .replace(/^\s{0,3}#{1,6}\s+/gm, ' ')
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/gm, ' ')
      .replace(/^\s*>\s?/gm, ' ')
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, ' ')
      .replace(/`([^`]*)`/g, ' $1 ');
    const words = (plain.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) || []).length;
    const lines = source.length ? source.split(/\r\n|\r|\n/).length : 0;
    const chars = source.length;
    const readMinutes = words ? Math.max(1, Math.ceil(words / 200)) : 0;
    return { words, lines, chars, readMinutes };
  }

  function updateStatsUI(page, stats) {
    els.statWords.textContent = formatNumber(stats.words);
    els.statRead.textContent = `${stats.readMinutes} min`;
    els.statLines.textContent = formatNumber(stats.lines);
    els.wordCountFoot.textContent = wordLabel(stats.words);
    els.charCountFoot.textContent = `${formatNumber(stats.chars)} ${plural(stats.chars, 'character')}`;
    els.previewCountLabel.textContent = page.content.trim()
      ? `${wordLabel(stats.words)} in preview`
      : 'No content yet';
  }

  function updateStats(page) {
    const stats = getStats(page.content);
    updateStatsUI(page, stats);
    return stats;
  }

  function updatePosition() {
    const editor = els.markdownEditor;
    const before = editor.value.slice(0, editor.selectionStart || 0);
    const lines = before.split('\n');
    const line = lines.length;
    const column = lines[lines.length - 1].length + 1;
    els.positionInfo.textContent = `Ln ${line}, Col ${column}`;
  }

  /* ------------------------------------------------------------------------
     Page list and active page
     ------------------------------------------------------------------------ */
  function findAsset(assets, ref) {
    if (!assets || typeof assets !== 'object' || typeof ref !== 'string') return null;
    if (assets[ref]) return assets[ref];
    const key = normalizeAssetKey(ref);
    if (key && assets[key]) return assets[key];
    return null;
  }

  function renderPageList() {
    els.pageList.replaceChildren();
    state.pages.forEach((page, index) => {
      const active = page.id === state.activePageId;
      const item = document.createElement('li');
      item.className = `page-item${active ? ' is-active' : ''}`;
      item.dataset.pageId = page.id;

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'page-select';
      select.dataset.action = 'select';
      select.setAttribute('aria-label', `Open page ${index + 1}: ${displayTitle(page)}`);
      if (active) select.setAttribute('aria-current', 'page');

      const number = document.createElement('span');
      number.className = 'page-num';
      number.setAttribute('aria-hidden', 'true');
      number.textContent = pad2(index + 1);

      const copy = document.createElement('span');
      copy.className = 'page-copy';
      const name = document.createElement('span');
      name.className = 'page-name';
      name.textContent = displayTitle(page);
      const meta = document.createElement('span');
      meta.className = 'page-meta';
      meta.textContent = wordLabel(getStats(page.content).words);
      copy.append(name, meta);
      select.append(number, copy);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'page-delete';
      remove.dataset.action = 'delete';
      remove.setAttribute('aria-label', `Delete page: ${displayTitle(page)}`);
      remove.title = state.pages.length <= 1 ? 'Keep at least one page' : 'Delete page';
      if (state.pages.length <= 1) remove.disabled = true;
      remove.innerHTML = '<i class="fa-regular fa-trash-can" aria-hidden="true"></i>';

      item.append(select, remove);
      els.pageList.append(item);
    });
    els.pageCount.textContent = String(state.pages.length);
    els.pageCount.setAttribute('aria-label', `${state.pages.length} ${plural(state.pages.length, 'page')}`);
  }

  function findPageItem(pageId) {
    return Array.from(els.pageList.children).find((item) => item.dataset.pageId === pageId) || null;
  }

  function updateActiveListItem(page, stats) {
    const item = findPageItem(page.id);
    if (!item) return;
    const index = state.pages.indexOf(page);
    const title = displayTitle(page);
    const name = item.querySelector('.page-name');
    const meta = item.querySelector('.page-meta');
    const select = item.querySelector('.page-select');
    const remove = item.querySelector('.page-delete');
    if (name) name.textContent = title;
    if (meta) meta.textContent = wordLabel(stats.words);
    if (select) select.setAttribute('aria-label', `Open page ${index + 1}: ${title}`);
    if (remove) remove.setAttribute('aria-label', `Delete page: ${title}`);
  }

  function scrollActiveIntoView() {
    requestAnimationFrame(() => {
      const item = findPageItem(state.activePageId);
      if (item) item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  function cancelPreviewFrame() {
    if (previewFrame) {
      cancelAnimationFrame(previewFrame);
      previewFrame = null;
    }
  }

  function renderActivePage() {
    const page = getActivePage();
    if (!page) return;
    cancelPreviewFrame();
    const index = state.pages.indexOf(page);
    els.pageIndex.textContent = `Page ${pad2(index + 1)}`;
    els.pageTitle.value = page.title;
    els.markdownEditor.value = page.content;
    els.markdownEditor.scrollTop = 0;
    els.markdownEditor.setSelectionRange(0, 0);
    updateStats(page);
    updatePreview();
    updatePosition();
  }

  function handleEditorInput({ persist = true } = {}) {
    const page = getActivePage();
    if (!page) return;
    page.content = els.markdownEditor.value;
    page.updatedAt = Date.now();
    const stats = getStats(page.content);
    updateStatsUI(page, stats);
    updateActiveListItem(page, stats);
    updatePosition();
    schedulePreview();
    if (persist) schedulePersist();
  }

  function schedulePreview() {
    cancelPreviewFrame();
    previewFrame = requestAnimationFrame(() => {
      previewFrame = null;
      updatePreview();
    });
  }

  /* ------------------------------------------------------------------------
     Markdown rendering and preview
     ------------------------------------------------------------------------ */
  function renderMarkdownDocument(markdown, assets, { interactive = true } = {}) {
    if (!window.marked || !window.DOMPurify) return null;
    let raw;
    try {
      raw = window.marked.parse(markdown || '', { gfm: true, breaks: false, async: false });
    } catch (error) {
      console.error('Markdown parse failed:', error);
      return null;
    }
    if (typeof raw !== 'string') raw = String(raw || '');

    const clean = window.DOMPurify.sanitize(raw, {
      ADD_TAGS: ['input'],
      FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'link', 'meta', 'base'],
      FORBID_ATTR: ['style']
    });
    const doc = new DOMParser().parseFromString(clean, 'text/html');
    const root = doc.body;

    root.querySelectorAll('img').forEach((img) => {
      const source = img.getAttribute('src') || '';
      const asset = findAsset(assets, source);
      if (asset) img.setAttribute('src', asset.dataUrl);
      img.setAttribute('draggable', 'false');
      if (interactive) {
        img.setAttribute('loading', 'lazy');
        img.setAttribute('decoding', 'async');
      }
    });

    root.querySelectorAll('a').forEach((link) => {
      const href = link.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) || href.startsWith('//')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
      }
    });

    root.querySelectorAll('li input[type="checkbox"]').forEach((checkbox) => {
      const item = checkbox.closest('li');
      if (!item) return;
      item.classList.add('task-item');
      const list = item.parentElement;
      if (list && (list.tagName === 'UL' || list.tagName === 'OL')) list.classList.add('task-list');
      checkbox.disabled = true;
      checkbox.setAttribute('disabled', '');
      checkbox.setAttribute('aria-label', checkbox.hasAttribute('checked') ? 'Completed task' : 'Open task');
    });
    root.querySelectorAll('input').forEach((input) => {
      input.disabled = true;
      input.setAttribute('disabled', '');
    });

    root.querySelectorAll('table').forEach((table) => {
      const wrap = doc.createElement('div');
      wrap.className = 'table-wrap';
      table.replaceWith(wrap);
      wrap.appendChild(table);
    });

    root.querySelectorAll('p').forEach((paragraph) => {
      const meaningful = Array.from(paragraph.childNodes).filter((node) => {
        return !(node.nodeType === 3 && !node.nodeValue.trim());
      });
      if (meaningful.length !== 1 || meaningful[0].nodeType !== 1 || meaningful[0].tagName !== 'IMG') return;
      const img = meaningful[0];
      const figure = doc.createElement('figure');
      const caption = img.getAttribute('title') || '';
      paragraph.replaceWith(figure);
      figure.appendChild(img);
      if (caption) {
        const figcaption = doc.createElement('figcaption');
        figcaption.textContent = caption;
        figure.appendChild(figcaption);
      }
    });

    root.querySelectorAll('pre').forEach((pre) => {
      const code = pre.querySelector('code');
      if (!code) return;
      const languageClass = Array.from(code.classList).find((name) => name.startsWith('language-'));
      const language = languageClass ? languageClass.slice(9) : '';
      const shell = doc.createElement('div');
      shell.className = 'code-block';
      const head = doc.createElement('div');
      head.className = 'code-head';
      const label = doc.createElement('span');
      label.textContent = language || 'code';
      head.appendChild(label);
      if (interactive) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'code-copy';
        button.dataset.action = 'copy-code';
        button.setAttribute('aria-label', 'Copy code block');
        const icon = doc.createElement('i');
        icon.className = 'fa-regular fa-copy';
        icon.setAttribute('aria-hidden', 'true');
        const text = doc.createElement('span');
        text.textContent = 'Copy';
        button.append(icon, text);
        head.appendChild(button);
      }
      pre.replaceWith(shell);
      shell.append(head, pre);
    });

    const headings = [];
    const usedIds = new Set();
    const slugTargets = new Map();
    let headingCount = 0;
    root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
      headingCount += 1;
      const text = (heading.textContent || '').replace(/\s+/g, ' ').trim();
      const explicit = (heading.getAttribute('id') || '').trim();
      const keepExplicit = /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(explicit);
      const base = (keepExplicit ? explicit : headingSlug(text)) || `section-${headingCount}`;
      let id = base;
      let suffix = 1;
      while (usedIds.has(id)) {
        id = `${base}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(id);
      heading.id = id;
      const slug = headingSlug(text);
      if (slug && !slugTargets.has(slug)) slugTargets.set(slug, id);
      const level = Number(heading.tagName.slice(1));
      if (text && level <= 3) headings.push({ id, text, level });
    });

    // Point in-page links at the real heading IDs, including shortened or
    // percent-encoded fragments such as "#the-tips" or "#the%20tips".
    const availableIds = new Set(usedIds);
    root.querySelectorAll('[id]').forEach((el) => {
      if (el.id) availableIds.add(el.id);
    });
    root.querySelectorAll('a[href^="#"]').forEach((link) => {
      const raw = (link.getAttribute('href') || '').slice(1);
      if (!raw) return;
      let fragment = raw;
      try {
        fragment = decodeURIComponent(raw);
      } catch (error) {
        /* Use the raw fragment. */
      }
      const slug = headingSlug(fragment);
      const resolved = availableIds.has(fragment)
        ? fragment
        : slugTargets.get(slug) || (slug && availableIds.has(slug) ? slug : '');
      if (resolved) link.setAttribute('href', `#${encodeURIComponent(resolved)}`);
    });

    return { html: root.innerHTML, headings };
  }

  function showEmptyPreview() {
    els.previewContent.replaceChildren();
    els.previewContent.hidden = true;
    els.emptyPreview.hidden = false;
    els.previewScroll.classList.add('is-empty');
    renderOutline([]);
  }

  function showPlainPreview(content) {
    els.previewScroll.classList.remove('is-empty');
    els.emptyPreview.hidden = true;
    els.previewContent.hidden = false;
    els.previewContent.replaceChildren();
    const pre = document.createElement('pre');
    pre.textContent = content;
    pre.style.whiteSpace = 'pre-wrap';
    els.previewContent.appendChild(pre);
    renderOutline([]);
  }

  function renderOutline(headings) {
    els.outlineList.replaceChildren();
    setActiveOutline(null);
    if (!headings.length) {
      els.outlineNav.hidden = true;
      els.outlineEmpty.hidden = false;
      return;
    }
    els.outlineNav.hidden = false;
    els.outlineEmpty.hidden = true;
    headings.slice(0, 60).forEach((heading) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `outline-link level-${Math.min(heading.level, 3)}`;
      button.dataset.outlineTarget = heading.id;
      button.title = heading.text;
      const mark = document.createElement('span');
      mark.className = 'outline-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = `H${heading.level}`;
      const text = document.createElement('span');
      text.className = 'outline-text';
      text.textContent = heading.text;
      button.append(mark, text);
      item.appendChild(button);
      els.outlineList.appendChild(item);
    });
  }

  function setActiveOutline(id) {
    els.outlineList.querySelectorAll('.outline-link').forEach((button) => {
      button.classList.toggle('is-active', Boolean(id) && button.dataset.outlineTarget === id);
    });
  }

  function syncActiveOutline() {
    if (!previewVisible || els.previewContent.hidden) return;
    const headings = Array.from(els.previewContent.querySelectorAll('h1[id], h2[id], h3[id]'));
    if (!headings.length) return;
    const threshold = els.previewScroll.getBoundingClientRect().top + 64;
    let activeId = headings[0].id;
    headings.forEach((heading) => {
      if (heading.getBoundingClientRect().top <= threshold) activeId = heading.id;
    });
    setActiveOutline(activeId);
  }

  function updatePreview() {
    const page = getActivePage();
    if (!page) return;
    if (!page.content.trim()) {
      showEmptyPreview();
      return;
    }
    const rendered = renderMarkdownDocument(page.content, page.assets, { interactive: true });
    if (!rendered) {
      showLibraryWarningOnce();
      showPlainPreview(page.content);
      return;
    }
    if (!rendered.html.trim()) {
      showEmptyPreview();
      return;
    }
    els.previewScroll.classList.remove('is-empty');
    els.emptyPreview.hidden = true;
    els.previewContent.hidden = false;
    els.previewContent.innerHTML = rendered.html;
    renderOutline(rendered.headings);
    requestAnimationFrame(syncActiveOutline);
  }

  function handleOutlineClick(event) {
    const button = event.target.closest('[data-outline-target]');
    if (!button) return;
    const id = button.dataset.outlineTarget;
    const reveal = () => {
      const target = document.getElementById(id);
      if (!target) return;
      target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      target.classList.remove('is-flash');
      void target.offsetWidth;
      target.classList.add('is-flash');
      setActiveOutline(id);
    };
    if (!previewVisible) {
      setPreviewVisible(true);
      requestAnimationFrame(() => requestAnimationFrame(reveal));
    } else {
      reveal();
    }
  }

  /* ------------------------------------------------------------------------
     Editor commands
     ------------------------------------------------------------------------ */
  function applyEditorChange(nextValue, selectionStart, selectionEnd, { persist = true } = {}) {
    els.markdownEditor.value = nextValue;
    els.markdownEditor.focus();
    els.markdownEditor.setSelectionRange(selectionStart, selectionEnd);
    handleEditorInput({ persist });
  }

  function toggleInline(before, after, placeholder) {
    const editor = els.markdownEditor;
    const value = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const selected = value.slice(start, end);

    if (
      start >= before.length &&
      value.slice(start - before.length, start) === before &&
      value.slice(end, end + after.length) === after
    ) {
      const next = value.slice(0, start - before.length) + selected + value.slice(end + after.length);
      applyEditorChange(next, start - before.length, end - before.length);
      return;
    }

    if (
      selected.length >= before.length + after.length &&
      selected.startsWith(before) &&
      selected.endsWith(after)
    ) {
      const inner = selected.slice(before.length, selected.length - after.length);
      const next = value.slice(0, start) + inner + value.slice(end);
      applyEditorChange(next, start, start + inner.length);
      return;
    }

    const inner = selected || placeholder;
    const next = value.slice(0, start) + before + inner + after + value.slice(end);
    const innerStart = start + before.length;
    applyEditorChange(next, innerStart, innerStart + inner.length);
  }

  function insertLink() {
    const editor = els.markdownEditor;
    const value = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const selected = value.slice(start, end);
    const rawLabel = selected ? selected.replace(/\s*\n\s*/g, ' ') : 'link text';
    const label = rawLabel.replace(/\]/g, '\\]');
    const prefix = `[${label}](`;
    const insertion = `${prefix}url)`;
    const next = value.slice(0, start) + insertion + value.slice(end);
    const urlStart = start + prefix.length;
    applyEditorChange(next, urlStart, urlStart + 3);
  }

  function stripListMarker(line) {
    return line.replace(/^(\s*)(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, '$1');
  }

  function buildLineTransform(kind, lines) {
    const nonEmpty = lines.filter((line) => line.trim() !== '');
    const every = (test) => nonEmpty.length > 0 && nonEmpty.every(test);
    const apply = (transform) => (line) => {
      if (line.trim() === '' && lines.length > 1) return line;
      return transform(line);
    };

    if (kind === 'h1' || kind === 'h2') {
      const mark = kind === 'h1' ? '#' : '##';
      const test = kind === 'h1' ? /^#\s/ : /^##\s/;
      const all = every((line) => test.test(line.trimStart()));
      return apply((line) => {
        if (all) return line.replace(new RegExp(`^(\\s*)${mark}\\s+`), '$1');
        const match = line.match(/^(\s*)(.*)$/);
        return `${match[1]}${mark} ${match[2].replace(/^#{1,6}\s+/, '')}`;
      });
    }

    if (kind === 'quote') {
      const all = every((line) => /^>\s?/.test(line.trimStart()));
      return apply((line) => {
        return all ? line.replace(/^(\s*)>\s?/, '$1') : line.replace(/^(\s*)/, '$1> ');
      });
    }

    if (kind === 'ul') {
      const all = every((line) => /^[-*+]\s+(?!\[[ xX]\])/.test(line.trimStart()));
      return apply((line) => {
        if (all) return stripListMarker(line);
        const match = line.match(/^(\s*)(.*)$/);
        return `${match[1]}- ${stripListMarker(match[2])}`;
      });
    }

    if (kind === 'task') {
      const all = every((line) => /^[-*+]\s+\[[ xX]\]\s+/.test(line.trimStart()));
      return apply((line) => {
        if (all) return stripListMarker(line);
        const match = line.match(/^(\s*)(.*)$/);
        return `${match[1]}- [ ] ${stripListMarker(match[2])}`;
      });
    }

    if (kind === 'ol') {
      const all = every((line) => /^\d+\.\s+/.test(line.trimStart()));
      let counter = 0;
      return apply((line) => {
        if (all) return stripListMarker(line);
        counter += 1;
        const match = line.match(/^(\s*)(.*)$/);
        return `${match[1]}${counter}. ${stripListMarker(match[2])}`;
      });
    }

    return (line) => line;
  }

  function transformSelectedLines(kind) {
    const editor = els.markdownEditor;
    const value = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const blockStart = value.lastIndexOf('\n', start - 1) + 1;
    const effectiveEnd = end > start && value[end - 1] === '\n' ? end - 1 : end;
    let blockEnd = value.indexOf('\n', effectiveEnd);
    if (blockEnd === -1) blockEnd = value.length;

    const block = value.slice(blockStart, blockEnd);
    const lines = block.split('\n');
    const offsets = [];
    let cursor = 0;
    lines.forEach((line) => {
      offsets.push(cursor);
      cursor += line.length + 1;
    });

    const startOffset = start - blockStart;
    const endOffset = effectiveEnd - blockStart;
    const findLineIndex = (offset) => {
      for (let index = 0; index < lines.length; index += 1) {
        if (offset >= offsets[index] && offset <= offsets[index] + lines[index].length) return index;
      }
      return lines.length - 1;
    };
    const startLine = findLineIndex(startOffset);
    const endLine = findLineIndex(endOffset);
    const transform = buildLineTransform(kind, lines);

    const clamp = (number, min, max) => Math.min(Math.max(number, min), max);
    const newLines = [];
    let newStart = 0;
    let newEnd = 0;
    let running = 0;
    lines.forEach((line, index) => {
      const newLine = transform(line, index);
      newLines.push(newLine);
      const delta = newLine.length - line.length;
      if (index === startLine) {
        newStart = running + clamp(startOffset - offsets[index] + delta, 0, newLine.length);
      }
      if (index === endLine) {
        newEnd = running + clamp(endOffset - offsets[index] + delta, 0, newLine.length);
      }
      running += newLine.length + 1;
    });
    if (newEnd < newStart) newEnd = newStart;

    const next = value.slice(0, blockStart) + newLines.join('\n') + value.slice(blockEnd);
    applyEditorChange(next, blockStart + newStart, blockStart + newEnd);
  }

  function handleToolbarClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'h1' || action === 'h2' || action === 'quote' || action === 'ul' || action === 'ol' || action === 'task') {
      transformSelectedLines(action);
      return;
    }
    if (action === 'bold') {
      toggleInline('**', '**', 'bold text');
    } else if (action === 'italic') {
      toggleInline('*', '*', 'italic text');
    } else if (action === 'strike') {
      toggleInline('~~', '~~', 'struck text');
    } else if (action === 'code') {
      toggleInline('`', '`', 'code');
    } else if (action === 'link') {
      insertLink();
    } else if (action === 'image') {
      els.imageInput.click();
    }
  }

  function handleEditorKeydown(event) {
    if (event.isComposing) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (!modifier || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b') {
      event.preventDefault();
      toggleInline('**', '**', 'bold text');
    } else if (key === 'i') {
      event.preventDefault();
      toggleInline('*', '*', 'italic text');
    } else if (key === 'k') {
      event.preventDefault();
      insertLink();
    }
  }

  function handleEditorPaste(event) {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const items = Array.from(clipboard.items || []);
    const imageFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    const text = clipboard.getData('text/plain') || '';
    if (imageFiles.length && !text) {
      event.preventDefault();
      handleImageFiles(imageFiles);
    }
  }

  function handleTitleInput() {
    const page = getActivePage();
    if (!page) return;
    page.title = els.pageTitle.value;
    page.updatedAt = Date.now();
    updateActiveListItem(page, getStats(page.content));
    schedulePersist();
  }

  function handleTitleKeydown(event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    els.markdownEditor.focus();
    els.markdownEditor.setSelectionRange(0, 0);
  }

  function handleTitleBlur() {
    const page = getActivePage();
    if (!page) return;
    if (!page.title.trim()) {
      page.title = 'Untitled page';
      els.pageTitle.value = page.title;
      updateActiveListItem(page, getStats(page.content));
      schedulePersist();
    }
  }

  /* ------------------------------------------------------------------------
     Page actions
     ------------------------------------------------------------------------ */
  function revealEditorOnPhone() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 760px)').matches) return;
    els.editorPanel.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  function selectPage(pageId) {
    if (state.activePageId === pageId) return;
    if (!state.pages.some((page) => page.id === pageId)) return;
    state.activePageId = pageId;
    renderPageList();
    renderActivePage();
    const ok = persistNow();
    if (!ok) notifyPersistFailureOnce();
    scrollActiveIntoView();
    revealEditorOnPhone();
  }

  function createNewPage() {
    let title = 'Untitled page';
    let counter = 2;
    while (state.pages.some((page) => displayTitle(page).toLowerCase() === title.toLowerCase())) {
      title = `Untitled page ${counter}`;
      counter += 1;
    }
    const now = Date.now();
    const page = createPage({ title, content: '', assets: {}, createdAt: now, updatedAt: now });
    state.pages.push(page);
    state.activePageId = page.id;
    renderPageList();
    renderActivePage();
    const ok = persistNow();
    if (!ok) notifyPersistFailureOnce();
    scrollActiveIntoView();
    els.pageTitle.focus();
    els.pageTitle.select();
    showToast('New page added.', 'success', { duration: 2200 });
  }

  function deletePage(pageId) {
    if (state.pages.length <= 1) return;
    const index = state.pages.findIndex((page) => page.id === pageId);
    if (index < 0) return;
    const page = state.pages[index];
    const wasActive = state.activePageId === pageId;
    state.pages.splice(index, 1);
    if (wasActive) {
      const next = state.pages[index] || state.pages[index - 1] || state.pages[0];
      state.activePageId = next.id;
    }
    lastDeleted = { page, index };
    renderPageList();
    if (wasActive) renderActivePage();
    const ok = persistNow();
    if (!ok) notifyPersistFailureOnce();
    scrollActiveIntoView();
    showToast(`Deleted “${displayTitle(page)}”`, 'info', {
      label: 'Undo',
      onClick: undoDelete,
      duration: 5500
    });
  }

  function undoDelete() {
    if (!lastDeleted) return;
    const { page, index } = lastDeleted;
    lastDeleted = null;
    if (state.pages.some((item) => item.id === page.id)) return;
    const at = Math.min(index, state.pages.length);
    state.pages.splice(at, 0, page);
    state.activePageId = page.id;
    renderPageList();
    renderActivePage();
    scrollActiveIntoView();
    const ok = persistNow();
    if (ok) showToast('Page restored.', 'success', { duration: 2200 });
    else notifyPersistFailureOnce();
  }

  function handlePageListClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button || !els.pageList.contains(button)) return;
    const item = button.closest('.page-item');
    if (!item) return;
    const pageId = item.dataset.pageId;
    if (button.dataset.action === 'select') selectPage(pageId);
    else if (button.dataset.action === 'delete') deletePage(pageId);
  }

  /* ------------------------------------------------------------------------
     Clipboard
     ------------------------------------------------------------------------ */
  function legacyCopy(value) {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    const previous = document.activeElement;
    area.select();
    area.setSelectionRange(0, value.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    area.remove();
    if (previous && typeof previous.focus === 'function') {
      try {
        previous.focus({ preventScroll: true });
      } catch (error) {
        /* The previous element cannot take focus. */
      }
    }
    return ok;
  }

  async function copyText(value) {
    const text = String(value == null ? '' : value);
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        /* Fall back to a temporary textarea. */
      }
    }
    return legacyCopy(text);
  }

  function resetCopyButton() {
    els.copyBtn.classList.remove('is-copied');
    els.copyIcon.className = 'fa-regular fa-copy';
    els.copyLabel.textContent = 'Copy text';
    els.copyBtn.title = 'Copy all Markdown';
    els.copyBtn.setAttribute('aria-label', 'Copy all Markdown');
  }

  async function handleCopyPage() {
    const page = getActivePage();
    if (!page) return;
    if (!page.content.trim()) {
      showToast('Nothing to copy yet. Write something first.', 'info');
      return;
    }
    const ok = await copyText(page.content);
    if (!ok) {
      showToast('Could not access the clipboard. Select the text and copy it manually.', 'error');
      return;
    }
    els.copyBtn.classList.add('is-copied');
    els.copyIcon.className = 'fa-solid fa-check';
    els.copyLabel.textContent = 'Copied';
    els.copyBtn.title = 'Copied!';
    els.copyBtn.setAttribute('aria-label', 'Copied');
    if (copyResetTimer) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(resetCopyButton, 1700);
    showToast('Markdown copied to clipboard.', 'success', { duration: 2200 });
  }

  async function handlePreviewClick(event) {
    const copyButton = event.target.closest('.code-copy');
    if (copyButton) {
      const block = copyButton.closest('.code-block');
      const code = block ? block.querySelector('pre code') : null;
      if (!code) return;
      const ok = await copyText(code.textContent || '');
      if (!ok) {
        showToast('Could not access the clipboard.', 'error');
        return;
      }
      const label = copyButton.querySelector('span');
      const icon = copyButton.querySelector('i');
      if (label) label.textContent = 'Copied';
      if (icon) icon.className = 'fa-solid fa-check';
      setTimeout(() => {
        if (!copyButton.isConnected) return;
        if (label) label.textContent = 'Copy';
        if (icon) icon.className = 'fa-regular fa-copy';
      }, 1600);
      showToast('Code copied to clipboard.', 'success', { duration: 2000 });
      return;
    }

    const link = event.target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (!href.startsWith('#')) return;
    event.preventDefault();
    let targetId = href.slice(1);
    try {
      targetId = decodeURIComponent(targetId);
    } catch (error) {
      /* Use the raw fragment. */
    }
    const target = document.getElementById(targetId) || document.getElementById(headingSlug(targetId));
    if (!target) return;
    target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    setActiveOutline(target.id);
  }

  /* ------------------------------------------------------------------------
     Images
     ------------------------------------------------------------------------ */
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the file'));
      reader.readAsDataURL(file);
    });
  }

  function retypeDataUrl(dataUrl, mime) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return dataUrl;
    return `data:${mime};base64,${dataUrl.slice(comma + 1)}`;
  }

  function loadImageElement(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        if (image.naturalWidth || image.width) resolve(image);
        else reject(new Error('Image has no size'));
      };
      image.onerror = () => reject(new Error('Image could not be decoded'));
      image.src = source;
    });
  }

  function normalizeAltText(raw) {
    const text = String(raw || '')
      .replace(/[\[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
    return text || 'Inserted image';
  }

  async function prepareImageFile(file) {
    const name = file.name || 'image';
    const match = name.match(/\.([a-z0-9]+)$/i);
    const extFromName = match ? match[1].toLowerCase() : '';
    const declared = String(file.type || '').toLowerCase();
    const fromName = imageMimeFromName(name);
    const isSvg = declared === 'image/svg+xml' || extFromName === 'svg';
    const isGif = declared === 'image/gif' || extFromName === 'gif';
    const type = declared || fromName || (isSvg ? 'image/svg+xml' : isGif ? 'image/gif' : '');
    if (!type || (declared && !declared.startsWith('image/') && !isSvg && !isGif)) {
      throw new Error('Unsupported image type');
    }
    if (file.size > MAX_IMAGE_BYTES) throw new Error('Image is too large');

    const baseName = slugify(name.replace(/\.[^.]+$/, ''), 'image').slice(0, 48) || 'image';
    const alt = normalizeAltText(name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '));

    if (isSvg || isGif) {
      const mime = isSvg ? 'image/svg+xml' : 'image/gif';
      const dataUrl = retypeDataUrl(await readFileAsDataURL(file), mime);
      return { baseName, ext: isSvg ? 'svg' : 'gif', type: mime, dataUrl, alt };
    }

    const originalUrl = await readFileAsDataURL(file);
    const image = await loadImageElement(originalUrl);
    const naturalWidth = image.naturalWidth || image.width;
    const naturalHeight = image.naturalHeight || image.height;
    const longest = Math.max(naturalWidth, naturalHeight);
    const scale = longest > MAX_IMAGE_DIMENSION ? MAX_IMAGE_DIMENSION / longest : 1;
    const keepOriginal =
      scale === 1 && file.size <= 240 * 1024 && /^image\/(png|jpeg|webp)$/.test(type);

    if (keepOriginal) {
      return {
        baseName,
        ext: extensionForType(type) || extFromName || 'png',
        type,
        dataUrl: retypeDataUrl(originalUrl, type),
        alt
      };
    }

    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the image');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);

    let outputType = 'image/webp';
    let outputUrl = canvas.toDataURL('image/webp', 0.86);
    if (!outputUrl.startsWith('data:image/webp')) {
      outputType = 'image/jpeg';
      outputUrl = canvas.toDataURL('image/jpeg', 0.86);
    }
    return {
      baseName,
      ext: extensionForType(outputType) || 'webp',
      type: outputType,
      dataUrl: outputUrl,
      alt
    };
  }

  function uniqueAssetPath(page, baseName, ext, reserved = []) {
    const taken = new Set([...Object.keys(page.assets), ...reserved].map((item) => item.toLowerCase()));
    let counter = 1;
    let candidate = '';
    do {
      const suffix = counter === 1 ? '' : `-${counter}`;
      candidate = `assets/${baseName}${suffix}.${ext}`;
      counter += 1;
    } while (taken.has(candidate.toLowerCase()));
    return candidate;
  }

  async function handleImageFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const page = getActivePage();
    if (!page) return;

    const accepted = [];
    const rejected = [];
    files.forEach((file) => {
      const name = file.name || 'image';
      const looksLikeImage =
        String(file.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(name);
      if (looksLikeImage) accepted.push(file);
      else rejected.push(name);
    });
    if (!accepted.length) {
      showToast('No supported image files were found.', 'error');
      return;
    }

    const prepared = [];
    const reserved = [];
    for (const file of accepted) {
      try {
        const item = await prepareImageFile(file);
        const assetPath = uniqueAssetPath(page, item.baseName, item.ext, reserved);
        reserved.push(assetPath);
        prepared.push({ ...item, assetPath });
      } catch (error) {
        rejected.push(file.name || 'image');
      }
    }

    if (!prepared.length) {
      showToast(
        'Those images could not be added. Use PNG, JPG, WebP, GIF, or SVG images up to 12 MB.',
        'error',
        { duration: 5000 }
      );
      return;
    }

    const previousContent = page.content;
    const previousAssets = page.assets;
    const nextAssets = { ...page.assets };
    prepared.forEach((item) => {
      nextAssets[item.assetPath] = { type: item.type, dataUrl: item.dataUrl };
    });
    page.assets = nextAssets;

    const editor = els.markdownEditor;
    const value = editor.value;
    const insertStart = editor.selectionStart;
    const insertEnd = editor.selectionEnd;
    const snippet = prepared.map((item) => `![${normalizeAltText(item.alt)}](${item.assetPath})`).join('\n');
    const before = value.slice(0, insertStart);
    const after = value.slice(insertEnd);
    let lead = '';
    if (before.length) lead = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    let trail = '';
    if (after.length) trail = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    const insertion = lead + snippet + trail;
    const next = before + insertion + after;
    const caret = insertStart + lead.length + snippet.length + trail.length;

    applyEditorChange(next, caret, caret, { persist: false });
    const saved = persistNow({ announce: true });
    if (!saved) {
      page.content = previousContent;
      page.assets = previousAssets;
      editor.value = previousContent;
      editor.focus();
      editor.setSelectionRange(insertStart, insertStart);
      const stats = getStats(page.content);
      updateStatsUI(page, stats);
      updateActiveListItem(page, stats);
      cancelPreviewFrame();
      updatePreview();
      updatePosition();
      const restored = persistNow({ announce: false });
      setSaveState(restored ? 'saved' : 'error');
      showToast(
        'Not enough browser storage for that image. Try a smaller image, or export and remove a page first.',
        'error',
        { duration: 5500 }
      );
      return;
    }

    if (rejected.length) {
      showToast(
        `${prepared.length} ${plural(prepared.length, 'image')} added. ${rejected.length} ${plural(rejected.length, 'file')} could not be used.`,
        'info',
        { duration: 4500 }
      );
    } else {
      showToast(`${prepared.length} ${plural(prepared.length, 'image')} added to the page.`, 'success', { duration: 2600 });
    }
  }

  /* ------------------------------------------------------------------------
     Import: Markdown, text, and Folio ZIP bundles
     ------------------------------------------------------------------------ */
  function isRelativeCandidate(ref) {
    if (typeof ref !== 'string') return false;
    const value = ref.trim();
    if (!value || value.startsWith('#') || value.startsWith('//')) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
    return true;
  }

  function collectRelativeRefs(markdown) {
    const refs = new Set();
    const text = String(markdown || '');
    let match;
    const inline = /\]\(\s*(?:<([^<>\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
    while ((match = inline.exec(text))) {
      const ref = (match[1] || match[2] || '').trim();
      if (isRelativeCandidate(ref)) refs.add(ref);
    }
    const htmlImage = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
    while ((match = htmlImage.exec(text))) {
      if (isRelativeCandidate(match[1])) refs.add(match[1]);
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^<>\n]+)>|(\S+))/gm;
    while ((match = definition.exec(text))) {
      const ref = (match[1] || match[2] || '').trim();
      if (isRelativeCandidate(ref)) refs.add(ref);
    }
    return Array.from(refs);
  }

  function collectRemoteImageUrls(markdown) {
    const urls = new Set();
    const text = String(markdown || '');
    let match;
    const markdownImage = /!\[[^\]]*\]\(\s*<?(https?:\/\/[^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
    while ((match = markdownImage.exec(text))) urls.add(match[1]);
    const htmlImage = /<img\b[^>]*?\bsrc\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>/gi;
    while ((match = htmlImage.exec(text))) urls.add(match[1]);
    return Array.from(urls);
  }

  function deriveTitleFromMarkdown(text) {
    const match = String(text || '').match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/m);
    if (!match) return '';
    const title = match[1]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TITLE_LENGTH);
    return title;
  }

  function titleFromFileName(name) {
    const base = String(name || '')
      .split('/')
      .pop()
      .replace(/\.(md|markdown|mdown|mkd|txt)$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!base) return 'Imported page';
    return (base.charAt(0).toUpperCase() + base.slice(1)).slice(0, MAX_TITLE_LENGTH);
  }

  function deriveTitleFromEntry(entryPath, content) {
    const fromMarkdown = deriveTitleFromMarkdown(content);
    if (fromMarkdown) return fromMarkdown;
    const parts = entryPath.split('/').filter(Boolean);
    const base = parts.pop().replace(/\.(md|markdown|mdown|mkd|txt)$/i, '');
    if (/^(page|index|readme|untitled|document)$/i.test(base) && parts.length) {
      const parent = parts[parts.length - 1].replace(/^\d+[-_ ]*/, '');
      const fromParent = titleFromFileName(parent);
      if (fromParent && fromParent !== 'Imported page') return fromParent;
    }
    return titleFromFileName(base);
  }

  function zipEntryDeclaredSize(entry) {
    const data = entry && entry._data;
    const size = data && data.uncompressedSize;
    return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : null;
  }

  function normalizeZipPath(name) {
    if (typeof name !== 'string') return null;
    let clean = name.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!clean || clean.startsWith('/')) return null;
    const parts = [];
    clean.split('/').forEach((segment) => {
      if (!segment || segment === '.') return;
      if (segment === '..') parts.pop();
      else parts.push(segment);
    });
    return parts.join('/') || null;
  }

  async function readZipPages(file) {
    if (!window.JSZip) throw new Error('The ZIP tool did not load.');
    const zip = await window.JSZip.loadAsync(file);
    const items = [];
    let unpackedTotal = 0;
    Object.values(zip.files).forEach((entry) => {
      if (entry.dir) return;
      const path = normalizeZipPath(entry.name);
      if (!path) return;
      const base = path.split('/').pop();
      if (path.includes('__MACOSX/') || base.startsWith('._') || base === '.DS_Store') return;
      const declared = zipEntryDeclaredSize(entry);
      if (declared !== null) {
        if (declared > MAX_ZIP_ENTRY_BYTES) throw new Error('A file in this ZIP is too large.');
        unpackedTotal += declared;
        if (unpackedTotal > MAX_ZIP_UNPACKED_BYTES) throw new Error('This ZIP is too large when unpacked.');
      }
      items.push({ entry, path });
    });
    if (!items.length) throw new Error('This ZIP is empty.');
    const byName = new Map(items.map((item) => [item.path, item.entry]));
    let unpackedRead = 0;
    const accountUnpacked = (bytes) => {
      unpackedRead += Math.max(0, Number(bytes) || 0);
      if (unpackedRead > MAX_ZIP_UNPACKED_BYTES) throw new Error('This ZIP is too large when unpacked.');
    };

    const buildPageFromEntry = async (entry, entryPath, presetTitle = '') => {
      const declared = zipEntryDeclaredSize(entry);
      if (declared !== null && declared > MAX_ZIP_ENTRY_BYTES) throw new Error('A page in this ZIP is too large.');
      const content = stripBom(await entry.async('string'));
      if (content.length > MAX_ZIP_ENTRY_BYTES) throw new Error('A page in this ZIP is too large.');
      accountUnpacked(new Blob([content]).size);
      const dir = entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/') + 1) : '';
      const assets = {};
      for (const ref of collectRelativeRefs(content)) {
        const key = normalizeAssetKey(ref);
        if (!key || assets[key]) continue;
        const rawRef = ref.replace(/^\.\//, '');
        const candidates = [];
        [dir + key, key, dir + rawRef, rawRef].forEach((candidate) => {
          const normalized = normalizeZipPath(candidate);
          if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
        });
        let target = null;
        for (const candidate of candidates) {
          if (byName.has(candidate)) {
            target = byName.get(candidate);
            break;
          }
        }
        if (!target) continue;
        const mime = imageMimeFromName(target.name || '');
        if (!mime) continue;
        const targetSize = zipEntryDeclaredSize(target);
        if (targetSize !== null && targetSize > MAX_ZIP_ENTRY_BYTES) throw new Error('An image in this ZIP is too large.');
        const base64 = await target.async('base64');
        if (base64.length > Math.ceil((MAX_ZIP_ENTRY_BYTES * 4) / 3) + 16) throw new Error('An image in this ZIP is too large.');
        accountUnpacked(Math.floor((base64.length * 3) / 4));
        assets[key] = { type: mime, dataUrl: `data:${mime};base64,${base64}` };
      }
      const title =
        presetTitle && presetTitle.trim()
          ? presetTitle.trim().slice(0, MAX_TITLE_LENGTH)
          : deriveTitleFromEntry(entryPath, content);
      return createPage({ title, content, assets });
    };

    const manifestCandidates = items
      .filter((item) => /(^|\/)(manifest|folio)\.json$/i.test(item.path))
      .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
    let manifest = null;
    let manifestDir = '';
    for (const candidate of manifestCandidates) {
      try {
        const manifestSize = zipEntryDeclaredSize(candidate.entry);
        if (manifestSize !== null && manifestSize > MAX_MANIFEST_BYTES) continue;
        const manifestText = await candidate.entry.async('string');
        if (manifestText.length > MAX_MANIFEST_BYTES) continue;
        accountUnpacked(new Blob([manifestText]).size);
        const parsed = JSON.parse(manifestText);
        if (parsed && parsed.app === 'Folio' && Array.isArray(parsed.pages)) {
          manifest = parsed;
          manifestDir = candidate.path.includes('/')
            ? candidate.path.slice(0, candidate.path.lastIndexOf('/') + 1)
            : '';
          break;
        }
      } catch (error) {
        /* Try the next candidate or fall back to plain Markdown files. */
      }
    }

    if (manifest) {
      const pages = [];
      for (const item of manifest.pages.slice(0, MAX_ZIP_PAGES)) {
        if (!item || typeof item !== 'object' || typeof item.markdown !== 'string') continue;
        const relative = item.markdown.replace(/\\/g, '/').replace(/^\.?\//, '');
        const direct = normalizeZipPath(manifestDir + relative);
        let entry = direct ? byName.get(direct) : null;
        if (!entry) {
          const fallback = normalizeZipPath(relative);
          if (fallback) entry = byName.get(fallback);
        }
        if (!entry) continue;
        const entryPath = normalizeZipPath(entry.name);
        if (!entryPath || !/\.(md|markdown|mdown|mkd|txt)$/i.test(entryPath)) continue;
        pages.push(await buildPageFromEntry(entry, entryPath, typeof item.title === 'string' ? item.title : ''));
      }
      if (pages.length) return pages;
    }

    const markdownItems = items
      .filter((item) => /\.(md|markdown)$/i.test(item.path))
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, MAX_ZIP_PAGES);
    if (!markdownItems.length) throw new Error('This ZIP has no Markdown pages.');
    const pages = [];
    for (const item of markdownItems) {
      pages.push(await buildPageFromEntry(item.entry, item.path));
    }
    return pages;
  }

  async function readImportFile(file) {
    const name = file.name || 'imported';
    const type = String(file.type || '');
    if (/\.zip$/i.test(name) || /zip/i.test(type)) {
      if (file.size > MAX_ZIP_BYTES) throw new Error('This ZIP is too large.');
      return readZipPages(file);
    }
    if (/\.(md|markdown|mdown|mkd|txt)$/i.test(name) || type.startsWith('text/')) {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('This file is too large.');
      const content = stripBom(await file.text());
      const title = deriveTitleFromMarkdown(content) || titleFromFileName(name);
      return [createPage({ title, content, assets: {} })];
    }
    throw new Error('Unsupported file type.');
  }

  async function importFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const imported = [];
    const failed = [];
    for (const file of files) {
      try {
        const pages = await readImportFile(file);
        imported.push(...pages);
      } catch (error) {
        failed.push(file.name || 'file');
      }
    }

    if (!imported.length) {
      const message =
        failed.length === 1
          ? `Could not import ${failed[0]}. Use a Markdown file or a Folio ZIP.`
          : 'Could not import those files. Use Markdown files or a Folio ZIP.';
      showToast(message, 'error', { duration: 5000 });
      return;
    }

    const previousPages = state.pages.slice();
    const previousActive = state.activePageId;
    state.pages = state.pages.concat(imported);
    state.activePageId = imported[imported.length - 1].id;
    renderPageList();
    renderActivePage();
    scrollActiveIntoView();
    const ok = persistNow({ announce: true });
    if (!ok) {
      state.pages = previousPages;
      state.activePageId = previousActive;
      renderPageList();
      renderActivePage();
      scrollActiveIntoView();
      const restored = persistNow({ announce: false });
      setSaveState(restored ? 'saved' : 'error');
      showToast(
        'The import is too large for browser storage. Export and remove pages or images to make room.',
        'error',
        { duration: 6000 }
      );
      return;
    }

    revealEditorOnPhone();
    const nameList = failed.length ? `; ${failed.length} ${plural(failed.length, 'file')} could not be read` : '';
    showToast(
      `${imported.length} ${plural(imported.length, 'page')} imported${nameList}.`,
      failed.length ? 'info' : 'success',
      { duration: 3800 }
    );
  }

  async function routeDroppedFiles(files) {
    const images = [];
    const documents = [];
    files.forEach((file) => {
      const name = file.name || '';
      const type = String(file.type || '');
      if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(name)) images.push(file);
      else if (type.startsWith('text/') || /\.(md|markdown|mdown|mkd|txt|zip)$/i.test(name) || /zip/i.test(type)) documents.push(file);
    });
    if (images.length) await handleImageFiles(images);
    if (documents.length) await importFiles(documents);
    if (!images.length && !documents.length) {
      showToast('Drop Markdown, ZIP, or image files onto the editor.', 'info', { duration: 3600 });
    }
  }

  /* ------------------------------------------------------------------------
     Export helpers
     ------------------------------------------------------------------------ */
  const STANDALONE_CSS = `
:root{color-scheme:light}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#f1ece2;color:#3b4742;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.7;-webkit-font-smoothing:antialiased}
.page{width:min(100% - 32px,860px);margin:40px auto;padding:54px 64px 40px;background:#fffdf8;border:1px solid rgba(28,38,34,.1);border-radius:24px;box-shadow:0 24px 60px -32px rgba(28,38,34,.35)}
.doc-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:34px;padding-bottom:22px;border-bottom:1px solid rgba(28,38,34,.12);color:#5f6b65;font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.doc-brand{display:inline-flex;align-items:center;gap:8px;color:#1c2622;font-family:Georgia,"Times New Roman",serif;font-size:21px;font-weight:700;letter-spacing:-.025em;text-transform:none}
.doc-brand::before{content:"";width:9px;height:9px;border-radius:3px;background:#e85738}
.prose{color:#3b4742;overflow-wrap:break-word}
.prose>:first-child{margin-top:0}.prose>:last-child{margin-bottom:0}
.prose h1,.prose h2,.prose h3,.prose h4,.prose h5,.prose h6{color:#1c2622}
.prose h1{margin:0 0 16px;font-family:Georgia,"Times New Roman",serif;font-size:38px;font-weight:700;line-height:1.1;letter-spacing:-.025em}
.prose h2{margin:32px 0 12px;font-family:Georgia,"Times New Roman",serif;font-size:26px;line-height:1.2;letter-spacing:-.015em}
.prose h3{margin:26px 0 8px;font-family:Georgia,"Times New Roman",serif;font-size:21px;line-height:1.25}
.prose h4{margin:22px 0 8px;color:#5f6b65;font-size:12px;letter-spacing:.12em;text-transform:uppercase}
.prose h5,.prose h6{margin:18px 0 6px;font-size:15px}
.prose p{margin:0 0 15px;font-size:16px;line-height:1.75}
.prose strong{color:#1c2622;font-weight:700}
.prose a{color:#b83c22;text-decoration:underline;text-underline-offset:3px}
.prose ul,.prose ol{margin:0 0 16px;padding-left:1.4em;font-size:16px;line-height:1.75}
.prose li{margin:5px 0}.prose li::marker{color:#b83c22}.prose li>p{margin:6px 0}
.prose blockquote{margin:20px 0;padding:15px 18px;border-left:3px solid #e85738;border-radius:0 14px 14px 0;background:#fbe7df;color:#1c2622}
.prose blockquote p{margin:0 0 8px;color:#1c2622;font-family:Georgia,"Times New Roman",serif;font-size:18px;line-height:1.5}.prose blockquote p:last-child{margin-bottom:0}
.prose hr{height:1px;margin:26px 0;border:0;background:rgba(28,38,34,.22)}
.prose img{display:block;max-width:100%;height:auto;border-radius:14px}
.prose figure{margin:20px 0 22px}.prose figure img{border-radius:16px;box-shadow:0 22px 38px -24px rgba(20,30,26,.45)}
.prose figcaption{margin-top:9px;color:#5f6b65;font-size:12px;line-height:1.45;text-align:center}
.prose .table-wrap{margin:18px 0 20px;overflow-x:auto;border:1px solid rgba(28,38,34,.11);border-radius:14px}
.prose table{width:100%;border-collapse:collapse;font-size:14px;line-height:1.5}
.prose thead th{padding:9px 13px;border-bottom:1px solid rgba(28,38,34,.11);background:#f4f0e7;color:#5f6b65;font-size:10px;letter-spacing:.1em;text-align:left;text-transform:uppercase;white-space:nowrap}
.prose tbody td{padding:10px 13px;border-bottom:1px solid rgba(28,38,34,.11);vertical-align:top}
.prose tbody tr:last-child td{border-bottom:0}
.prose :not(pre)>code{padding:.16em .4em;border:1px solid rgba(28,38,34,.1);border-radius:6px;background:#f4eee5;color:#a8371d;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.85em}
.prose mark{padding:.05em .2em;border-radius:4px;background:#fbf0d8;color:#1c2622}
.prose ul.task-list{padding-left:0;list-style:none}
.prose li.task-item{position:relative;margin:8px 0;padding-left:28px;list-style:none}
.prose li.task-item>p{margin:0}
.prose li.task-item input[type=checkbox]{position:absolute;top:4px;left:0;width:17px;height:17px;margin:0;border:1.5px solid rgba(28,38,34,.25);border-radius:5px;background:#fff;-webkit-appearance:none;appearance:none}
.prose li.task-item input[type=checkbox]:checked{border-color:#2e6b57;background:#2e6b57}
.prose li.task-item input[type=checkbox]:checked::after{content:"";position:absolute;top:1px;left:4px;width:4px;height:8px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(42deg)}
.prose li.task-item:has(input:checked){color:#5f6b65}
.prose .code-block{margin:20px 0 22px;overflow:hidden;border-radius:14px;background:#1d2a25}
.prose .code-head{padding:8px 15px;border-bottom:1px solid rgba(255,255,255,.08);background:#17221e;color:rgba(241,237,226,.58);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10px;letter-spacing:.1em;text-transform:uppercase}
.prose .code-block pre{margin:0;padding:15px 16px 17px;overflow-x:auto}
.prose .code-block code{display:block;color:#f1ede2;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;line-height:1.7;white-space:pre}
.doc-foot{display:flex;justify-content:space-between;gap:12px;margin-top:38px;padding-top:16px;border-top:1px solid rgba(28,38,34,.12);color:#5f6b65;font-size:11px;letter-spacing:.04em}
@media print{body{background:#fff}.page{width:auto;max-width:none;margin:0;padding:0;border:0;border-radius:0;box-shadow:none}.doc-head{margin-bottom:26px}}
@media (max-width:640px){.page{width:min(100% - 20px,860px);margin:10px auto;padding:28px 20px 24px;border-radius:16px}.doc-head{font-size:9px}.prose h1{font-size:30px}.prose h2{font-size:23px}.prose p,.prose ul,.prose ol{font-size:15px}.doc-foot{flex-direction:column;gap:4px}}
`;

  function dataUrlToBlob(dataUrl) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('Invalid data URL');
    const meta = dataUrl.slice(5, comma);
    const body = dataUrl.slice(comma + 1);
    const mime = (meta.split(';')[0] || 'application/octet-stream').trim() || 'application/octet-stream';
    if (/;base64/i.test(meta)) {
      const binary = atob(body.replace(/\s/g, ''));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      return new Blob([bytes], { type: mime });
    }
    let decoded = body;
    try {
      decoded = decodeURIComponent(body);
    } catch (error) {
      /* Use the body as it is. */
    }
    return new Blob([decoded], { type: mime });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the image'));
      reader.readAsDataURL(blob);
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function buildStandaloneHtml(title, bodyHtml) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Folio">
<title>${escapeHtml(title)}</title>
<style>${STANDALONE_CSS}</style>
</head>
<body>
<main class="page">
<header class="doc-head"><span class="doc-brand">Folio.</span><span>Markdown notebook · ${escapeHtml(formatLongDate())}</span></header>
<article class="prose">${bodyHtml}</article>
<footer class="doc-foot"><span>Made with Folio · Local-first Markdown notebook</span><span>${escapeHtml(title)}</span></footer>
</main>
</body>
</html>
`;
  }

  function extensionFromUrl(url) {
    try {
      const clean = String(url).split('#')[0].split('?')[0];
      const match = clean.match(/\.([a-z0-9]+)$/i);
      if (!match) return '';
      const ext = match[1].toLowerCase();
      return IMAGE_MIME_BY_EXT[ext] ? (ext === 'jpeg' ? 'jpg' : ext) : '';
    } catch (error) {
      return '';
    }
  }

  function fileBaseNameFromUrl(url) {
    try {
      const clean = String(url).split('#')[0].split('?')[0];
      const last = clean.split('/').pop() || 'image';
      let decoded = last;
      try {
        decoded = decodeURIComponent(last);
      } catch (error) {
        /* Keep the raw name. */
      }
      return decoded.replace(/\.[^.]+$/, '') || 'image';
    } catch (error) {
      return 'image';
    }
  }

  async function packagePage(page) {
    const title = displayTitle(page);
    const slug = slugify(title, 'page');
    let markdown = typeof page.content === 'string' ? page.content : '';
    const assets = {};
    const missing = [];

    const localRefs = Array.from(new Set(collectRelativeRefs(markdown))).sort((a, b) => b.length - a.length);
    for (const ref of localRefs) {
      const key = normalizeAssetKey(ref);
      if (!key) continue;
      const asset = findAsset(page.assets, ref);
      if (!asset) continue;
      if (!assets[key]) assets[key] = { type: asset.type, dataUrl: asset.dataUrl };
      const destination = encodeAssetRef(key);
      if (ref !== destination) markdown = markdown.split(ref).join(destination);
    }

    const remoteUrls = Array.from(new Set(collectRemoteImageUrls(markdown)));
    for (const url of remoteUrls) {
      try {
        const response = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        let type = String(blob.type || '').toLowerCase();
        if (type === 'image/jpg') type = 'image/jpeg';
        if (!type.startsWith('image/')) throw new Error('Not an image');
        const ext = extensionForType(type) || extensionFromUrl(url) || 'img';
        const base = slugify(fileBaseNameFromUrl(url), 'image').slice(0, 32) || 'image';
        let path = `assets/${base}.${ext}`;
        let counter = 2;
        while (assets[path]) {
          path = `assets/${base}-${counter}.${ext}`;
          counter += 1;
        }
        assets[path] = { type, dataUrl: await blobToDataUrl(blob) };
        markdown = markdown.split(url).join(path);
      } catch (error) {
        missing.push(url);
      }
    }

    const rendered = renderMarkdownDocument(markdown, assets, { interactive: false });
    if (!rendered) throw new Error('Preview tools did not load. Check your connection, then reload.');
    return { title, slug, md: markdown, html: rendered.html, assets, missing };
  }

  /* ------------------------------------------------------------------------
     Export formats
     ------------------------------------------------------------------------ */
  function exportMarkdownPage(page) {
    const slug = slugify(displayTitle(page), 'page');
    downloadBlob(new Blob([page.content || ''], { type: 'text/markdown;charset=utf-8' }), `${slug}.md`);
    const hasLocalImages = collectRelativeRefs(page.content || '').some((ref) => Boolean(findAsset(page.assets, ref)));
    return { hasLocalImages };
  }

  async function exportHtmlPage(page) {
    const pkg = await packagePage(page);
    downloadBlob(new Blob([buildStandaloneHtml(pkg.title, pkg.html)], { type: 'text/html;charset=utf-8' }), `${pkg.slug}.html`);
    return pkg;
  }

  async function exportPageZip(page) {
    if (!window.JSZip) throw new Error('The ZIP tool did not load. Check your connection, then reload.');
    const pkg = await packagePage(page);
    const zip = new window.JSZip();
    const manifest = {
      app: 'Folio',
      version: 1,
      type: 'page',
      exportedAt: new Date().toISOString(),
      pages: [{ title: pkg.title, markdown: `${pkg.slug}.md` }]
    };
    zip.file(`${pkg.slug}.md`, pkg.md);
    zip.file(`${pkg.slug}.html`, buildStandaloneHtml(pkg.title, pkg.html));
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    Object.entries(pkg.assets).forEach(([path, asset]) => {
      zip.file(path, dataUrlToBlob(asset.dataUrl));
    });
    const blob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
    downloadBlob(blob, `${pkg.slug}.zip`);
    return pkg;
  }

  function adjustPdfPagination(worker) {
    const container = worker && worker.prop && worker.prop.container;
    if (!container) return;

    // html2pdf pushes blocks that cross a page edge with an empty spacer.
    // A pushed block can land exactly on the cut line, leaving a thin sliver
    // of it on the previous page. Add 2px so it starts cleanly on the next page.
    container.querySelectorAll('div:not([class])').forEach((spacer) => {
      if (spacer.children.length || spacer.textContent.trim() || !spacer.style.height) return;
      const height = parseFloat(spacer.style.height);
      if (Number.isFinite(height) && height > 0) spacer.style.height = `${height + 2}px`;
    });

    const article = container.querySelector('.pdf-document .prose');
    const pageInfo = worker.prop.pageSize && worker.prop.pageSize.inner && worker.prop.pageSize.inner.px;
    const pageHeight = pageInfo && pageInfo.height;
    if (!article || !Number.isFinite(pageHeight) || pageHeight < 100) return;

    const flowSelector = 'h1,h2,h3,h4,h5,h6,figure,.code-block,.table-wrap,blockquote';
    const addSpacer = (element, height) => {
      const spacer = document.createElement('div');
      spacer.className = 'pdf-flow-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.cssText = `display:block;height:${Math.max(2, Math.ceil(height))}px;margin:0;padding:0;`;
      element.parentNode.insertBefore(spacer, element);
    };

    // Keep headings with the start of their next block, and move any block
    // that would straddle a page edge after a spacer has shifted the flow.
    const maxPasses = 240;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let changed = false;
      for (const element of Array.from(article.children)) {
        if (!element.matches(flowSelector)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.height < 1) continue;
        const pageIndex = Math.floor(rect.top / pageHeight);
        const offset = rect.top - pageIndex * pageHeight;
        if (offset <= 4) continue;
        const boundary = (pageIndex + 1) * pageHeight;
        const isHeading = /^H[1-6]$/.test(element.tagName);
        let move = rect.bottom > boundary + 0.01 && rect.height <= pageHeight - 8;
        if (isHeading && !move) {
          const next = element.nextElementSibling;
          if (next) {
            const nextRect = next.getBoundingClientRect();
            const remaining = boundary - nextRect.top;
            move = nextRect.top >= boundary - 0.01 || remaining < 64;
          }
        }
        if (!move) continue;
        const push = boundary + 2 - rect.top;
        if (push > 0.5) {
          addSpacer(element, push);
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
  }

  async function exportPdfPage(page) {
    if (!window.html2pdf) throw new Error('The PDF tool did not load. Check your connection, then reload.');
    const pkg = await packagePage(page);
    if (document.fonts && document.fonts.ready) {
      try {
        await document.fonts.ready;
      } catch (error) {
        /* System fonts are enough for the PDF. */
      }
    }

    let stage = document.getElementById('pdfStage');
    if (!stage) {
      stage = document.createElement('div');
      stage.id = 'pdfStage';
      stage.className = 'pdf-stage';
      stage.setAttribute('aria-hidden', 'true');
      document.body.appendChild(stage);
    }

    const doc = document.createElement('div');
    doc.className = 'pdf-document';
    doc.innerHTML = `
      <div class="pdf-brand">
        <span class="pdf-brand-mark">Folio<span>.</span></span>
        <span class="pdf-brand-title">${escapeHtml(pkg.title)}</span>
      </div>
      <article class="prose">${pkg.html}</article>
      <div class="pdf-foot"><span>Made with Folio · Local-first Markdown notebook</span><span>${escapeHtml(formatLongDate())}</span></div>
    `;

    // html2canvas cannot parse the computed styles of styled checkbox inputs.
    // Swap them for simple boxes before the PDF is rendered.
    doc.querySelectorAll('li.task-item input[type="checkbox"]').forEach((input) => {
      const checked = input.hasAttribute('checked') || input.checked;
      const item = input.closest('li');
      if (item && checked) item.classList.add('is-done');
      const marker = document.createElement('span');
      marker.className = `task-check${checked ? ' is-checked' : ''}`;
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = checked ? '✓' : '';
      input.replaceWith(marker);
    });
    stage.replaceChildren(doc);

    try {
      const images = Array.from(doc.querySelectorAll('img'));
      await Promise.all(images.map(async (image) => {
        const source = image.getAttribute('src') || '';
        if (/^data:image\/svg\+xml/i.test(source)) {
          try {
            const vector = await loadImageElement(source);
            const width = vector.naturalWidth || 800;
            const height = vector.naturalHeight || 330;
            const canvas = document.createElement('canvas');
            canvas.width = 1600;
            canvas.height = Math.max(1, Math.round((1600 * height) / width));
            const context = canvas.getContext('2d');
            if (context) {
              context.drawImage(vector, 0, 0, canvas.width, canvas.height);
              image.src = canvas.toDataURL('image/png');
              await loadImageElement(image.src);
              return;
            }
          } catch (error) {
            /* Fall back to loading the SVG directly. */
          }
        }
        if (image.complete && image.naturalWidth) return;
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          image.addEventListener('load', finish, { once: true });
          image.addEventListener('error', finish, { once: true });
          setTimeout(finish, 4000);
        });
      }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      const options = {
        margin: [14, 14, 17, 14],
        filename: `${pkg.slug}.pdf`,
        image: { type: 'jpeg', quality: 0.96 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          backgroundColor: '#fffdf8',
          logging: false,
          scrollX: 0,
          scrollY: 0
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait', compress: true },
        pagebreak: {
          mode: ['css', 'legacy'],
          avoid: ['h1', 'h2', 'h3', 'h4', 'figure', 'img', 'blockquote', '.code-block', 'tr', '.table-wrap']
        }
      };
      const worker = window.html2pdf().set(options).from(doc);
      try {
        await worker.toContainer();
        adjustPdfPagination(worker);
        await worker.toCanvas();
        const pdfBlob = await worker.outputPdf('blob');
        downloadBlob(pdfBlob, `${pkg.slug}.pdf`);
      } finally {
        const overlay = worker.prop && worker.prop.overlay;
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }
    } finally {
      stage.replaceChildren();
    }
    return pkg;
  }

  async function exportNotebookZip() {
    if (!window.JSZip) throw new Error('The ZIP tool did not load. Check your connection, then reload.');
    const zip = new window.JSZip();
    const root = zip.folder('folio-notebook');
    const manifest = {
      app: 'Folio',
      version: 1,
      type: 'notebook',
      exportedAt: new Date().toISOString(),
      pages: []
    };
    let assetCount = 0;
    let missingCount = 0;

    for (let index = 0; index < state.pages.length; index += 1) {
      const page = state.pages[index];
      const pkg = await packagePage(page);
      const folderPath = `pages/${pad2(index + 1)}-${slugify(pkg.title, 'page')}`;
      const folder = root.folder(folderPath);
      folder.file(`${pkg.slug}.md`, pkg.md);
      Object.entries(pkg.assets).forEach(([path, asset]) => {
        folder.file(path, dataUrlToBlob(asset.dataUrl));
        assetCount += 1;
      });
      manifest.pages.push({ title: pkg.title, markdown: `${folderPath}/${pkg.slug}.md` });
      missingCount += pkg.missing.length;
    }

    root.file('manifest.json', JSON.stringify(manifest, null, 2));
    root.file(
      'README.txt',
      'Folio notebook export\n\nImport this ZIP into Folio to restore every page and image.\nEach page folder also holds a plain Markdown file and its assets.\n'
    );
    const blob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
    downloadBlob(blob, `folio-notebook-${dateStamp()}.zip`);
    return { pages: manifest.pages.length, assets: assetCount, missing: missingCount };
  }

  function setExportBusy(busy) {
    els.exportBtn.disabled = Boolean(busy);
    els.exportBtn.setAttribute('aria-busy', String(Boolean(busy)));
    els.exportIcon.className = `fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-arrow-down'}`;
    els.exportBtn.title = busy ? 'Exporting…' : 'Export this page';
  }

  function showExportResult(message, pkg) {
    const missing = pkg && Array.isArray(pkg.missing) ? pkg.missing.length : 0;
    if (missing > 0) {
      showToast(
        `${message} ${missing} remote ${plural(missing, 'image')} could not be packed and stayed linked.`,
        'info',
        { duration: 6000 }
      );
    } else {
      showToast(message, 'success', { duration: 3400 });
    }
  }

  async function handleExport(kind) {
    if (exporting) return;
    closeExportMenu(true);
    exporting = true;
    setExportBusy(true);
    const page = getActivePage();
    try {
      if (!page) throw new Error('No page is open.');
      if (kind === 'md') {
        const result = exportMarkdownPage(page);
        if (result.hasLocalImages) {
          showToast('Markdown exported. Use ZIP bundle to include images.', 'info', { duration: 4600 });
        } else {
          showToast('Markdown file exported.', 'success', { duration: 3400 });
        }
      } else if (kind === 'html') {
        const pkg = await exportHtmlPage(page);
        showExportResult('HTML page exported.', pkg);
      } else if (kind === 'zip') {
        const pkg = await exportPageZip(page);
        const count = Object.keys(pkg.assets).length;
        const message = count
          ? `ZIP bundle exported with ${count} ${plural(count, 'image')}.`
          : 'ZIP bundle exported.';
        showExportResult(message, pkg);
      } else if (kind === 'pdf') {
        showToast('Preparing your PDF…', 'info', { duration: 6000 });
        const pkg = await exportPdfPage(page);
        showExportResult('PDF exported.', pkg);
      } else if (kind === 'notebook') {
        const summary = await exportNotebookZip();
        const message = `Notebook exported: ${summary.pages} ${plural(summary.pages, 'page')}, ${summary.assets} ${plural(summary.assets, 'image')}.`;
        showExportResult(message, { missing: new Array(summary.missing).fill('') });
      } else {
        throw new Error('Unknown export format.');
      }
    } catch (error) {
      console.error('Export failed:', error);
      const message = error && error.message ? error.message : 'Export failed. Please try again.';
      showToast(message, 'error', { duration: 5500 });
    } finally {
      exporting = false;
      setExportBusy(false);
      if (document.activeElement === document.body) {
        try {
          els.exportBtn.focus({ preventScroll: true });
        } catch (error) {
          /* Focus cannot be restored. */
        }
      }
    }
  }

  /* ------------------------------------------------------------------------
     Export menu
     ------------------------------------------------------------------------ */
  function setExportMenu(open, { focusFirst = false, restoreFocus = false } = {}) {
    exportMenuOpen = Boolean(open);
    els.exportMenu.hidden = !exportMenuOpen;
    els.exportBtn.setAttribute('aria-expanded', String(exportMenuOpen));
    if (exportMenuOpen && focusFirst) {
      const first = els.exportMenu.querySelector('[role="menuitem"]');
      if (first) first.focus();
    }
    if (!exportMenuOpen && restoreFocus) els.exportBtn.focus();
  }

  function closeExportMenu(restoreFocus = false) {
    if (exportMenuOpen) setExportMenu(false, { restoreFocus });
  }

  function handleExportButtonKeydown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setExportMenu(true, { focusFirst: true });
    } else if (event.key === 'Escape' && exportMenuOpen) {
      event.preventDefault();
      setExportMenu(false);
    }
  }

  function handleExportMenuKeydown(event) {
    const items = Array.from(els.exportMenu.querySelectorAll('[role="menuitem"]'));
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      closeExportMenu(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1 + items.length) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  }

  /* ------------------------------------------------------------------------
     Toasts
     ------------------------------------------------------------------------ */
  function showToast(message, type = 'success', options = {}) {
    const { label = null, onClick = null, duration = 3600 } = options || {};
    if (toastTimeout) {
      clearTimeout(toastTimeout);
      toastTimeout = null;
    }
    if (toastLeaveTimeout) {
      clearTimeout(toastLeaveTimeout);
      toastLeaveTimeout = null;
    }
    const previous = els.toastRegion.querySelector('.toast');
    if (previous) previous.remove();
    els.toastRegion.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');

    const toast = document.createElement('div');
    toast.className = 'toast';
    const icons = {
      success: 'fa-circle-check',
      error: 'fa-circle-exclamation',
      info: 'fa-circle-info'
    };
    const icon = document.createElement('i');
    icon.className = `fa-solid ${icons[type] || icons.info} toast-icon`;
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = message;
    toast.append(icon, text);

    function dismissToast() {
      if (!toast.isConnected || toast.classList.contains('is-leaving')) return;
      if (toastTimeout) {
        clearTimeout(toastTimeout);
        toastTimeout = null;
      }
      toast.classList.add('is-leaving');
      toastLeaveTimeout = setTimeout(() => {
        toast.remove();
        toastLeaveTimeout = null;
      }, 190);
    }

    if (label && typeof onClick === 'function') {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'toast-action';
      action.textContent = label;
      action.addEventListener('click', () => {
        dismissToast();
        try {
          onClick();
        } catch (error) {
          console.error('Toast action failed:', error);
        }
      });
      toast.append(action);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Dismiss message');
    close.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    close.addEventListener('click', dismissToast);
    toast.append(close);

    els.toastRegion.append(toast);
    if (duration > 0) toastTimeout = setTimeout(dismissToast, duration);
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function handlePreviewScroll() {
    if (outlineScrollFrame) return;
    outlineScrollFrame = requestAnimationFrame(() => {
      outlineScrollFrame = null;
      syncActiveOutline();
    });
  }

  function bindEvents() {
    els.copyBtn.addEventListener('click', handleCopyPage);
    els.importBtn.addEventListener('click', () => els.importInput.click());
    els.importInput.addEventListener('change', async () => {
      const files = Array.from(els.importInput.files || []);
      els.importInput.value = '';
      await importFiles(files);
    });
    els.imageInput.addEventListener('change', async () => {
      const files = Array.from(els.imageInput.files || []);
      els.imageInput.value = '';
      await handleImageFiles(files);
    });

    els.pagesToggle.addEventListener('click', () => setPagesVisible(!pagesVisible));
    els.pagesCollapseBtn.addEventListener('click', () => {
      setPagesVisible(false);
      els.pagesToggle.focus();
    });
    els.previewToggle.addEventListener('click', () => setPreviewVisible(!previewVisible));
    els.previewCollapseBtn.addEventListener('click', () => {
      setPreviewVisible(false);
      els.previewToggle.focus();
    });
    els.themeToggle.addEventListener('click', () => applyTheme(theme === 'dark' ? 'light' : 'dark'));

    els.newPageBtn.addEventListener('click', createNewPage);
    els.pageList.addEventListener('click', handlePageListClick);
    els.pageTitle.addEventListener('input', handleTitleInput);
    els.pageTitle.addEventListener('keydown', handleTitleKeydown);
    els.pageTitle.addEventListener('blur', handleTitleBlur);

    els.markdownEditor.addEventListener('input', () => handleEditorInput());
    els.markdownEditor.addEventListener('keydown', handleEditorKeydown);
    els.markdownEditor.addEventListener('paste', handleEditorPaste);
    ['keyup', 'click', 'select'].forEach((eventName) => {
      els.markdownEditor.addEventListener(eventName, updatePosition);
    });
    els.editorToolbar.addEventListener('click', handleToolbarClick);
    els.previewContent.addEventListener('click', handlePreviewClick);
    els.outlineList.addEventListener('click', handleOutlineClick);
    els.previewScroll.addEventListener('scroll', handlePreviewScroll, { passive: true });

    els.exportBtn.addEventListener('click', () => {
      if (exporting) return;
      setExportMenu(!exportMenuOpen);
    });
    els.exportBtn.addEventListener('keydown', handleExportButtonKeydown);
    els.exportMenu.addEventListener('keydown', handleExportMenuKeydown);
    els.exportMenu.addEventListener('click', (event) => {
      const item = event.target.closest('[data-export]');
      if (!item) return;
      handleExport(item.dataset.export);
    });
    els.exportWrap.addEventListener('focusout', (event) => {
      if (!exportMenuOpen) return;
      const next = event.relatedTarget;
      if (!next || !els.exportWrap.contains(next)) setExportMenu(false);
    });
    document.addEventListener('pointerdown', (event) => {
      if (exportMenuOpen && !els.exportWrap.contains(event.target)) setExportMenu(false);
    });
    window.addEventListener('resize', () => {
      if (exportMenuOpen) setExportMenu(false);
    });

    const hasFiles = (event) => {
      return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
    };
    ['dragenter', 'dragover'].forEach((eventName) => {
      els.editorWrap.addEventListener(eventName, (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        els.editorWrap.classList.add('is-dragging');
      });
    });
    els.editorWrap.addEventListener('dragleave', (event) => {
      if (!els.editorWrap.contains(event.relatedTarget)) els.editorWrap.classList.remove('is-dragging');
    });
    els.editorWrap.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      els.editorWrap.classList.remove('is-dragging');
      const files = Array.from(event.dataTransfer.files || []);
      if (files.length) routeDroppedFiles(files);
    });

    const flushPendingSave = () => {
      if (saveTimer) persistNow({ announce: false });
    };
    window.addEventListener('beforeunload', flushPendingSave);
    window.addEventListener('pagehide', flushPendingSave);
  }

  /* ------------------------------------------------------------------------
     Start
     ------------------------------------------------------------------------ */
  function init() {
    cacheElements();
    applyTheme(storageGet(THEME_KEY) === 'dark' ? 'dark' : 'light', { persist: false });
    state = loadState();
    previewVisible = storageGet(PREVIEW_KEY) !== 'closed';
    pagesVisible = storageGet(PAGES_KEY) !== 'closed';
    bindEvents();
    setPagesVisible(pagesVisible, { persist: false });
    setPreviewVisible(previewVisible, { persist: false, refresh: false });
    renderPageList();
    renderActivePage();

    const saved = persistNow({ announce: false });
    if (saved) {
      setSaveState('saved');
    } else {
      els.storageSize.textContent = 'Unavailable';
      setSaveState('error');
    }

    if (loadWarning) showToast(loadWarning, 'error', { duration: 6000 });
    if (!saved) {
      persistErrorNotified = true;
      showToast('Browser storage is unavailable. Pages last only for this session; export to keep them.', 'error', { duration: 6500 });
    } else if (!librariesReady() && !libsWarned) {
      libsWarned = true;
      showToast('Some preview and export tools did not load. Check your connection, then reload.', 'error', { duration: 6500 });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
