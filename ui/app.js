/*
 * app.js — Notepad-like tabbed editor with syntax coloring.
 *
 * Design:
 *  - Each tab owns its own <textarea> + highlighted <pre> overlay pair
 *    (hidden when inactive), so native undo/redo and selection survive
 *    tab switches for free.
 *  - The textarea is the source of truth; its text is transparent and
 *    the <pre> behind it shows the colored HTML, scroll-synced.
 *  - Syntax coloring is done by highlight.js (TextMate-subset engine)
 *    driven by data-only grammar files in grammars/*.json — Scheme is
 *    just one grammar, nothing is hard-wired.
 *  - File I/O goes through bridge.js (WebUI native / dev server / browser).
 */
(function () {
  'use strict';

  var MAX_HIGHLIGHT_CHARS = 1000000; // above this: plain text, no coloring
  var LATER_MS = 120;   // a pause in typing, for what need not follow each key
  var BLOCK_LINES = 50; // of the colored text, see fitBlock()

  var registry = new Highlight.Registry();
  var grammarsById = {};
  var themeNames = [];
  var tabs = [];
  var activeTab = null;
  var untitledCounter = 0;
  var settings = {
    theme: 'sked-light.css',
    editorFont: 'auto', // see applyFont()
    fontSize: 14,
    wordWrap: false,
    lineNumbers: true,
    statusBar: true,
    selectionEmbellishment: false,
    selectionTimeout: 20,
    selectionOutputLimit: 1048576,
    indentSize: 2, // spaces the Tab key inserts
    autoIndent: true, // see autoIndentDoc()
    tabSize: 8,    // tab stops, where actual tabs in the text are displayed
    rightMargin: 80,        // column; what external commands get as ${MARGIN}
    showRightMargin: false, // the dotted line there
    showWhiteSpace: false,
    showNonAscii: false,
    findCase: false,
    findWord: false,
    findRegexp: false,
    findMarkAll: true,
    previewSync: true,
    autoPreview: false, // see autoPreview()
    statusCount: 'characters', // what the status bar counts, see textSizes()
    newFileType: '' // the language last chosen under New File, by the name of its file
  };
  var INDENT_SIZES = [1, 2, 4, 8]; // what indentSize can be
  var TAB_SIZES = [1, 2, 4, 8];    // likewise tabSize
  var MAX_MARGIN = 1000;
  var MAX_SIGNS = 20000; // drawn at a time, see drawSigns()
  var findState = {
    visible: false,
    results: null, // of the last search: { key, text, starts, ends, error }
    job: null,     // a search running in the worker
    worker: null,  // an idle one, ready for the next search
    timer: null,   // search again soon...
    typing: false, // ...because of typing in the bar (or a changed text)
    origin: 0,     // where searching starts while the user types
    placed: 0      // where a search has put the caret since
  };

  var EMPTY_STATE = { stack: [] };

  /* ================= settings ================= */

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem('sked.settings') || '{}');
      for (var k in s) if (k in settings) settings[k] = s[k];
    } catch (e) {}
  }
  function saveSettings() {
    try { localStorage.setItem('sked.settings', JSON.stringify(settings)); } catch (e) {}
    persistBackendSettings();
    updateSettingsStatus();
  }

  /* ---- backend config file (~/.skedrc): settings as strings ---- */

  var configFilePath = null; // shown in Help > About when available
  var appVersion = '';       // likewise; from the file VERSION

  async function loadVersion() {
    try {
      var r = await fetch(rootUrl('VERSION'), { cache: 'no-store' });
      var v = r.ok ? (await r.text()).trim() : '';
      if (/^\d[\w.+-]*$/.test(v)) appVersion = v; // not some error page
    } catch (e) {}
  }

  // Coerce a config-file string to the type each setting uses; returns
  // undefined for unknown keys so hand-added extras in the file are ignored.
  function coerceSetting(key, raw) {
    if (key === 'fontSize') {
      var n = parseInt(raw, 10);
      return isNaN(n) ? undefined : Math.max(8, Math.min(40, n));
    }
    if (key === 'indentSize') {
      var m = parseInt(raw, 10);
      return INDENT_SIZES.indexOf(m) !== -1 ? m : undefined;
    }
    if (key === 'tabSize') {
      var w = parseInt(raw, 10);
      return TAB_SIZES.indexOf(w) !== -1 ? w : undefined;
    }
    if (key === 'rightMargin') {
      var c = parseInt(raw, 10);
      return isNaN(c) ? undefined : Math.max(1, Math.min(MAX_MARGIN, c));
    }
    if (key === 'selectionTimeout') {
      var t = parseInt(raw, 10);
      return isNaN(t) ? undefined : Math.max(0, Math.min(3600, t));
    }
    if (key === 'selectionOutputLimit') {
      var l = parseInt(raw, 10);
      return isNaN(l) ? undefined : Math.max(0, Math.min(1073741824, l));
    }
    if (key === 'wordWrap' || key === 'lineNumbers' || key === 'statusBar' ||
        key === 'selectionEmbellishment' || key === 'findCase' || key === 'findWord' ||
        key === 'findRegexp' || key === 'findMarkAll' || key === 'previewSync' || key === 'autoPreview' || key === 'showRightMargin' ||
        key === 'showWhiteSpace' || key === 'showNonAscii' || key === 'autoIndent') {
      if (raw === 'true' || raw === '1') return true;
      if (raw === 'false' || raw === '0') return false;
      return undefined;
    }
    if (key === 'theme') return String(raw);
    if (key === 'statusCount') return /^(lines|characters|bytes)$/.test(raw) ? raw : undefined;
    if (key === 'newFileType') return String(raw);
    if (key === 'editorFont') return String(raw).replace(/["'\\]/g, '').trim() || 'auto';
    return undefined;
  }

  // Native/dev-server mode: the config file is the source of truth, so
  // values from ~/.skedrc (possibly edited by hand) override localStorage.
  async function loadBackendSettings() {
    var cfg = await Bridge.getConfig();
    if (!cfg) return null;
    configFilePath = cfg.path || null;
    if (cfg.settings) {
      settings.newFileType = ''; // without the line in the file there is none
      for (var k in cfg.settings) {
        var v = coerceSetting(k, cfg.settings[k]);
        if (v !== undefined) settings[k] = v;
      }
    }
    return cfg;
  }

  // Write every setting to the backend config file (fire-and-forget).
  function persistBackendSettings() {
    for (var k in settings) if (settings[k] !== '') Bridge.setSetting(k, String(settings[k]));
  }

  /* ================= encoding ================= */

  // Windows-1252 bytes 0x80..0x9F (all other bytes equal their code point;
  // the five unassigned ones map to themselves, so every byte round-trips).
  var CP1252_HIGH = '\u20AC\x81\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\x8D\u017D\x8F' +
                    '\x90\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\x9D\u017E\u0178';

  function decodeCp1252(bytes) {
    var parts = [], CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return parts.join('').replace(/[\x80-\x9F]/g, function (c) {
      return CP1252_HIGH.charAt(c.charCodeAt(0) - 0x80);
    });
  }

  // Returns null when the text has a character Windows-1252 cannot express.
  function encodeCp1252(text) {
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0x80 && (c < 0xA0 || c > 0xFF)) {
        var h = CP1252_HIGH.indexOf(text.charAt(i));
        if (h === -1) return null;
        c = 0x80 + h;
      }
      out[i] = c;
    }
    return out;
  }

  // Other encodings with one byte per character, for File > Reopen with
  // Encoding: Sked's name, the browser's name and what they are for.
  var CODE_PAGES = {
    'Windows-1250': ['windows-1250', 'Central European'], 'Windows-1251': ['windows-1251', 'Cyrillic'],
    'Windows-1253': ['windows-1253', 'Greek'], 'Windows-1254': ['windows-1254', 'Turkish'],
    'Windows-1257': ['windows-1257', 'Baltic'], 'ISO 8859-2': ['iso-8859-2', 'Central European'],
    'ISO 8859-15': ['iso-8859-15', 'Western European'], 'KOI8-R': ['koi8-r', 'Cyrillic'],
    'CP866': ['ibm866', 'Cyrillic, DOS']
  };

  // { chars: what each byte means, bytes: the other way round }. Every byte
  // gets a character of its own, so that any file is saved back unharmed: an
  // unassigned one stands for itself.
  function codePage(name) {
    var page = CODE_PAGES[name];
    if (page.chars) return page;
    var all = new Uint8Array(256), i;
    for (i = 0; i < 256; i++) all[i] = i;
    page.chars = Array.from(new TextDecoder(page[0]).decode(all));
    page.bytes = new Map();
    for (i = 0; i < 256; i++) if (page.chars[i] !== '\uFFFD') page.bytes.set(page.chars[i], i);
    for (i = 0; i < 256; i++) {
      if (page.chars[i] !== '\uFFFD') continue;
      // (Latin-1 character, or a private one if the page has this elsewhere)
      page.chars[i] = String.fromCharCode(page.bytes.has(String.fromCharCode(i)) ? 0xF700 + i : i);
      page.bytes.set(page.chars[i], i);
    }
    return page;
  }

  function decodeCodePage(bytes, name) {
    var chars = codePage(name).chars, parts = [], CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      parts.push(Array.from(bytes.subarray(i, i + CHUNK), function (b) { return chars[b]; }).join(''));
    }
    return parts.join('');
  }

  // Returns null when the text has a character the code page does not have.
  function encodeCodePage(text, name) {
    var map = codePage(name).bytes, out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) {
      var b = map.get(text.charAt(i));
      if (b === undefined) return null;
      out[i] = b;
    }
    return out;
  }

  // The bytes in the encoding the user has chosen, like decodeBytes(); null if
  // they are not valid in it. A byte order mark that belongs to it is taken off.
  function decodeAs(bytes, encoding) {
    var mark = { 'UTF-8': [0xEF, 0xBB, 0xBF], 'UTF-16 LE': [0xFF, 0xFE], 'UTF-16 BE': [0xFE, 0xFF] }[encoding];
    if (!mark) return decoded(encoding === 'Windows-1252' ? decodeCp1252(bytes) : decodeCodePage(bytes, encoding), encoding, false);
    var bom = mark.every(function (b, i) { return bytes[i] === b; });
    try {
      return decoded(new TextDecoder(encoding.replace(' ', '').toLowerCase(), { fatal: true, ignoreBOM: true })
        .decode(bom ? bytes.subarray(mark.length) : bytes), encoding, bom);
    } catch (e) { return null; }
  }

  // The file of a tab is read again: was is the format it had (fileFormat()).
  // The user may have chosen its encoding, which decodeBytes() would not guess.
  function decodeAgain(bytes, was) {
    var dec = decodeBytes(bytes), encoding = String(was || '').split('|')[0].replace(/ BOM$/, '');
    if (dec.bom || dec.encoding === encoding || !(CODE_PAGES[encoding] || /^(UTF-16 [LB]E|Windows-1252)$/.test(encoding))) return dec;
    // somebody has converted it to UTF-8
    if (!/^UTF-16/.test(encoding) && dec.encoding === 'UTF-8' && /[^\x00-\x7F]/.test(dec.text)) return dec;
    return decodeAs(bytes, encoding) || dec;
  }

  function decodeBytes(bytes) {
    var encoding = 'UTF-8', bom = false, text;
    try {
      if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        bom = true;
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(3));
      } else if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
        bom = true; encoding = 'UTF-16 LE';
        text = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(2));
      } else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
        bom = true; encoding = 'UTF-16 BE';
        text = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(2));
      } else {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      }
    } catch (e) {
      // Not valid in that encoding: decoding anyway would replace bytes by
      // U+FFFD and destroy them on the next save. Windows-1252 gives every
      // byte a character, so such a file is saved back unharmed.
      encoding = 'Windows-1252'; bom = false;
      text = decodeCp1252(bytes);
    }
    return decoded(text, encoding, bom);
  }

  function decoded(text, encoding, bom) {
    // The textarea knows only \n: remember the (most frequent) line ending.
    var crlf = (text.match(/\r\n/g) || []).length;
    var cr = (text.match(/\r/g) || []).length - crlf;
    var lf = (text.match(/\n/g) || []).length - crlf;
    var eol = crlf && crlf >= lf && crlf >= cr ? 'CRLF' : cr > lf ? 'CR' : 'LF';
    var mixed = (crlf ? 1 : 0) + (cr ? 1 : 0) + (lf ? 1 : 0) > 1;
    text = text.replace(/\r\n?/g, '\n');
    return { text: text, encoding: encoding, eol: eol, bom: bom, mixedEol: mixed };
  }

  function eolName(eol) {
    return eol === 'CRLF' ? 'Windows (CRLF)' : eol === 'CR' ? 'Old Mac (CR)' : 'Unix (LF)';
  }

  function encodingName(tab) {
    return tab.encoding + (tab.bom ? ' BOM' : '');
  }

  // How the text is stored in the file. Changing it is a change to the file,
  // even though the text itself stays the same.
  function fileFormat(tab) {
    return encodingName(tab) + '|' + tab.eol + (tab.mixedEol ? '|mixed' : '');
  }

  // What the user should know about a freshly opened file, or ''.
  function openNote(dec) {
    return (dec.encoding === 'Windows-1252' ? ' — not UTF-8, opened as Windows-1252' : '') +
           (dec.mixedEol ? ' — mixed line endings, saving will make them all ' + eolName(dec.eol) : '');
  }

  function encodeUtf16(text, le) {
    var out = new Uint8Array(text.length * 2);
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (le) { out[i * 2] = c & 0xFF; out[i * 2 + 1] = c >> 8; }
      else { out[i * 2] = c >> 8; out[i * 2 + 1] = c & 0xFF; }
    }
    return out;
  }

  function concatBytes(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
  }

  function encodeText(text, encoding, eol, bom) {
    // null: the text cannot be expressed in this encoding
    if (eol === 'CRLF') text = text.replace(/\n/g, '\r\n');
    else if (eol === 'CR') text = text.replace(/\n/g, '\r');
    if (encoding === 'Windows-1252') return encodeCp1252(text);
    if (CODE_PAGES[encoding]) return encodeCodePage(text, encoding);
    if (encoding === 'UTF-16 LE') {
      var body = encodeUtf16(text, true);
      return bom ? concatBytes(new Uint8Array([0xFF, 0xFE]), body) : body;
    }
    if (encoding === 'UTF-16 BE') {
      var body2 = encodeUtf16(text, false);
      return bom ? concatBytes(new Uint8Array([0xFE, 0xFF]), body2) : body2;
    }
    var utf8 = new TextEncoder().encode(text);
    return bom ? concatBytes(new Uint8Array([0xEF, 0xBB, 0xBF]), utf8) : utf8;
  }

  function defaultEol() {
    return /Windows/i.test(navigator.userAgent) ? 'CRLF' : 'LF';
  }

  /* ================= grammars & themes ================= */

  async function loadExtensions() {
    var gfiles = await Bridge.listDir('grammars');
    // (up to version 1.1.8 there was a list of them in index.json)
    gfiles = gfiles.filter(function (f) { return /\.json$/i.test(f) && !/^index\.json$/i.test(f); }).sort();
    // all at once: one after the other would delay the start
    var loading = gfiles.map(function (f) {
      return fetch(rootUrl('grammars/' + f)).then(function (r) { return r.json(); }).catch(function () { return null; });
    });
    for (var i = 0; i < gfiles.length; i++) {
      var f = gfiles[i], json = await loading[i];
      try {
        var g = registry.loadJson(json);
        g.file = f;
        grammarsById[g.id] = g;
      } catch (e) {
        setMessage('Bad grammar file: ' + f);
      }
    }
    var tfiles = await Bridge.listDir('themes');
    themeNames = tfiles.filter(function (f) { return /\.css$/i.test(f); }).sort();
    var has = function (name) { return themeNames.indexOf(name) !== -1; };
    if (!has(settings.theme) && themeNames.length) {
      // up to version 1.1.6 the names were scheme-light and scheme-dark
      var renamed = settings.theme.replace(/^scheme-/, 'sked-');
      if (has(renamed)) {
        settings.theme = renamed;
        Bridge.setSetting('theme', renamed);
      } else settings.theme = has('sked-light.css') ? 'sked-light.css' : themeNames[0];
    }
  }

  // [extensions] in the config file: { ext: '.abc', grammar }, the longest first.
  // The grammar is null if the extension is to have none.
  var extensionRules = [];

  // Lines like .abc = javascript.json or .abc = (nothing), also with a comment.
  function applyExtensionConfig(lines) {
    var rules = {}, bad = [];
    lines.forEach(function (line) {
      if (/^\s*([#;]|$)/.test(line)) return;
      var m = line.match(/^\s*\.?([^\s=]+)\s*=(.*)$/);
      var name = m && m[2].replace(/(^|\s)#.*$/, '').trim().toLowerCase();
      var g = name && registry.grammars.filter(function (g) { return g.file.toLowerCase() === name; })[0];
      if (!m || name && !g) bad.push(line.trim());
      else rules['.' + m[1].toLowerCase()] = g || null;
    });
    extensionRules = Object.keys(rules).map(function (ext) { return { ext: ext, grammar: rules[ext] }; })
      .sort(function (a, b) { return b.ext.length - a.ext.length; });
    if (bad.length) tell('Not understood in the section [extensions], or no such file in grammars:\n' + bad.join('\n'));
  }

  // The extension for new files of a language, one that leads back to it if possible.
  function extensionOf(g) {
    var all = g.extensions.map(function (e) { return e.replace(/^\./, ''); });
    extensionRules.forEach(function (r) { if (r.grammar === g) all.push(r.ext.slice(1)); });
    return all.filter(function (e) { return grammarForFile('x.' + e) === g; })[0] || all[0] || 'txt';
  }

  function grammarForFile(filename) {
    var lower = String(filename || '').toLowerCase();
    var rule = extensionRules.filter(function (r) { return lower.endsWith(r.ext); })[0];
    if (rule) return rule.grammar;
    for (var i = 0; i < registry.grammars.length; i++) {
      if (registry.grammars[i].matchesExtension(filename)) return registry.grammars[i];
    }
    return null; // plain text
  }

  function grammarForTab(tab) {
    if (tab.grammarOverride === 'plain') return null;
    if (tab.grammarOverride && grammarsById[tab.grammarOverride]) return grammarsById[tab.grammarOverride];
    return grammarForFile(tab.title);
  }

  function applyTheme() {
    var dark = /dark/i.test(settings.theme);
    document.getElementById('theme-link').href = rootUrl('themes/' + settings.theme);
    document.getElementById('print-theme-link').href = rootUrl('themes/' + (dark ? 'sked-light.css' : settings.theme));
    document.body.classList.toggle('dark', dark);
    document.body.classList.toggle('show-margin', settings.showRightMargin);
    document.documentElement.style.setProperty('--right-margin', settings.rightMargin);
  }

  /* ================= tabs ================= */

  function createTab(opts) {
    opts = opts || {};
    untitledCounter++;
    var tab = {
      id: 'tab-' + untitledCounter,
      title: opts.title || ('untitled-' + untitledCounter),
      path: opts.path || null,
      handle: opts.handle || null,
      encoding: opts.encoding || 'UTF-8',
      eol: opts.eol || defaultEol(),
      bom: !!opts.bom,
      mixedEol: !!opts.mixedEol,
      dirty: false,
      savedText: opts.text || '', // null = not known, or never saved: stays dirty
      stamp: opts.stamp === undefined ? null : opts.stamp, // of its file, see Bridge.fileStamp
      changed: opts.changed || 0, // time of the last edit
      recovered: null, // { window, changed } if it was restored and not saved since
      closing: false, // its "discard changes?" dialog is open
      grammarOverride: opts.grammarOverride || null, // null=auto, 'plain', or grammar id
      lineCache: [],     // one entry per line in the highlight layer
      hlText: null,      // the text that layer shows (null: no coloring)
      hlGrammar: null,
      markedLines: [],   // entries currently showing a bracket mark
      lineCount: -1,
      hlDisabled: false,
      hlTimer: null,
      undoStack: [], undoPos: 0, undoLastType: null, undoLastTime: 0,
      bracketMatch: null,
      scrollTop: 0, scrollLeft: 0, // the text field itself forgets while it is hidden
      jumpBack: null,
      ref: null, // the reference pane, see openReference()
      preview: null // the pane that takes its place, see openPreview()
    };

    tab.savedFormat = fileFormat(tab);

    // --- DOM: gutter + (pre + textarea) ---
    var surface = document.createElement('div');
    surface.className = 'editor-surface';
    var gutter = document.createElement('div');
    gutter.className = 'gutter';
    var gutterRows = document.createElement('div');
    gutterRows.className = 'gutter-rows';
    gutter.appendChild(gutterRows);
    var wrapEl = document.createElement('div');
    wrapEl.className = 'code-wrap';
    var pre = document.createElement('pre');
    var code = document.createElement('code');
    pre.appendChild(code);
    var marks = document.createElement('div');
    marks.className = 'marks';
    var marksRows = document.createElement('div');
    marksRows.className = 'marks-rows';
    marks.appendChild(marksRows);
    var overview = document.createElement('div');
    overview.className = 'overview';
    overview.innerHTML = '<div class="view"></div><div class="hits"></div>';
    var margin = document.createElement('div'); // clips the right margin line
    margin.className = 'margin-layer';
    var marginLine = document.createElement('div');
    marginLine.className = 'margin-line';
    margin.appendChild(marginLine);
    var ta = document.createElement('textarea');
    ta.spellcheck = false;
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('wrap', 'off');
    wrapEl.appendChild(margin);
    wrapEl.appendChild(marks);
    wrapEl.appendChild(pre);
    wrapEl.appendChild(ta);
    var signs = document.createElement('div');
    signs.className = 'signs';
    var signsRows = document.createElement('div');
    signsRows.className = 'marks-rows';
    signs.appendChild(signsRows);
    wrapEl.appendChild(signs);
    wrapEl.appendChild(overview);
    surface.appendChild(gutter);
    surface.appendChild(wrapEl);
    document.getElementById('editors').appendChild(surface);

    tab.el = surface;
    tab.gutter = gutter;
    tab.gutterRows = gutterRows;
    tab.wrapEl = wrapEl;
    tab.pre = pre;
    tab.codeEl = code;
    tab.rows = code.getElementsByClassName('l'); // its lines, always up to date
    tab.marks = marks;
    tab.marksRows = marksRows;
    tab.overview = { el: overview, view: overview.firstChild, hits: overview.lastChild, drawn: '' };
    tab.marginLine = marginLine;
    tab.signs = signs;
    tab.signsRows = signsRows;
    tab.textarea = ta;
    ta.value = opts.text || '';
    ta.setSelectionRange(0, 0); // Notepad opens with the caret at the top
    ta.scrollTop = 0;
    initUndo(tab);

    // --- events ---
    ta.addEventListener('input', function (e) { onTabInput(tab, e); });
    ta.addEventListener('scroll', function () {
      if (tab === activeTab) { tab.scrollTop = ta.scrollTop; tab.scrollLeft = ta.scrollLeft; }
      if (tab.far && Math.abs(ta.scrollTop - tab.far.top) > FAR_SCROLL_PX) bringBackFar(tab);
      syncScroll(tab);
      if (scrolledAway(tab, tab.marksDrawn)) drawMarks(tab);
      if (scrolledAway(tab, tab.signsDrawn)) drawSigns(tab);
      if (tab.preview) textScrolled(tab);
    });
    ta.addEventListener('focus', function () { if (tab.ref) clearReferenceSelection(tab); });
    ta.addEventListener('keydown', function (e) { onEditorKeydown(e, tab); });
    ta.addEventListener('beforeinput', function (e) { noteCaret(tab); if (e.data === '}') typeClosingBrace(tab, e); else if (e.data === '/') typeEndTag(tab, e); });
    ta.addEventListener('paste', function (e) { onPaste(tab, e); });
    ta.addEventListener('dblclick', function (e) { onEditorDblClick(tab, e); });
    ta.addEventListener('contextmenu', function (e) { showTextMenu(e, tab); });
    ta.addEventListener('click', updateStatus);
    ta.addEventListener('keyup', function () { if (!tab.drawDue) updateStatus(); }); // else it is about to follow
    gutter.addEventListener('mousedown', function (e) { e.preventDefault(); }); // the text keeps the keyboard
    gutter.addEventListener('pointerdown', function (e) { selectByNumbers(tab, e); });

    tabs.push(tab);
    applySettingsToTab(tab);
    renderTabBar();
    activateTab(tab);
    rehighlight(tab, true);
    return tab;
  }

  async function closeTab(tab) {
    if (tab.closing) return;
    if (tab.dirty) {
      tab.closing = true;
      try {
        var choice = await skedDialog({
          message: '"' + tabLabel(tab) + '" has unsaved changes.\nSave them before closing it?',
          buttons: [{ label: 'Cancel', value: null }, { label: 'Discard', value: 'discard' },
                    { label: 'Save', value: 'save', primary: true }]
        });
        if (!choice) return;
        // not saved, or changed again meanwhile: it stays open
        if (choice === 'save' && (await saveTabs([tab]) || tab.dirty)) return;
      } finally {
        tab.closing = false;
      }
    }
    if (tabs.indexOf(tab) === -1) return; // closed meanwhile
    if (tab.path) {
      closedFiles.push({ path: tab.path, start: tab.textarea.selectionStart, end: tab.textarea.selectionEnd,
                         top: tab.textarea.scrollTop, language: tab.grammarOverride });
      if (closedFiles.length > 20) closedFiles.shift();
    }
    removeTab(tab);
  }

  function removeTab(tab) {
    var idx = tabs.indexOf(tab);
    tab.drawDue = null;
    clearTimeout(tab.hlTimer);
    clearTimeout(tab.laterTimer);
    clearTimeout(tab.farTimer);
    if (tab.preview) tab.preview.page.close();
    tabs.splice(idx, 1);
    tab.el.remove();
    scheduleRecoverySync();
    if (tabs.length === 0) {
      // Sked can run without any tab: the editor area shows the welcome
      // screen until a file is created or opened again
      activeTab = null;
      renderTabBar();
      updateStatus();
      updateTitle();
    } else if (activeTab === tab) {
      activateTab(tabs[Math.max(0, idx - 1)]);
    } else {
      renderTabBar();
    }
  }

  // Stops at the first file with unsaved changes the user wants to keep.
  async function closeOtherTabs(keep) {
    var others = tabs.filter(function (t) { return t !== keep; });
    for (var i = 0; i < others.length; i++) {
      if (others[i].dirty) activateTab(others[i]); // the question is about this one
      await closeTab(others[i]);
      if (tabs.indexOf(others[i]) !== -1) return;
    }
    if (tabs.indexOf(keep) !== -1) activateTab(keep);
  }

  var closedFiles = []; // most recent last; only files, no unsaved documents

  async function reopenClosedTab() {
    var c;
    do c = closedFiles.pop(); while (c && findTabByPath(c.path)); // opened again meanwhile
    if (!c) { tell('No closed file to reopen'); return; }
    await openRecentFile(c.path, true);
    var tab = findTabByPath(c.path);
    if (!tab) return; // it is gone: openRecentFile() has said so
    if (c.language) { tab.grammarOverride = c.language; rehighlight(tab, true); }
    tab.textarea.setSelectionRange(c.start, c.end);
    tab.textarea.scrollTop = c.top;
    updateStatus();
  }

  async function showInFolder(tab) {
    var result = await Bridge.showInFolder(tab.path);
    if (result === 'gone') tell(tab.path + ' does not exist any more');
    else if (result !== 'ok') tell('Could not open the folder of ' + tab.path);
  }

  async function copyText(text, message) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) { // not available or not allowed
      var t = document.createElement('textarea');
      t.value = text;
      t.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(t);
      t.select();
      var done = document.execCommand('copy');
      t.remove();
      focusTab();
      if (!done) { tell('Could not copy to the clipboard'); return; }
    }
    setMessage(message || 'Copied: ' + text);
  }

  function activateTab(tab) {
    if (activeTab !== tab) scheduleRecoverySync(); // it also knows the open files
    activeTab = tab;
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].el.classList.toggle('active', tabs[i] === tab);
    }
    if (settings.wordWrap) { // row heights can be measured only while visible
      syncScrollPad(tab);
      updateGutter(tab);
    }
    drawSigns(tab);
    layoutReference(tab); // it forgets its position while hidden
    renderTabBar();
    updateStatus();
    updateTitle();
    if (tab.preview) { tab.preview.page.back(); checkPreview(tab); }
    showDuePreview();
    focusTab();
  }

  // Several tabs can show the same file: recovered from different windows, or
  // after Save As. The others of this one:
  function sameFileTabs(tab) {
    return tabs.filter(function (t) { return t !== tab && t.path && tab.path && samePath(t.path, tab.path); });
  }

  // Their names get numbers.
  function versionMark(tab) {
    if (!sameFileTabs(tab).length) return '';
    var same = tabs.filter(function (t) { return t.path && samePath(t.path, tab.path); });
    return ' [' + (same.indexOf(tab) + 1) + ']';
  }

  function tabLabel(tab) { return tab.title + versionMark(tab); }

  /* ---- the strip of tabs: arrows at both ends if they do not all fit ---- */

  var tabInFront = null; // when the tabs were drawn last

  // How far the strip has to scroll for all of the active tab: 0 if it is in view.
  function tabHidden() {
    var strip = document.getElementById('tabstrip'), el = strip.querySelector('.tab.active');
    if (!el) return 0;
    var box = strip.getBoundingClientRect(), tab = el.getBoundingClientRect();
    if (tab.left < box.left || tab.width > box.width) return Math.floor(tab.left - box.left);
    return tab.right > box.right ? Math.ceil(tab.right - box.right) : 0;
  }

  function showActiveTab() {
    document.getElementById('tabstrip').scrollLeft += tabHidden();
  }

  function layoutTabs() {
    var bar = document.getElementById('tabbar'), strip = document.getElementById('tabstrip');
    var scrolled = strip.scrollLeft;
    bar.classList.remove('scrolls'); // do they fit without the arrows?
    bar.classList.toggle('scrolls', strip.scrollWidth > strip.clientWidth);
    strip.scrollLeft = scrolled;
  }

  function markTabEnds() {
    var strip = document.getElementById('tabstrip');
    document.getElementById('tabs-left').classList.toggle('end', strip.scrollLeft < 1);
    document.getElementById('tabs-right').classList.toggle('end', strip.scrollLeft > strip.scrollWidth - strip.clientWidth - 1);
  }

  // By one tab: the next one that is not completely in view gets there.
  function scrollTabs(right) {
    var strip = document.getElementById('tabstrip'), box = strip.getBoundingClientRect();
    var hidden = Array.from(strip.children, function (el) { return el.getBoundingClientRect(); })
      .filter(function (r) { return right ? r.right > box.right + 1 : r.left < box.left - 1; });
    if (!hidden.length) return;
    strip.scrollLeft += right ? Math.ceil(hidden[0].right - box.right) : Math.floor(hidden[hidden.length - 1].left - box.left);
    markTabEnds();
  }

  function initTabStrip() {
    var bar = document.getElementById('tabbar'), strip = document.getElementById('tabstrip'), timer = null, width = -1;
    ['tabs-left', 'tabs-right'].forEach(function (id) {
      var b = document.getElementById(id), right = id === 'tabs-right';
      var stop = function () { clearTimeout(timer); };
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // the text keeps the keyboard
      b.addEventListener('pointerdown', function (e) {
        if (e.button) return;
        stop();
        scrollTabs(right);
        timer = setTimeout(function again() { scrollTabs(right); timer = setTimeout(again, 120); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) { b.addEventListener(type, stop); });
      window.addEventListener('blur', stop);
      b.addEventListener('click', function (e) { if (!e.detail) scrollTabs(right); }); // not by the mouse
    });
    strip.addEventListener('scroll', markTabEnds);
    strip.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); }); // it closes a tab
    strip.addEventListener('wheel', function (e) {
      if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !bar.classList.contains('scrolls')) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY * (e.deltaMode ? 30 : 1);
    }, { passive: false });
    // also when the window gets its size after the start
    new ResizeObserver(function () {
      if (bar.clientWidth === width) return;
      width = bar.clientWidth;
      layoutTabs();
      showActiveTab();
      markTabEnds();
    }).observe(bar);
  }

  function renderTabBar() {
    var strip = document.getElementById('tabstrip');
    var scrolled = strip.scrollLeft, follow = tabInFront !== activeTab || tabHidden() === 0;
    tabInFront = activeTab;
    strip.innerHTML = '';
    for (var j = 0; j < tabs.length; j++) {
      (function (tab) {
        var el = document.createElement('div');
        el.className = 'tab' + (tab === activeTab ? ' active' : '');
        el.title = (tab.path || tab.title + ' (not saved to a file yet)') + recoveredNote(tab);
        var title = document.createElement('span');
        title.className = 'title';
        title.textContent = tab.title;
        el.appendChild(title);
        var mark = versionMark(tab);
        if (mark) {
          el.appendChild(document.createElement('span')).className = 'version';
          el.lastChild.textContent = mark.trim();
        }
        if (tab.dirty) {
          var d = document.createElement('span');
          d.className = 'dirty';
          d.textContent = '●';
          el.appendChild(d);
        }
        var x = document.createElement('button');
        x.className = 'close';
        x.type = 'button';
        x.textContent = '×';
        x.title = 'Close (Ctrl+W)';
        x.addEventListener('click', function (ev) { ev.stopPropagation(); closeTab(tab); });
        el.appendChild(x);
        el.addEventListener('click', function () { activateTab(tab); });
        el.addEventListener('auxclick', function (ev) { if (ev.button === 1) closeTab(tab); });
        el.addEventListener('contextmenu', function (ev) {
          showContextMenu(ev, [
            { label: 'Close', shortcut: 'Ctrl+W', run: function () { closeTab(tab); } },
            { label: 'Close Others', disabled: tabs.length < 2, run: function () { closeOtherTabs(tab); } },
            null,
            { label: 'Move Tab to Separate Window', disabled: tabs.length < 2, run: function () { moveTabOut(tab); } },
            null,
            { label: 'Copy Full Path', disabled: !tab.path, run: function () { copyText(tab.path); } },
            { label: 'Copy File Name', run: function () { copyText(tab.title); } },
            { label: 'Show in Folder', disabled: !tab.path || !Bridge.isNative(), run: function () { showInFolder(tab); } }
          ]);
        });
        strip.appendChild(el);
      })(tabs[j]);
    }
    layoutTabs();
    strip.scrollLeft = scrolled;
    if (follow) showActiveTab(); // unless the user has scrolled it away
    markTabEnds();
    renderRecoveryBar();
  }

  /* ================= highlighting ================= */

  function stateEq(a, b) {
    return Highlight.sameState(a, b);
  }

  // The language at offset pos: that of the tab, or the one of a piece of code in
  // it, such as a script in HTML or a code block in Markdown.
  function grammarAt(tab, pos) {
    var g = grammarForTab(tab), text = tab.textarea.value;
    if (!g || !g.json.textmate || text.length > MAX_HIGHLIGHT_CHARS) return g;
    if (tab.hlText !== text || tab.hlGrammar !== g) rehighlight(tab, false); // right after a change
    var starts = lineStarts(text), line = lineAt(starts, pos);
    return g.at(g.tokenizeLine(text.slice(starts[line], pos), tab.lineCache[line].stateIn).state).grammar;
  }

  /* ================= undo / redo (custom, per tab) =====================
   * Native textarea undo proved unreliable inside the WebUI window, so each
   * tab carries its own snapshot stack. Entries are {text, s, e}; consecutive
   * typing coalesces into one entry, discrete actions (paste, indent,
   * replace...) always start a new one. An entry can also have before: the
   * selection just before the change that made it, for undo. */
  var UNDO_LIMIT = 500;
  var UNDO_GROUP_MS = 600;

  function snapState(tab) {
    var ta = tab.textarea;
    return { text: ta.value, s: ta.selectionStart, e: ta.selectionEnd };
  }

  function initUndo(tab) {
    tab.undoStack = [snapState(tab)];
    tab.undoPos = 0;
    tab.undoLastType = null;
    tab.undoLastTime = 0;
  }

  // Called before anything that may change the text.
  function noteCaret(tab) {
    var ta = tab.textarea;
    tab.caretBefore = { s: ta.selectionStart, e: ta.selectionEnd, length: ta.textLength };
  }

  // Record the CURRENT state as an undo entry; call AFTER a change.
  function commitUndo(tab, kind) {
    var now = Date.now();
    var cur = snapState(tab);
    var top = tab.undoStack[tab.undoPos], noted = tab.caretBefore;
    tab.caretBefore = null;
    if (top && top.text === cur.text) { // no textual change: refresh caret
      top.s = cur.s; top.e = cur.e;
      return;
    }
    var coalesce = kind === 'type' && tab.undoLastType === 'type' &&
                   (now - tab.undoLastTime) < UNDO_GROUP_MS &&
                   tab.undoPos === tab.undoStack.length - 1;
    if (coalesce) {
      cur.before = top.before;
      tab.undoStack[tab.undoPos] = cur;
    } else {
      if (top && noted && noted.length === top.text.length) cur.before = noted;
      tab.undoStack.length = tab.undoPos + 1; // drop redo tail
      tab.undoStack.push(cur);
      if (tab.undoStack.length > UNDO_LIMIT) tab.undoStack.shift();
      tab.undoPos = tab.undoStack.length - 1;
    }
    tab.undoLastType = kind || 'other';
    tab.undoLastTime = now;
  }

  // The selection after undoing `change`, back to `old`: the one before the
  // change; if it is not known (or was elsewhere) the last one of the old text
  // if it is there, else the place of the change. Never a place far from it:
  // the last one may be the start of the file, where it was when it was opened.
  function selectionBefore(old, change) {
    var text = old.text, same = commonEnds(text, change.text), end = text.length - same.tail;
    var from = same.head ? text.lastIndexOf('\n', same.head - 1) + 1 : 0, to = text.indexOf('\n', end);
    if (to === -1) to = text.length;
    return [change.before, old].filter(function (c) { return c && c.e >= from && c.s <= to; })[0] || { s: end, e: end };
  }

  function applyUndoState(tab, st, sel) {
    var ta = tab.textarea;
    ta.value = st.text;
    ta.setSelectionRange(Math.min(sel.s, st.text.length), Math.min(sel.e, st.text.length));
    tab.changed = Date.now();
    updateDirty(tab);
    scheduleRecoverySync(); // undo and redo change unsaved work, too
    rehighlight(tab, false);
    updateGutter(tab);
    scrollCaretIntoView(tab);
    updateBracketMatch(tab);
    updateStatus();
  }

  function undo(tab) {
    if (tab.undoPos <= 0) { tell('Nothing to undo'); return; }
    tab.undoPos--;
    tab.undoLastType = null;
    var st = tab.undoStack[tab.undoPos];
    applyUndoState(tab, st, selectionBefore(st, tab.undoStack[tab.undoPos + 1]));
  }

  function redo(tab) {
    if (tab.undoPos >= tab.undoStack.length - 1) { tell('Nothing to redo'); return; }
    tab.undoPos++;
    tab.undoLastType = null;
    applyUndoState(tab, tab.undoStack[tab.undoPos], tab.undoStack[tab.undoPos]);
  }

  function isDirty(tab) {
    if (tab.savedText === null || tab.textarea.value !== tab.savedText) return true;
    // an empty new buffer has nothing to lose, whatever its format
    return !!(tab.path || tab.handle || tab.savedText) && fileFormat(tab) !== tab.savedFormat;
  }
  function updateDirty(tab) {
    var was = tab.dirty;
    tab.dirty = isDirty(tab);
    if (was !== tab.dirty) { renderTabBar(); updateTitle(); }
  }

  /* ================= bracket matching ================= */

  // The comments in which brackets do not count: those of the grammar; Plain
  // Text is treated like Scheme.
  var DEFAULT_COMMENTS = { line: ';', blocks: [{ begin: '#|', end: '|#', nested: true }], expression: '#;', bars: true, chars: true };

  function bracketComments(tab) {
    var g = grammarForTab(tab);
    return g ? g.comments() : DEFAULT_COMMENTS;
  }

  var OPEN = { '(': ')', '[': ']', '{': '}' };
  var CLOSE = { ')': '(', ']': '[', '}': '{' };

  // Which brackets of the tab are real code? One byte per character, kept for
  // the last text. The colorizer knows best, but if it has not seen this text
  // (or it is too large), or if there are expression comments, whose brackets
  // count although they are colored as comments, realBrackets() has to tell.
  var tabReal = { text: null, grammar: null, real: null };

  function realBracketsOf(tab) {
    var text = tab.textarea.value, g = grammarForTab(tab);
    if (!g || g.json.expressionComment || tab.hlText !== text || tab.hlGrammar !== g) return realBrackets(text, bracketComments(tab));
    if (tabReal.text === text && tabReal.grammar === g) return tabReal.real;
    var real = new Uint8Array(text.length), start = 0;
    tab.lineCache.forEach(function (c) {
      for (var i = 0; i < c.brackets.length; i++) real[start + c.brackets[i]] = 1;
      start += c.text.length + 1;
    });
    tabReal = { text: text, grammar: g, real: real };
    return real;
  }

  // Which bracket characters are real code, i.e. not inside a string,
  // |pipe symbol|, comment or character literal? Returns one byte per
  // character. Kept for the last text, because the caret moves far more
  // often than the text changes.
  var realCache = { text: null, comments: null, real: null };

  function realBrackets(text, comments) {
    if (realCache.text === text && realCache.comments === comments) return realCache.real;
    var lineComment = comments.line, blocks = comments.blocks, quotes = comments.quotes || '';
    var n = text.length;
    var real = new Uint8Array(n);
    var j = 0, inStr = false, inPipe = false, inLineCom = false;
    var block = null, depth = 0; // the kind of block comment it is in
    while (j < n) {
      var c = text[j];
      if (inLineCom) {
        if (quotes && c === '\\' && text[j + 1] === '\n') j++; // goes on, as in C
        else if (c === '\n') inLineCom = false;
        j++; continue;
      }
      if (block) {
        if (block.nested && c === block.begin.charAt(0) && text.startsWith(block.begin, j)) {
          depth++; j += block.begin.length;
        } else if (c === block.end.charAt(0) && text.startsWith(block.end, j)) {
          j += block.end.length;
          if (--depth === 0) block = null;
        } else j++;
        continue;
      }
      if (inStr) {
        if (c === '\\') { j += 2; continue; }
        if (c === '"') inStr = false;
        j++; continue;
      }
      if (inPipe) {
        if (c === '\\') { j += 2; continue; }
        if (c === '|') inPipe = false;
        j++; continue;
      }
      for (var b = 0; b < blocks.length && !block; b++) {
        if (c === blocks[b].begin.charAt(0) && text.startsWith(blocks[b].begin, j)) block = blocks[b];
      }
      if (block) { depth = 1; j += block.begin.length; continue; }
      if (quotes && quotes.indexOf(c) !== -1) { // ends with the line, unless a \ is there
        if (c === '\'' && inNumber(text, j)) { j++; continue; }
        for (j++; j < n && text[j] !== c && text[j] !== '\n'; j++) if (text[j] === '\\') j++;
        j++; continue;
      }
      if (c === '"') { inStr = true; j++; continue; }
      if (comments.bars && c === '|') { inPipe = true; j++; continue; }
      if (comments.expression && c === comments.expression.charAt(0) && text.startsWith(comments.expression, j)) {
        j += comments.expression.length; // the expression has real brackets
        continue;
      }
      if (lineComment && c === lineComment.charAt(0) && text.startsWith(lineComment, j)) {
        inLineCom = true; j += lineComment.length;
        continue;
      }
      if (comments.chars && c === '#' && text[j + 1] === '\\') { // character literal, e.g. #\(
        j += 2; if (j < n) j++;
        continue;
      }
      if (OPEN[c] || CLOSE[c]) real[j] = 1;
      j++;
    }
    realCache = { text: text, comments: comments, real: real };
    return real;
  }

  // Is the ' at offset pos inside a number, as in 1'000'000?
  function inNumber(text, pos) {
    var from = pos;
    while (from > 0 && /[\w']/.test(text.charAt(from - 1))) from--;
    return from < pos && /\d/.test(text.charAt(from));
  }

  // Offsets at which the lines of text start; kept for the last text, too.
  var startsCache = { text: null, starts: null };

  function lineStarts(text) {
    if (startsCache.text === text) return startsCache.starts;
    var starts = [0];
    for (var p = text.indexOf('\n'); p !== -1; p = text.indexOf('\n', p + 1)) starts.push(p + 1);
    startsCache = { text: text, starts: starts };
    return starts;
  }

  // Index of the line containing offset pos.
  function lineAt(starts, pos) {
    var lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  // Scheme-aware scan for the bracket at (or right before) pos. Brackets
  // inside strings ("..."), |pipe-quoted symbols| (vertical bars serve as
  // double quotes for symbols), line comments, nested #| |# block comments
  // and #\x character literals are not real brackets and are skipped.
  // () [] {} are counted as variants of parentheses: each bracket matches
  // only its own kind, assuming proper nesting. Returns {a, b} (offsets of
  // the pair), {a, unmatched: true}, or null.
  function findBracketMatch(tab, pos) {
    var text = tab.textarea.value, n = text.length;
    var isBr = function (ch) { return !!(ch && (OPEN[ch] || CLOSE[ch])); };
    if (!isBr(text[pos]) && !isBr(text[pos - 1])) return null; // the usual case
    var real = realBracketsOf(tab);
    var j;
    // The bracket at (or right before) pos must itself be real code.
    var i = -1;
    if (pos < n && real[pos] && (OPEN[text[pos]] || CLOSE[text[pos]])) i = pos;
    else if (pos > 0 && real[pos - 1] && (OPEN[text[pos - 1]] || CLOSE[text[pos - 1]])) i = pos - 1;
    if (i < 0) return null;
    var ch = text[i];
    if (OPEN[ch]) { // forward: count own kind only
      var wantClose = OPEN[ch];
      var depth = 1;
      for (j = i + 1; j < n; j++) {
        if (!real[j]) continue;
        if (text[j] === ch) depth++;
        else if (text[j] === wantClose) { depth--; if (depth === 0) return { a: i, b: j }; }
      }
      return { a: i, unmatched: true };
    }
    // backward (from a closer): count own kind only
    var wantOpen = CLOSE[ch];
    var d = 1;
    for (j = i - 1; j >= 0; j--) {
      if (!real[j]) continue;
      if (text[j] === ch) d++;
      else if (text[j] === wantOpen) { d--; if (d === 0) return { a: j, b: i }; }
    }
    return { a: i, unmatched: true };
  }

  // The comment that a marker like #; at offset pos makes of the expression
  // after it (expressionComment in the grammar), just as the colorizer sees it:
  // {a, b, head} with the offsets of its first and last character and the
  // length of the marker; {a, unmatched: true} if the expression does not end;
  // or null.
  function findExpressionComment(tab, pos) {
    var g = grammarForTab(tab), head = g && g.json.expressionComment, text = tab.textarea.value;
    if (!head || pos < 0 || !text.startsWith(head, pos)) return null;
    var starts = lineStarts(text), first = lineAt(starts, pos), state = stateAtLine(tab, g, first);
    var isIt = function (m) {
      return m.start === pos - starts[first] && /^comment\.block/.test(m.rule.name || '');
    };
    for (var i = first, depth = 0; i < starts.length; i++) {
      var marks = [];
      marks.matches = [];
      state = g.tokenizeLine(text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] - 1 : text.length), state, marks).state;
      var atom = i === first && marks.matches.filter(isIt)[0];
      if (atom) return { a: pos, b: starts[i] + atom.end - 1, head: head.length };
      for (var k = 0; k < marks.length; k++) {
        if (depth) depth += marks[k].open ? 1 : -1;
        else if (marks[k].open && i === first && isIt(marks[k])) depth = 1;
        else continue;
        if (!depth) return { a: pos, b: starts[i] + marks[k].end - 1, head: head.length };
      }
      if (!depth) return null;
    }
    return { a: pos, unmatched: true };
  }

  // The block without brackets, as in Python, that starts or ends at offset pos,
  // like a match of brackets: {a, b, head, block: true} with the offsets of its
  // first and last character and the length of its first word. It starts at
  // that word and, in Python, at the : as well. Or null.
  var blockCache = { text: null, grammar: null, tabSize: 0, list: null };

  function findBlock(tab, pos) {
    var g = grammarForTab(tab), text = tab.textarea.value;
    if (!g || !g.json.blockAfter && !g.json.blockFrom && g.json.indent !== 'tags' || text.length > MAX_HIGHLIGHT_CHARS) return null;
    if (blockCache.text !== text || blockCache.grammar !== g || blockCache.tabSize !== settings.tabSize) {
      blockCache = { text: text, grammar: g, tabSize: settings.tabSize, list: Indent.blocks(indentDoc(tab, g)) };
    }
    var starting = null, ending = null;
    blockCache.list.forEach(function (k) { // the innermost one is the last
      if (pos >= k.a && pos <= k.a + k.head || k.colon !== -1 && (pos === k.colon || pos === k.colon + 1)) starting = k;
      if (pos === k.b) ending = k;
    });
    var found = starting || ending;
    return found && { a: found.a, b: found.b - 1, head: found.head, block: true };
  }

  // Like findBracketMatch(), for the commands: blocks count, and #; and the bracket that ends the
  // comment belong together, too. The opening bracket after #; still matches
  // that closing one, so the expression can be selected without the #;.
  function findMatch(tab, pos) {
    var text = tab.textarea.value, m = findBracketMatch(tab, pos);
    if (!m || m.a !== pos && m.b !== pos) { // no bracket right here: on a marker?
      var c = findExpressionComment(tab, pos) || findExpressionComment(tab, pos - 1);
      if (c) return c;
    }
    if (!m) return findExpressionComment(tab, pos - 2) || findBlock(tab, pos); // right behind it
    var g = grammarForTab(tab), head = g && g.json.expressionComment;
    if (head && !m.unmatched && (pos === m.b || pos === m.b + 1)) {
      var at = m.a ? text.lastIndexOf(head, m.a - 1) : -1;
      if (at !== -1 && text.slice(at, m.a).indexOf('\n') === -1) {
        var whole = findExpressionComment(tab, at);
        if (whole && whole.b === m.b) return whole;
      }
    }
    return m;
  }

  /* ================= Go to Definition ================= */

  // The name to look up, as {a, b}: the selection if it is one name, else the
  // |symbol| or word at the caret. Or null.
  function nameAtCaret(tab, g) {
    var ta = tab.textarea, text = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    if (a !== b) {
      while (a < b && /\s/.test(text.charAt(a))) a++;
      while (a < b && /\s/.test(text.charAt(b - 1))) b--;
      return a < b && (!/\s/.test(text.slice(a, b)) || /^\|[^|\n]*\|$/.test(text.slice(a, b))) ? { a: a, b: b } : null;
    }
    var bars = g.comments().bars && findQuotedExtent(tab, a);
    if (bars && !bars.unmatched && text.charAt(bars.a) === '|') return bars;
    if (g.json.nameScopes) { // names with blanks, as in [text][the name]
      var starts = lineStarts(text), found = scopedToken(tab, g, starts, a, g.json.nameScopes) || scopedToken(tab, g, starts, a - 1, g.json.nameScopes);
      if (found) return found;
    }
    var word = new RegExp(Search.wordClass(grammarAt(tab, a).wordChars(), true), 'u');
    while (a > 0 && word.test(text.charAt(a - 1))) a--;
    while (b < text.length && word.test(text.charAt(b))) b++;
    return a < b ? { a: a, b: b } : null;
  }

  // The token at offset pos if it has one of these scopes, as {a, b}, or null.
  function scopedToken(tab, g, starts, pos, scopes) {
    if (pos < 0 || tab.textarea.value.length > MAX_HIGHLIGHT_CHARS) return null;
    if (tab.hlText !== tab.textarea.value) rehighlight(tab, false);
    var line = lineAt(starts, pos), c = tab.lineCache[line];
    var t = c && g.tokenizeLine(c.text, c.stateIn).tokens.filter(function (t) {
      return t.start <= pos - starts[line] && pos - starts[line] < t.end && anyScopeIs(t.scope || '', scopes);
    })[0];
    return t ? { a: starts[line] + t.start, b: starts[line] + t.end } : null;
  }

  // The definition name of the grammar (definitionScopes) at offset pos, as
  // {a, b}. It can hold several names: (define-values (q r)
  function definitionToken(tab, g, starts, pos) {
    var line = lineAt(starts, pos), at = pos - starts[line];
    if (!tab.lineCache[line]) return null;
    var c = tab.lineCache[line];
    if (!c.defs) {
      c.defs = g.tokenizeLine(c.text, c.stateIn).tokens.filter(function (t) {
        return anyScopeIs(t.scope || '', g.json.definitionScopes);
      });
    }
    var found = c.defs.filter(function (t) { return t.start <= at && at < t.end; })[0];
    return found ? { a: starts[line] + found.start, b: starts[line] + found.end } : null;
  }

  // Where name is defined, in the order to go there: up from offset pos, the
  // nearest first, then those below. The one at pos itself is left out, and so
  // are those inside another function, which counts them in hidden. (With
  // globalDefinitions in the grammar, none is: in C, { A, B } defines B, too.)
  function findDefinitions(tab, g, name, pos) {
    var text = tab.textarea.value, word = new RegExp(Search.wordClass(g.wordChars(), true), 'u');
    var places = [], hidden = 0, at, starts = lineStarts(text), whole = !!g.json.nameScopes;
    if (g.json.ignoreCase && text.toLowerCase().length === text.length) { text = text.toLowerCase(); name = name.toLowerCase(); }
    for (at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
      if (at === pos || !whole && name.charAt(0) !== '|' &&
          (at && word.test(text.charAt(at - 1)) || word.test(text.charAt(at + name.length)))) continue;
      var token = definitionToken(tab, g, starts, at);
      if (token && (!whole || token.a === at && token.b === at + name.length)) places.push({ a: at, token: token, inside: [] });
    }
    if (!places.length) return { list: [], hidden: 0 };
    // the brackets around each of them, and where these end
    var real = realBracketsOf(tab), open = [], ends = new Map(), next = 0;
    for (var i = 0; i < text.length; i++) {
      if (next < places.length && places[next].a === i) places[next++].inside = open.slice();
      if (!real[i]) continue;
      if (OPEN[text[i]]) open.push(i);
      else if (open.length && OPEN[text[open[open.length - 1]]] === text[i]) ends.set(open.pop(), i);
    }
    var visible = places.filter(function (p) {
      var out = !g.json.globalDefinitions && p.inside.some(function (o) {
        if (o < pos && (!ends.has(o) || ends.get(o) >= pos)) return false; // pos is in there, too
        // does it define something else, as in (define (f or (define f?
        var line = text.slice(o, (text.indexOf('\n', o) + 1 || text.length + 1) - 1);
        var head = /^.\s*[^\s()\[\]{}"]+\s+[(\[{\s]*/.exec(line);
        var owner = head && definitionToken(tab, g, starts, o + head[0].length);
        return !!owner && owner.a !== p.token.a;
      });
      if (out) hidden++;
      return !out;
    }).map(function (p) { return p.a; });
    return { list: visible.filter(function (a) { return a < pos; }).reverse()
                          .concat(visible.filter(function (a) { return a > pos; })), hidden: hidden };
  }

  // Go > Go to Definition. Pressed again right there, it goes on to the next
  // one, and after the last one back to where it all began.
  function goToDefinition(tab) {
    var g = grammarForTab(tab), ta = tab.textarea, text = ta.value, tour = tab.definitions;
    if (!g || !g.json.definitionScopes) { tell('Definitions are not known in this language'); return; }
    var go = function () {
      var at = tour.list[tour.next++];
      ta.focus();
      ta.setSelectionRange(at, at + tour.name.length);
      scrollCaretIntoView(tab);
      updateStatus();
    };
    if (tour && tour.text === text && ta.selectionStart === tour.list[tour.next - 1] &&
        ta.selectionEnd === ta.selectionStart + tour.name.length) {
      if (tour.next < tour.list.length) { go(); return; }
      tab.definitions = null;
      ta.focus();
      ta.setSelectionRange(tour.start, tour.end, tour.direction);
      ta.scrollTop = tour.top;
      ta.scrollLeft = tour.left;
      updateStatus();
      tell('No other definition of ' + tour.name + ' — back where you started', 1200);
      return;
    }
    tab.definitions = null;
    var at = nameAtCaret(tab, g);
    if (!at) { tell('No name at the caret'); return; }
    if (tab.hlText !== null && tab.hlText !== text) rehighlight(tab, false);
    if (tab.hlText !== text) { tell('This text is too large for colors, which tell the definitions'); return; }
    var name = text.slice(at.a, at.b), found = findDefinitions(tab, g, name, at.a);
    if (!found.list.length) {
      tell(definitionToken(tab, g, lineStarts(text), at.a) ? 'No other definition of ' + name
         : found.hidden ? name + ' is defined only inside other functions'
         : 'No definition of ' + name + ' in this file');
      return;
    }
    tour = tab.definitions = { text: text, name: name, list: found.list, next: 0, start: ta.selectionStart, end: ta.selectionEnd,
                               direction: ta.selectionDirection, top: ta.scrollTop, left: ta.scrollLeft };
    go();
  }

  function currentBracketMatch(tab) {
    var ta = tab.textarea;
    if (ta.selectionStart !== ta.selectionEnd) return null;
    return findBracketMatch(tab, ta.selectionStart);
  }

  function updateBracketMatch(tab) {
    if (tab.drawDue) return; // follows with the colors
    if (tab.hlText === null) return; // no coloring, nowhere to show it
    var m = currentBracketMatch(tab);
    var old = tab.bracketMatch;
    var same = (!old && !m) || (old && m && old.a === m.a && old.b === m.b &&
                                !!old.unmatched === !!m.unmatched);
    if (same) return;
    if (tab.hlText !== tab.textarea.value) { // edited: the lines must catch up first
      rehighlight(tab, false);
      return;
    }
    tab.bracketMatch = m;
    clearBracketMarks(tab);
    paintBracketMarks(tab);
  }

  // Is the mouse on the character at offset pos? Looked up in the colored copy
  // of the text, which lies exactly under the text field.
  function mouseIsOn(tab, e, pos) {
    var text = tab.textarea.value;
    if (pos < 0 || tab.hlText !== text || /\s/.test(text.charAt(pos))) return false;
    var starts = lineStarts(text), line = lineAt(starts, pos), left = pos - starts[line];
    var row = tab.rows[line], node;
    var walk = row && document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    while (walk && (node = walk.nextNode()) && left >= node.length) left -= node.length;
    if (!node) return false;
    var range = document.createRange();
    range.setStart(node, left);
    range.setEnd(node, left + 1);
    var box = range.getBoundingClientRect();
    return e.clientX >= box.left && e.clientX < box.right && e.clientY >= box.top && e.clientY < box.bottom;
  }

  // Language-sensitive double-click. Plain Text keeps the native word
  // selection. In grammar mode: double-clicking a marker of a block comment
  // selects all of that comment, and so does #; or the bracket that ends its
  // expression; double-clicking another bracket selects through its
  // matching bracket (like Ctrl+Shift+]); double-clicking an "atom" (symbol,
  // number, boolean, character literal...) selects the whole token that the
  // grammar's own tokenizer produces for it — the atomic scope prefixes are
  // declared by the grammar file (atomScopes in scheme.json), not hard-wired.
  function onEditorDblClick(tab, e) {
    var g = grammarForTab(tab);
    if (!g) return; // plain text mode: nothing to do
    var ta = tab.textarea;
    var val = ta.value;
    var s = ta.selectionStart, en = ta.selectionEnd;
    // On the right half of a character, the browser takes what follows it.
    if (mouseIsOn(tab, e, s - 1)) { s--; en = s + 1; }
    while (en > s + 1 && /[ \t]/.test(val.charAt(en - 1))) en--; // Windows adds the spaces behind it
    var isBr = function (c) {
      return c === '(' || c === ')' || c === '[' || c === ']' || c === '{' || c === '}';
    };
    // --- double-click on a marker of a block comment: select all of it ---
    if (blockCommentsIn(g).some(function (k) {
      return [k.begin, k.end].some(function (mark) {
        for (var o = 0; o < mark.length; o++) if (s >= o && val.startsWith(mark, s - o)) return true;
        return false;
      });
    })) {
      var bc = findBlockComment(tab, s);
      if (bc && !bc.unmatched && (s < bc.a + bc.begin || s >= bc.b - bc.end)) {
        ta.setSelectionRange(bc.a, bc.b);
        updateStatus();
      }
      if (bc) return; // otherwise the browser's selection stays
    }
    // --- double-click on #; or a bracket: select the range through its match ---
    var bp = -1;
    if (en === s + 1 && isBr(val.charAt(s))) bp = s;            // browser picked the bracket char
    else if (en === s && isBr(val.charAt(s))) bp = s;          // empty selection on a bracket
    else if (en === s && s > 0 && isBr(val.charAt(s - 1))) bp = s - 1;
    else if (findExpressionComment(tab, s) || findExpressionComment(tab, s - 1)) bp = s;
    else if (en <= s + 1 && val.charAt(s) === ':' && findBlock(tab, s)) bp = s; // a block of Python
    if (bp >= 0) {
      var m = findMatch(tab, bp);
      if (m) { // a real bracket
        if (!m.unmatched && m.b != null) {
          var lo = Math.min(m.a, m.b), hi = Math.max(m.a, m.b);
          ta.setSelectionRange(lo, hi + 1);
          updateStatus();
          updateBracketMatch(tab);
        }
        return; // matched selection done, or unmatched → native selection stays
      }
      // not a real bracket (inside a string, |pipe symbol|, comment or
      // character literal): fall through to the literal/atom handling below
    }
    // --- double-click on a string quote or vertical bar: select the whole
    // string literal or |pipe-quoted symbol| ---
    var qch = val.charAt(s);
    if ((en === s + 1 || en === s) && (qch === '"' || qch === '|')) {
      var sm = findQuotedExtent(tab, s);
      if (sm) {
        if (!sm.unmatched) {
          ta.setSelectionRange(sm.a, sm.b);
          updateStatus();
        }
        return; // unmatched/in-comment quote: keep the browser's selection
      }
    }
    // --- double-click on an atom: extend to the whole atomic token ---
    var atomScopes = g.json.atomScopes;
    if (!atomScopes) return;
    var lineStart = s === 0 ? 0 : val.lastIndexOf('\n', s - 1) + 1;
    var lineEnd = val.indexOf('\n', en);
    if (lineEnd === -1) lineEnd = val.length;
    if (en > lineEnd) return; // multi-line selection: not a plain double-click
    var line = val.slice(lineStart, lineEnd);
    var lineIdx = (val.slice(0, lineStart).match(/\n/g) || []).length;
    var st = (tab.lineCache && tab.lineCache[lineIdx] && tab.lineCache[lineIdx].stateIn) || EMPTY_STATE;
    var r;
    try { r = g.tokenizeLine(line, st); } catch (e) { return; }
    var relS = s - lineStart, relE = en - lineStart;
    if (relE === relS) relE = relS + 1; // probe the character right of the caret
    for (var i = 0; i < r.tokens.length; i++) {
      var t = r.tokens[i];
      if (t.end <= relS || t.start >= relE) continue; // no overlap with the click
      var sc = t.scope || '';
      for (var k = 0; k < atomScopes.length; k++) {
        if (sc === atomScopes[k] || sc.indexOf(atomScopes[k] + '.') === 0) {
          var atomSel = { a: lineStart + t.start, b: lineStart + t.end };
          if (sc.indexOf('variable.other.pipequoted') === 0) {
            // vertical bars are double quotes for symbols: select the whole
            // |...| including its delimiters (also across lines)
            var qm = findQuotedExtent(tab, s);
            if (qm && !qm.unmatched) atomSel = qm;
          }
          ta.setSelectionRange(atomSel.a, atomSel.b);
          updateStatus();
          return;
        }
      }
    }
    // whitespace, string interior, comment... keep the native selection
  }

  /* ================= string selection (colorizer-driven) ================= */
  // TextMate standard scope prefixes the colorizer emits for string
  // delimiters, and the same for |pipe-quoted symbols| (vertical bars serve
  // as double quotes for symbols). Whether something IS a string or a pipe
  // symbol is decided by the grammar's own tokenizer — quotes in comments,
  // #\" character literals and escaped quotes inside strings never produce
  // these tokens.
  var STR_BEGIN = 'punctuation.definition.string.begin';
  var STR_END = 'punctuation.definition.string.end';
  var PIPE_BEGIN = 'punctuation.definition.symbol.begin';
  var PIPE_END = 'punctuation.definition.symbol.end';
  function anyScopeIs(sc, prefixes) {
    for (var i = 0; i < prefixes.length; i++) {
      if (scopeIs(sc, prefixes[i])) return true;
    }
    return false;
  }

  function scopeIs(sc, prefix) {
    return sc === prefix || sc.indexOf(prefix + '.') === 0;
  }

  // Extent of the string literal or |pipe-quoted symbol| the colorizer places
  // at/around offset pos. Returns {a, b} with [a, b) covering the whole
  // literal including both quotes/bars, {a, unmatched: true} when the start is
  // detected but the colorizer finds no closing quote, or null when pos is not
  // on/in one. Tokenized line by line, so multiline literals and escaped
  // quotes behave exactly as colored.
  function findQuotedExtent(tab, pos) {
    var g = grammarForTab(tab);
    if (!g) return null;
    var val = tab.textarea.value;
    if (pos < 0 || pos >= val.length) return null;
    var lines = val.split('\n');
    var n = lines.length;
    var lineIdx = 0, lineStart = 0, i;
    for (i = 0; i < pos; i++) if (val.charAt(i) === '\n') { lineIdx++; lineStart = i + 1; }
    var col = pos - lineStart;
    // tokenize lines 0..lineIdx, remembering tokens and absolute line offsets
    var infos = new Array(lineIdx + 1);
    var state = EMPTY_STATE, stateInCur = EMPTY_STATE;
    var off = 0;
    // the highlight layer, if up to date, knows the state at each line
    var cache = tab.hlText === val && tab.hlGrammar === g ? tab.lineCache : null;
    if (cache) { state = cache[lineIdx].stateIn; off = lineStart; }
    for (i = cache ? lineIdx : 0; i <= lineIdx; i++) {
      var r = g.tokenizeLine(lines[i], state);
      infos[i] = { off: off, tokens: r.tokens };
      if (i === lineIdx) stateInCur = state;
      state = r.state;
      off += lines[i].length + 1;
    }
    // token under pos
    var cur = infos[lineIdx];
    var tok = null, t;
    for (t = 0; t < cur.tokens.length; t++) {
      if (cur.tokens[t].start <= col && col < cur.tokens[t].end) { tok = cur.tokens[t]; break; }
    }
    if (!tok) return null;
    var sc = tok.scope || '';
    var kind = anyScopeIs(sc, [STR_BEGIN, PIPE_BEGIN]) ? 'begin'
             : anyScopeIs(sc, [STR_END, PIPE_END]) ? 'end' : null;
    if (!kind) {
      // Not a delimiter token: inside the literal if the colorizer's tokenizer
      // state at pos is a string or a pipe symbol (covers content and escapes).
      var marks = [], rules = Highlight.frames(stateInCur).map(function (f) { return f.rule; });
      g.tokenizeLine(lines[lineIdx], stateInCur, marks);
      marks.forEach(function (m) {
        if (m.end > col) return;
        if (m.open) rules.push(m.rule); else rules.pop();
      });
      var rn = rules.length && rules[rules.length - 1].name || '';
      if (rn.indexOf('string.') === 0 || rn.indexOf('variable.other.pipequoted') === 0) kind = 'content';
    }
    if (!kind) return null;
    // ---- locate the opening quote / vertical bar ----
    var aTok = null, aLine = -1;
    if (kind === 'begin') { aTok = tok; aLine = lineIdx; }
    else {
      for (i = lineIdx; i >= 0 && aLine < 0; i--) {
        if (!infos[i]) infos[i] = { off: lineStarts(val)[i], tokens: g.tokenizeLine(lines[i], cache[i].stateIn).tokens };
        var btoks = infos[i].tokens;
        var limit = (i === lineIdx) ? col : lines[i].length + 1;
        for (t = btoks.length - 1; t >= 0; t--) {
          if (btoks[t].end <= limit && anyScopeIs(btoks[t].scope || '', [STR_BEGIN, PIPE_BEGIN])) {
            aTok = btoks[t]; aLine = i; break;
          }
        }
      }
    }
    if (!aTok) return null;
    var a = infos[aLine].off + aTok.start;
    // ---- locate the closing quote / vertical bar ----
    var bTok = null, bLine = -1;
    if (kind === 'end') { bTok = tok; bLine = lineIdx; }
    else {
      var startCol = (kind === 'begin') ? aTok.end : col;
      var toks2 = cur.tokens;
      for (t = 0; t < toks2.length; t++) {
        if (toks2[t].start >= startCol && anyScopeIs(toks2[t].scope || '', [STR_END, PIPE_END])) {
          bTok = toks2[t]; bLine = lineIdx; break;
        }
      }
      if (!bTok) { // continue on following lines, carrying the tokenizer state
        var fwState = state, fwOff = off;
        for (i = lineIdx + 1; i < n && !bTok; i++) {
          var r2 = g.tokenizeLine(lines[i], fwState);
          fwState = r2.state;
          for (t = 0; t < r2.tokens.length; t++) {
            // another one starts: this one had no end in its line
            if (anyScopeIs(r2.tokens[t].scope || '', [STR_BEGIN, PIPE_BEGIN])) return { a: a, unmatched: true };
            if (anyScopeIs(r2.tokens[t].scope || '', [STR_END, PIPE_END])) {
              bTok = r2.tokens[t]; bLine = i; infos[i] = { off: fwOff, tokens: r2.tokens }; break;
            }
          }
          fwOff += lines[i].length + 1;
        }
      }
    }
    if (!bTok) return { a: a, unmatched: true };
    return { a: a, b: infos[bLine].off + bTok.end };
  }

  // The kinds of block comments of a language and of those that can be in it.
  function blockCommentsIn(g) {
    var hosts = g.allRules().some(function (r) { return r.embed || (r.patterns || []).some(function (p) { return p.embed; }); });
    return hosts ? registry.grammars.reduce(function (all, other) { return all.concat(other.blockComments()); }, []) : g.blockComments();
  }

  // The innermost block comment around offset pos, markers included, just as
  // the colorizer sees it: {a, b} like findQuotedExtent(), with the lengths of
  // its markers {begin, end}; {a, begin, unmatched: true} without an end marker.
  // Only comments of its own kind nest in it, brackets and quotes do not count.
  function findBlockComment(tab, pos) {
    var g = grammarForTab(tab), text = tab.textarea.value;
    var kinds = g ? blockCommentsIn(g).filter(function (k) { return text.indexOf(k.begin) !== -1; }) : [];
    if (!kinds.length || pos < 0 || pos >= text.length) return null;
    var isBlock = function (x) { return kinds.some(function (k) { return k.rule === x.rule; }); };
    var starts = lineStarts(text), at = lineAt(starts, pos), i = 0, state = EMPTY_STATE;
    if (tab.hlText === text && tab.hlGrammar === g) { // else from the first line
      for (i = at; Highlight.frames(tab.lineCache[i].stateIn).some(isBlock); i--);
      state = tab.lineCache[i].stateIn;
    }
    var open = []; // comments not closed yet, the innermost last
    for (; i < starts.length; i++) {
      var marks = [];
      state = g.tokenizeLine(text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] - 1 : text.length), state, marks).state;
      for (var m = 0; m < marks.length; m++) {
        if (!isBlock(marks[m])) continue;
        var from = starts[i] + marks[m].start, to = starts[i] + marks[m].end;
        if (marks[m].open) { open.push({ a: from, begin: to - from }); continue; }
        var c = open.pop();
        if (c && c.a <= pos && pos < to) return { a: c.a, b: to, begin: c.begin, end: to - from };
      }
      if (i >= at && !open.some(function (o) { return o.a <= pos; })) return null;
    }
    open = open.filter(function (o) { return o.a <= pos; });
    return open.length ? { a: open[open.length - 1].a, begin: open[open.length - 1].begin, unmatched: true } : null;
  }

  // The string, |symbol| or block comment that the caret at pos is in, or at
  // whose end it is. Right after a nested comment it is that one, not the one
  // around it, unless another marker follows: the same as for brackets.
  function findEnclosing(tab, pos) {
    var at = findBlockComment(tab, pos), before = pos > 0 ? findBlockComment(tab, pos - 1) : null;
    var onMarker = at && (pos < at.a + at.begin || pos >= at.b - at.end);
    if (before && before.b === pos && !onMarker) return before;
    return at || findQuotedExtent(tab, pos) || before ||
           (pos > 0 ? findQuotedExtent(tab, pos - 1) : null);
  }

  // The pair of delimiters at the caret for both commands: { from, to } is all of
  // it, { target } where jumping goes, or { problem } why there is none. Brackets
  // beside the caret come first, as they are highlighted, then the string,
  // |symbol| or block comment around it, then a block without brackets.
  function delimitersAt(tab, pos) {
    var m = findMatch(tab, pos), paired = m && !m.unmatched && m.b != null;
    var q = paired && !m.block ? null : findEnclosing(tab, pos);
    if (q && !q.unmatched) {
      var close = q.b - (q.end || 1); // the closing quote, bar or marker
      return { from: q.a, to: q.b, target: pos >= close ? q.a : close };
    }
    if (paired) { // from the opening side to the closing one, and vice versa
      return { from: Math.min(m.a, m.b), to: Math.max(m.a, m.b) + 1,
               target: m.block ? (pos === m.b + 1 ? m.a : m.b + 1) : pos <= m.a + (m.head || 1) ? m.b : m.a };
    }
    return { problem: m ? 'No matching bracket' : !q ? 'No bracket, string or comment at the caret'
      : q.begin ? 'Block comment has no end marker' : 'String has no closing quote' };
  }

  // Scroll the caret of a tab (or offset pos) into view: setSelectionRange
  // alone does not.
  function columnWidth(tab) {
    var probe = document.createElement('span'); // monospace: measure one column
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;' +
      'font-family:var(--editor-font);font-size:var(--editor-font-size)';
    probe.textContent = new Array(101).join('0');
    tab.wrapEl.appendChild(probe);
    var cw = probe.getBoundingClientRect().width / 100;
    probe.remove();
    return cw;
  }

  function scrollCaretIntoView(tab, pos) {
    var ta = tab.textarea;
    var before = ta.value.slice(0, pos === undefined ? ta.selectionStart : pos);
    var lineStart = before.lastIndexOf('\n') + 1;
    var lineIdx = (before.match(/\n/g) || []).length;
    var lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 18;
    var y = lineIdx * lineHeight;
    var row = settings.wordWrap ? tab.rows[lineIdx] : null;
    if (row && row.offsetHeight > 0) {
      // wrapped lines span several rows: measured top + share of the line
      var lineLen = ta.value.indexOf('\n', lineStart);
      lineLen = (lineLen === -1 ? ta.value.length : lineLen) - lineStart;
      var part = lineLen ? (before.length - lineStart) / lineLen : 0;
      y = rowTop(row) + Math.floor(part * (row.offsetHeight - lineHeight) / lineHeight) * lineHeight;
    }
    if (y < ta.scrollTop + lineHeight) ta.scrollTop = Math.max(0, y - lineHeight);
    else if (y > ta.scrollTop + ta.clientHeight - 2 * lineHeight) ta.scrollTop = y - ta.clientHeight + 2 * lineHeight;
    if (settings.wordWrap) return;
    var cw = columnWidth(tab), cols = 0;
    for (var i = lineStart; i < before.length; i++) cols += before.charAt(i) === '\t' ? settings.tabSize - cols % settings.tabSize : 1;
    var x = cols * cw;
    if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - 4 * cw) {
      ta.scrollLeft = x < ta.clientWidth - 4 * cw ? 0 : x - ta.clientWidth / 2;
    }
  }

  // Ctrl+]: jump (without selecting) to the other delimiter of the pair at the
  // caret. Pressed again it returns to the exact position the jump started from.
  function jumpToMatching(tab) {
    var ta = tab.textarea, pos = ta.selectionStart, back = tab.jumpBack;
    if (back && pos === ta.selectionEnd && pos === back.to) {
      tab.jumpBack = null;
      ta.setSelectionRange(back.fromStart, back.fromEnd);
    } else {
      var found = delimitersAt(tab, pos);
      if (found.problem) { tell(found.problem); return; }
      tab.jumpBack = { fromStart: pos, fromEnd: ta.selectionEnd, to: found.target };
      ta.setSelectionRange(found.target, found.target);
    }
    ta.focus();
    scrollCaretIntoView(tab);
    updateStatus();
  }

  // Ctrl+Shift+]: select from one delimiter to the other, both included.
  function selectToMatching(tab) {
    var found = delimitersAt(tab, tab.textarea.selectionStart);
    if (found.problem) { tell(found.problem); return; }
    tab.textarea.focus();
    tab.textarea.setSelectionRange(found.from, found.to);
    updateStatus();
  }

  /* Render [s, e) of a line, splitting at bracket-mark boundaries. */
  function segmentHtml(line, s, e, scope, marks) {
    var out = '';
    var bounds = [s, e];
    for (var k = 0; k < marks.length; k++) {
      var m = marks[k];
      if (m.start > s && m.start < e) bounds.push(m.start);
      if (m.end > s && m.end < e) bounds.push(m.end);
    }
    bounds.sort(function (a, b) { return a - b; });
    for (var b = 0; b < bounds.length - 1; b++) {
      var bs = bounds[b], be = bounds[b + 1];
      if (be <= bs) continue;
      var cls = Highlight.scopeClasses(scope);
      for (var k2 = 0; k2 < marks.length; k2++) {
        if (marks[k2].start <= bs && marks[k2].end >= be) cls = cls.concat([marks[k2].cls]);
      }
      var txt = Highlight.escapeHtml(line.slice(bs, be));
      out += cls.length ? '<span class="' + cls.join(' ') + '">' + txt + '</span>' : txt;
    }
    return out;
  }

  function renderTokensHtml(line, tokens, marks) {
    var html = '';
    marks = marks || [];
    var pos = 0;
    for (var j = 0; j < tokens.length; j++) {
      var t = tokens[j];
      if (t.start > pos) html += segmentHtml(line, pos, t.start, '', marks);
      html += segmentHtml(line, t.start, t.end, t.scope, marks);
      pos = t.end;
    }
    if (pos < line.length) html += segmentHtml(line, pos, line.length, '', marks);
    return html;
  }

  function clearBracketMarks(tab) {
    tab.markedLines.forEach(function (c) { c.el.innerHTML = c.html || ' '; });
    tab.markedLines = [];
  }

  // Show tab.bracketMatch by redrawing just the one or two lines it is on.
  // The highlight layer must be up to date and free of marks.
  function paintBracketMarks(tab) {
    var bm = tab.bracketMatch;
    if (!bm) return;
    var starts = lineStarts(tab.hlText);
    var grammar = tab.hlGrammar;
    var marksByLine = {};
    var add = function (off, cls) {
      var ln = lineAt(starts, off);
      (marksByLine[ln] = marksByLine[ln] || []).push(
        { start: off - starts[ln], end: off - starts[ln] + 1, cls: cls });
    };
    add(bm.a, bm.unmatched ? 'bracket-unmatched' : 'bracket-match');
    if (!bm.unmatched) add(bm.b, 'bracket-match');
    Object.keys(marksByLine).forEach(function (ln) {
      var c = tab.lineCache[ln];
      var tokens = grammar.tokenizeLine(c.text, c.stateIn).tokens;
      c.el.innerHTML = renderTokensHtml(c.text, tokens, marksByLine[ln]) || ' ';
      tab.markedLines.push(c);
    });
  }

  // Bring the highlight layer up to date with the text. Only lines that
  // changed are tokenized and redrawn, unless force is set. typing: this follows
  // a key, and what is not needed for showing the text waits for a pause.
  function rehighlight(tab, force, typing) {
    tab.drawDue = null;
    checkPreview(tab);
    var text = tab.textarea.value;
    var grammar = grammarForTab(tab);
    var plain = !grammar || text.length > MAX_HIGHLIGHT_CHARS;
    tab.wrapEl.classList.toggle('plain', plain);
    if (!grammar) tab.hlDisabled = false;
    else tab.hlDisabled = text.length > MAX_HIGHLIGHT_CHARS;
    if (plain) {
      tab.lineCache = [];
      tab.markedLines = [];
      tab.bracketMatch = null;
      tab.hlText = null;
      renderPlainRows(tab, text);
      if (!typing) syncScrollPad(tab);
      updateGutter(tab);
      drawSigns(tab);
      if (typing) finishLater(tab); else refreshReference(tab);
      showStatus(typing);
      return;
    }
    if (tab.hlText === null || tab.hlGrammar !== grammar) force = true;
    clearBracketMarks(tab);
    if (force || tab.hlText !== text) {
      updateLines(tab, grammar, text.split('\n'), force ? [] : tab.lineCache);
      tab.hlText = text;
      tab.hlGrammar = grammar;
    }
    tab.bracketMatch = currentBracketMatch(tab);
    paintBracketMarks(tab);
    // measuring makes the browser lay out everything at once; but with word wrap
    // the width of the scroll bar decides where the lines wrap
    if (!typing || settings.wordWrap) syncScrollPad(tab);
    if (!typing) syncScroll(tab);
    updateGutter(tab);
    drawSigns(tab);
    if (typing) { finishLater(tab); leaveOutFar(tab); } else refreshReference(tab);
    showStatus(typing);
    if (tab !== activeTab && activeTab) updateBracketMatch(activeTab);
  }

  // The text has changed: draw it with the next picture of the screen. Several
  // keys can share one. The timer is for windows that are not drawn just now.
  function drawSoon(tab) {
    if (tab.drawDue) return;
    var draw = tab.drawDue = function () {
      if (tab.drawDue !== draw) return; // done meanwhile
      clearTimeout(tab.hlTimer);
      rehighlight(tab, false, true);
    };
    requestAnimationFrame(draw);
    clearTimeout(tab.hlTimer);
    tab.hlTimer = setTimeout(draw, 100);
  }

  // What rehighlight() has left out, once no key has come for a moment.
  function finishLater(tab) {
    clearTimeout(tab.laterTimer);
    tab.laterTimer = setTimeout(function () {
      syncScrollPad(tab);
      refreshReference(tab);
      if (tab === activeTab) updateStatus();
    }, LATER_MS);
  }

  /* The lines of the colored text are in blocks (div.b). Each has a fixed height
     without word wrap, so that the browser need not look at the lines of the
     other blocks when a line changes, neither for the layout nor for painting. */

  // Where a line is in the colored text: its block may count as the place that
  // offsetTop is measured from.
  function rowTop(row) {
    return row.offsetTop + (row.offsetParent === row.parentNode ? row.parentNode.offsetTop : 0);
  }

  function blockHeight(n) { return 'calc(' + n + ' * var(--editor-line-height))'; }

  function rowsHtml(n, html) {
    var out = '';
    for (var k = 0; k < n; k++) {
      if (k % BLOCK_LINES === 0) out += (k ? '</div>' : '') + '<div class="b" style="height: ' + blockHeight(Math.min(BLOCK_LINES, n - k)) + ';">';
      out += '<div class="l">' + (html(k) || ' ') + '</div>';
    }
    return out + '</div>';
  }

  // After lines came or went: remove an empty block, divide a long one.
  function fitBlock(block) {
    var n = block.children.length;
    if (!n) { block.remove(); return; }
    while (n > 2 * BLOCK_LINES) {
      var more = document.createElement('div');
      more.className = 'b';
      for (var k = 0; k < BLOCK_LINES; k++) more.insertBefore(block.lastChild, more.firstChild);
      more.style.height = blockHeight(BLOCK_LINES);
      block.parentNode.insertBefore(more, block.nextSibling);
      n -= BLOCK_LINES;
    }
    block.style.height = blockHeight(n);
  }

  // The colored text is one tall picture for the browser, which it records again
  // with each key. So blocks far from the window are left out of it, from the
  // first key until a pause, or until the text is scrolled some way. With word
  // wrap they keep the heights they had: tab.far.heights has those of their lines.
  var FAR_PX = 4000, FAR_SCROLL_PX = 1000, FAR_MS = 1000;

  function leaveOutFar(tab) {
    var heights = settings.wordWrap ? tab.rowHeights : null;
    // (the matches and signs need the places of the lines)
    if (tab !== activeTab || settings.wordWrap && (!heights || findState.visible || settings.showWhiteSpace || settings.showNonAscii)) return;
    clearTimeout(tab.farTimer);
    tab.farTimer = setTimeout(function () { bringBackFar(tab); }, FAR_MS);
    if (tab.far) return;
    var top = tab.scrollTop || 0, y = 0, line = 0, lh = lineHeightPx();
    tab.far = { top: top, blocks: [], heights: heights ? new Map() : null };
    for (var b = tab.codeEl.firstChild; b; b = b.nextSibling) {
      var n = b.childNodes.length, own = heights ? heights.slice(line, line + n) : null;
      var end = y + (own ? own.reduce(function (sum, h) { return sum + h; }, 0) : n * lh);
      if (end < top - FAR_PX || y > top + window.innerHeight + FAR_PX) {
        tab.far.blocks.push(b);
        if (own) { tab.far.heights.set(b, own); b.style.containIntrinsicSize = 'none ' + (end - y) + 'px'; }
      }
      y = end;
      line += n;
    }
    tab.far.blocks.forEach(function (b) { b.classList.add('far'); });
  }

  function bringBackFar(tab) {
    if (!tab.far) return;
    clearTimeout(tab.farTimer);
    tab.far.blocks.forEach(function (b) { b.classList.remove('far'); });
    tab.far = null;
  }

  // Replace the entries `old` (what the layer shows; [] = redraw everything)
  // by entries for `lines`: {text, stateIn, stateOut, html, el}.
  function updateLines(tab, grammar, lines, old) {
    var n = lines.length, shift = n - old.length;
    var max = Math.min(n, old.length);
    var head = 0, tail = 0; // unchanged lines at both ends
    while (head < max && old[head].text === lines[head]) head++;
    while (tail < max - head && old[old.length - 1 - tail].text === lines[n - 1 - tail]) tail++;
    var state = head ? old[head - 1].stateOut : EMPTY_STATE;
    var fresh = [], i = head;
    for (; i < n; i++) {
      // the old entry for this line, where the two can be told to correspond
      var c = i >= n - tail ? old[i - shift] : (shift === 0 ? old[i] : null);
      if (c && c.text === lines[i] && stateEq(c.stateIn, state)) {
        if (i >= n - tail) break; // from here on nothing differs
      } else {
        var r = grammar.tokenizeLine(lines[i], state);
        c = { text: lines[i], stateIn: state, stateOut: r.state,
              html: renderTokensHtml(lines[i], r.tokens), brackets: Highlight.brackets(r.tokens), el: null };
      }
      fresh.push(c);
      state = c.stateOut;
    }
    var gone = old.slice(head, i - shift);
    var cache = old.slice(0, head).concat(fresh, old.slice(i - shift));
    tab.lineCache = cache;

    if (!old.length || fresh.length > 1000 && fresh.length > n / 2) { // one go is faster
      tab.codeEl.innerHTML = rowsHtml(n, function (k) { return cache[k].html; });
      for (var q = 0, b = tab.codeEl.firstChild; b; b = b.nextSibling) {
        for (var el = b.firstChild; el; el = el.nextSibling) cache[q++].el = el;
      }
      return;
    }
    var next = i < n ? cache[i].el : null; // the first line after the changed ones
    var into = next ? next.parentNode : tab.codeEl.lastChild, touched = [];
    if (tab.far && (into.classList.contains('far') || gone.some(function (c) { return c.el.parentNode.classList.contains('far'); }))) bringBackFar(tab);
    for (var j = 0; j < fresh.length; j++) {
      if (fresh[j].el) continue; // unchanged line between changed ones
      if (j < gone.length) {
        fresh[j].el = gone[j].el;
      } else {
        fresh[j].el = document.createElement('div');
        fresh[j].el.className = 'l';
        into.insertBefore(fresh[j].el, next);
        if (!touched.length) touched.push(into);
      }
      fresh[j].el.innerHTML = fresh[j].html || ' ';
    }
    for (var g = fresh.length; g < gone.length; g++) {
      var from = gone[g].el.parentNode;
      if (touched.indexOf(from) === -1) touched.push(from);
      gone[g].el.remove();
    }
    touched.forEach(fitBlock);
  }

  // Without coloring the textarea paints the text itself, but in word-wrap
  // mode the line numbers still need the row heights: keep an invisible copy
  // of the lines in the highlight layer (see .plain.wrap in style.css).
  function renderPlainRows(tab, text) {
    var html = '';
    if (settings.wordWrap && text.length <= MAX_HIGHLIGHT_CHARS) {
      var lines = text.split('\n');
      html = rowsHtml(lines.length, function (i) { return Highlight.escapeHtml(lines[i]); });
    }
    if (html || tab.codeEl.firstChild) tab.codeEl.innerHTML = html;
  }

  function updateGutter(tab) {
    var count = lineStarts(tab.textarea.value).length;
    // In word-wrap mode one logical line can span several visual rows, so the
    // gutter numbers must be laid out to the measured heights of the
    // highlight layer's rows (requires real layout; falls back to plain text
    // when heights are unavailable, e.g. under jsdom).
    var heights = null;
    if (settings.wordWrap) {
      var ldivs = tab.rows;
      if (count > 0 && ldivs.length === count && tab.codeEl.offsetHeight > 0) {
        heights = [];
        for (var b = tab.codeEl.firstChild; b; b = b.nextSibling) {
          var known = tab.far && tab.far.heights && tab.far.heights.get(b);
          if (known) { for (var i = 0; i < known.length; i++) heights.push(known[i]); continue; }
          for (var row = b.firstChild; row; row = row.nextSibling) heights.push(row.offsetHeight);
        }
      }
    }
    if (!heights) {
      if (count === tab.lineCount && !tab.rowHeights) return;
      tab.lineCount = count;
      tab.rowHeights = null;
      var s = '';
      for (var j = 1; j <= count; j++) s += j + '\n';
      tab.gutterRows.textContent = s;
    } else {
      var g = tab.gutterRows, had = tab.rowHeights || [];
      if (!tab.rowHeights) g.textContent = '';
      tab.lineCount = count;
      tab.rowHeights = heights;
      for (var k = 0, d = g.firstChild; k < count; k++) { // only what is different
        if (k >= had.length) {
          d = document.createElement('div');
          d.className = 'gl';
          d.textContent = String(k + 1);
          g.appendChild(d);
        }
        if (had[k] !== heights[k]) d.style.height = heights[k] + 'px';
        d = d.nextSibling;
      }
      while (g.childNodes.length > count) g.lastChild.remove();
    }
    syncScroll(tab);
  }

  // The colored text and the line numbers must move with the textarea. The
  // browser scrolls a textarea on its own thread, ahead of any script, so
  // copying the position from a scroll event leaves them trailing behind
  // the selection. Where CSS scroll-driven animations exist (Chrome and
  // Edge 116+), style.css ties them to the scroll position without any
  // script; the copying below is the fallback for other browsers.
  var CSS_SCROLL_SYNC = !!(window.CSS && CSS.supports &&
    CSS.supports('animation-timeline', '--x') && CSS.supports('timeline-scope', '--x'));

  function syncScroll(tab) {
    if (CSS_SCROLL_SYNC) return;
    // moved, not scrolled: unlike the textarea these layers have no scrollbars,
    // so they could not scroll quite as far
    var x = -tab.textarea.scrollLeft, y = -tab.textarea.scrollTop;
    tab.codeEl.style.transform = tab.marksRows.style.transform = tab.signsRows.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    tab.gutterRows.style.transform = 'translate(0,' + y + 'px)';
    tab.marginLine.style.transform = 'translate(' + x + 'px,0)';
    placeView(tab);
  }

  /* ================= the reference pane ================= */
  /* View > Reference Pane shows the text of the tab a second time, above the
     editor: to look at one part while writing another. It is for reading only,
     with its own scrolling. Text can be selected and copied there, but there is
     one caret and one selection for editing, those of the text field. Like in a
     large list, only the lines in view (and some more) exist as elements.
     tab.ref: { lines: the text shown, top: first line in view (a fraction, too),
                left, sel: see selectInReference(), from: the first line drawn, html: that of the lines drawn,
                height: in pixels, and the elements } */

  function lineHeightPx() { return Math.round(settings.fontSize * 1.35); }

  function toggleReference(tab) {
    if (tab.ref) closePane(tab); else switchPane(tab, openReference);
  }

  /* The part above the text shows one of two panes, the reference pane
     (tab.ref) or the preview (tab.preview). Both have an element `pane` with
     a `border` to drag at the bottom, and a `height`. */

  // Show this pane, in place of the other one if that is there.
  function switchPane(tab, open) {
    var other = tab.ref || tab.preview, top = tab.textarea.scrollTop;
    if (other) closePane(tab);
    open(tab, other ? other.height : Math.round(tab.el.clientHeight / 3));
    if (other) { tab.textarea.scrollTop = top; viewResized(tab); }
    if (tab.preview) tab.preview.ownTop = tab.textarea.scrollTop;
  }

  function addPane(tab, p) {
    p.border = document.createElement('div');
    p.border.className = 'ref-border';
    p.border.addEventListener('mousedown', function (e) { e.preventDefault(); });
    p.border.addEventListener('pointerdown', function (e) { resizePane(tab, e); });
    p.pane.appendChild(p.border);
    tab.el.style.setProperty('--ref-height', p.height + 'px');
    tab.el.insertBefore(p.pane, tab.el.firstChild);
    tab.el.classList.add('has-ref');
  }

  // The text below stays where it is on the screen.
  function paneAdded(tab, p) {
    tab.textarea.scrollTop += p.pane.offsetHeight;
    scrollCaretIntoView(tab);
    viewResized(tab);
    tab.textarea.focus({ preventScroll: true });
  }

  function closePane(tab) {
    var p = tab.ref || tab.preview;
    if (!p) return;
    var height = p.pane.offsetHeight, top = tab.textarea.scrollTop;
    if (tab.preview) tab.preview.page.close();
    p.pane.remove();
    tab.ref = tab.preview = null;
    tab.el.classList.remove('has-ref');
    tab.textarea.scrollTop = Math.max(0, top - height);
    viewResized(tab);
    if (tab === activeTab) tab.textarea.focus({ preventScroll: true });
  }

  function openReference(tab, height) {
    var make = function (name, parent, cls) {
      var el = document.createElement(name);
      el.className = cls;
      parent.appendChild(el);
      return el;
    };
    var ta = tab.textarea, view = linesInView(tab, lineStarts(ta.value).length);
    var ref = { lines: [], html: [], from: 0, left: 0, width: 0, lineHeight: 0,
                top: view ? Math.max(0, view.at(ta.scrollTop)) : 0,
                height: height };
    ref.pane = document.createElement('div');
    ref.pane.className = 'refpane';
    ref.scroll = make('div', ref.pane, 'ref-scroll');
    ref.scroll.tabIndex = -1;
    ref.size = make('div', ref.scroll, 'ref-size');
    ref.rows = make('div', ref.size, 'ref-rows');
    ref.numbers = make('div', ref.rows, 'ref-numbers');
    ref.boxes = make('div', ref.rows, 'ref-boxes');
    ref.text = make('div', ref.rows, 'ref-lines');
    var close = make('button', ref.pane, 'ref-close');
    close.type = 'button';
    close.textContent = '\u00D7';
    close.title = 'Close the reference pane';
    tab.ref = ref;
    addPane(tab, ref);

    ref.scroll.addEventListener('scroll', function () {
      if (tab !== activeTab) return;
      ref.top = ref.scroll.scrollTop / lineHeightPx();
      ref.left = ref.scroll.scrollLeft;
      drawReference(tab, false);
    });
    ref.scroll.addEventListener('mousedown', function (e) {
      // numbers and scrollbars leave the keyboard in the text
      var aside = e.target === ref.scroll || ref.numbers.contains(e.target);
      if (aside || !settings.selectionEmbellishment) e.preventDefault();
      if (!aside && !settings.selectionEmbellishment && e.button === 0) selectInReference(tab, e);
    });
    ref.scroll.addEventListener('click', function () { // selected text can be copied with Ctrl+C
      if (!referenceSelection(tab)) ta.focus({ preventScroll: true });
    });
    ref.scroll.addEventListener('dblclick', function (e) {
      if (ref.numbers.contains(e.target)) goToReferenceLine(tab, e.clientY);
    });
    ref.scroll.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !document.querySelector('.menu.open')) {
        e.preventDefault();
        e.stopPropagation();
        clearReferenceSelection(tab);
        ta.focus({ preventScroll: true });
      } else if (ref.sel && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey &&
                 (e.key.toLowerCase() === 'c' || e.code === 'KeyC' || e.key === 'Insert')) {
        e.preventDefault(); // the browser knows of no selection
        if (!e.repeat) copyText(referenceSelection(tab), 'Copied');
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault(); // it would select the menus and all else
      }
    });
    ref.scroll.addEventListener('copy', function (e) {
      var text = referenceSelection(tab);
      if (!text) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', text);
    });
    ref.scroll.addEventListener('contextmenu', function (e) {
      var text = referenceSelection(tab), y = e.clientY;
      showContextMenu(e, [
        { label: 'Copy', shortcut: 'Ctrl+C', disabled: !text, run: function () { copyText(text, 'Copied'); } },
        { label: 'Go to This Line', run: function () { goToReferenceLine(tab, y); } },
        null,
        { label: 'Close Reference Pane', run: function () { closePane(tab); } }
      ]);
    });
    close.addEventListener('mousedown', function (e) { e.preventDefault(); });
    close.addEventListener('click', function () { closePane(tab); });

    refreshReference(tab);
    paneAdded(tab, ref);
  }

  // The part of the text in view has become larger or smaller.
  function viewResized(tab) {
    syncScroll(tab);
    drawMarks(tab);
    drawSigns(tab);
  }

  function resizePane(tab, e) {
    if (e.button !== 0 || !e.isPrimary) return;
    var ref = tab.ref || tab.preview, border = ref.border, grip = e.clientY - ref.pane.getBoundingClientRect().bottom;
    var move = function (ev) {
      var area = tab.el.getBoundingClientRect();
      ref.height = Math.round(Math.max(3 * lineHeightPx(), Math.min(area.height - 100, ev.clientY - grip - area.top)));
      tab.el.style.setProperty('--ref-height', ref.height + 'px');
      if (tab.ref) drawReference(tab, false);
      viewResized(tab);
    };
    var ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'];
    var stop = function () {
      border.removeEventListener('pointermove', move);
      ENDS.forEach(function (n) { border.removeEventListener(n, stop); });
    };
    border.addEventListener('pointermove', move);
    ENDS.forEach(function (n) { border.addEventListener(n, stop); });
    try { border.setPointerCapture(e.pointerId); } catch (err) { /* released already */ }
  }

  // Several places changed at once: how far has line i moved, judging by it and
  // the `count` - 1 lines after it? undefined if it is not found.
  function nearestSame(old, lines, i, count) {
    for (var d = 0; d < 20000 && (i - d >= 0 || i + d < lines.length); d++) {
      for (var j = i - d; j <= i + d; j += 2 * d || 1) {
        for (var k = 0; k < count && j >= 0 && j < lines.length && old[i + k] === lines[j + k]; k++);
        if (k === count) return j - i;
      }
    }
  }

  // The text or its colors have changed. Lines added or removed above those in
  // view must not move them, so find out where the old and new text differ.
  function refreshReference(tab) {
    var ref = tab.ref;
    if (!ref) return;
    var old = ref.lines, lines = tab.textarea.value.split('\n');
    var shift = lines.length - old.length, first = Math.floor(ref.top), by = 0;
    if (old.length && (shift || old[first] !== lines[first])) {
      var max = Math.min(lines.length, old.length), head = 0, tail = 0;
      while (head < max && old[head] === lines[head]) head++;
      while (tail < max - head && old[old.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++;
      if (first >= old.length - tail) by = shift;
      else if (first >= head) by = nearestSame(old, lines, first, 3) || nearestSame(old, lines, first, 1) || 0;
      ref.top += by;
      ref.from += by;
    }
    if (ref.sel) { // it stays on its text, or goes if that has changed
      ref.sel.first.line += by;
      ref.sel.last.line += by;
      for (var i = ref.sel.first.line; i <= ref.sel.last.line; i++) {
        if (old[i - by] !== lines[i]) { ref.sel = null; break; }
      }
    }
    ref.lines = lines;
    layoutReference(tab);
  }

  // Put the pane where it should be: after a change of text, font or tab.
  function layoutReference(tab) {
    var ref = tab.ref;
    if (!ref || tab !== activeTab) return; // done when it is activated
    var height = lineHeightPx();
    if (ref.lineHeight !== height) { ref.width = 0; ref.size.style.minWidth = ''; }
    ref.lineHeight = height;
    ref.numbers.classList.toggle('hidden', !settings.lineNumbers);
    if (settings.selectionEmbellishment) ref.sel = null;
    ref.numbers.style.minWidth = String(ref.lines.length).length + 'ch';
    ref.size.style.height = ref.lines.length * height + 8 + 'px';
    var left = ref.left;
    ref.scroll.scrollTop = ref.top * height;
    drawReference(tab, true);
    ref.scroll.scrollLeft = left;
  }

  function referenceHtml(tab, i) {
    var c = tab.lineCache[i], text = tab.ref.lines[i];
    return c && c.text === text ? c.html : Highlight.escapeHtml(text);
  }

  // Draw the lines in view, unless they are there. always: look for changes.
  function drawReference(tab, always) {
    var ref = tab.ref, n = ref.lines.length, height = lineHeightPx();
    var first = Math.min(n - 1, Math.floor(ref.scroll.scrollTop / height));
    var rows = Math.ceil(ref.scroll.clientHeight / height) + 1;
    var last = Math.min(n, first + rows), end = ref.from + ref.html.length;
    if (!always && first >= ref.from && last <= end) return;
    var from = Math.max(0, first - rows), to = Math.min(n, last + rows);
    var sel = window.getSelection();
    if (!sel.isCollapsed && ref.text.contains(sel.anchorNode)) {
      // selected lines must stay, unless there are too many between
      var low = Math.max(0, Math.min(from, ref.from)), high = Math.min(n, Math.max(to, end));
      if (high - low <= 20000) { from = low; to = high; }
    }
    // keep the elements of the lines that were drawn already
    var kids = ref.text.children, i, el;
    while (ref.html.length && (ref.from < from || ref.from >= to)) { ref.html.shift(); kids[0].remove(); ref.from++; }
    while (ref.html.length && ref.from + ref.html.length > to) { ref.html.pop(); ref.text.lastChild.remove(); }
    if (!ref.html.length) ref.from = from;
    var before = ref.text.firstChild, added = [], start = ref.from, numbers = '';
    for (i = from; i < to; i++) {
      var html = referenceHtml(tab, i), k = i - from;
      if (i < start || i >= start + ref.html.length) {
        el = document.createElement('div');
        el.innerHTML = html;
        ref.text.insertBefore(el, i < start ? before : null);
        if (i < start) added.push(html); else ref.html.push(html);
      } else if (ref.html[i - start] !== html) {
        ref.html[i - start] = html;
        kids[k].innerHTML = html;
      }
      numbers += i + 1 + '\n';
    }
    ref.html = added.concat(ref.html);
    ref.from = from;
    ref.numbers.textContent = numbers;
    ref.rows.style.top = from * height + 'px';
    ref.rows.style.minHeight = from ? '' : ref.scroll.clientHeight + 'px';
    // lines out of view may be longer: do not take back room to the right
    ref.width = Math.max(ref.width, ref.rows.offsetWidth);
    if (ref.width > ref.scroll.clientWidth) ref.size.style.minWidth = ref.width + 'px';
    paintReferenceSelection(tab);
  }

  /* Browsers may open a menu of their own over selected text (the "mini menu"
     of Edge), and a page cannot forbid it. So while View > Selection
     Embellishment is off, the browser does not select in the pane: Sked does,
     and draws boxes behind the text. ref.sel: { first, last }, both { line, col },
     or null. With the setting on, the browser selects as usual. */

  // Where column col of a drawn row is on the screen.
  function referenceX(row, col) {
    var range = document.createRange(), walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), node;
    range.selectNodeContents(row);
    if (!row.firstChild) return row.getBoundingClientRect().left;
    if (!col) return range.getBoundingClientRect().left;
    while ((node = walk.nextNode()) && col > node.length) col -= node.length;
    if (node) range.setEnd(node, col);
    return range.getBoundingClientRect().right;
  }

  // The place in the text under a point, or the nearest one in view. col: the
  // nearest edge of a character; on: the character that is there.
  function referencePlace(tab, x, y) {
    var ref = tab.ref, box = ref.scroll.getBoundingClientRect(), height = lineHeightPx();
    y = Math.max(box.top, Math.min(box.top + ref.scroll.clientHeight - 1, y));
    var line = Math.floor((y - box.top + ref.scroll.scrollTop - 4) / height);
    line = Math.max(ref.from, Math.min(ref.from + ref.html.length - 1, line));
    var row = ref.text.children[line - ref.from], text = ref.lines[line];
    var lo = 0, hi = text.length; // the last column that begins at x or before
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (referenceX(row, mid) <= x) lo = mid; else hi = mid - 1;
    }
    var pair = /[\uDC00-\uDFFF]/;
    if (pair.test(text.charAt(lo))) lo--; // between the halves of a character
    var next = Math.min(text.length, lo + (pair.test(text.charAt(lo + 1)) ? 2 : 1));
    var near = x - referenceX(row, lo) > referenceX(row, next) - x ? next : lo;
    return { line: line, col: near, on: lo };
  }

  // Like everywhere: dragging selects characters, after a double click words,
  // after a triple click lines; Shift+click extends the selection.
  function selectInReference(tab, e) {
    var ref = tab.ref, x = e.clientX, y = e.clientY, clicks = Math.min(3, e.detail || 1);
    var before = function (a, b) { return a.line < b.line || a.line === b.line && a.col < b.col; };
    var unit = function (at) {
      var text = ref.lines[at.line], from = at.col, to = at.col;
      if (clicks === 2) {
        var g = grammarForTab(tab), m;
        var re = new RegExp(Search.wordClass(g ? g.wordChars() : '', true) + '+|\\s+|.', 'gu');
        while ((m = re.exec(text)) && m.index <= at.on) { from = m.index; to = from + m[0].length; }
      } else if (clicks === 3) {
        return { first: { line: at.line, col: 0 },
                 last: at.line + 1 < ref.lines.length ? { line: at.line + 1, col: 0 } : { line: at.line, col: text.length } };
      }
      return { first: { line: at.line, col: from }, last: { line: at.line, col: to } };
    };
    var start = unit(referencePlace(tab, x, y));
    if (e.shiftKey && clicks === 1 && ref.anchor && ref.sel) start = { first: ref.anchor, last: ref.anchor };
    ref.anchor = start.first;
    var update = function () {
      var end = unit(referencePlace(tab, x, y));
      var first = before(end.first, start.first) ? end.first : start.first;
      var last = before(start.last, end.last) ? end.last : start.last;
      ref.sel = before(first, last) ? { first: Object.assign({}, first), last: Object.assign({}, last) } : null;
      paintReferenceSelection(tab);
    };
    var move = function (ev) {
      if (!(ev.buttons & 1)) { stop(); return; } // released outside of the window
      x = ev.clientX;
      y = ev.clientY;
      update();
    };
    var timer = setInterval(function () { // faster further away
      if (tab !== activeTab || tab.ref !== ref) { stop(); return; }
      var box = ref.scroll.getBoundingClientRect(), right = box.left + ref.scroll.clientWidth;
      var bottom = box.top + ref.scroll.clientHeight;
      var left = settings.lineNumbers ? ref.numbers.getBoundingClientRect().right : box.left;
      var dx = x < left ? x - left : x >= right ? x - right + 1 : 0;
      var dy = y < box.top ? y - box.top : y >= bottom ? y - bottom + 1 : 0;
      if (!dx && !dy) return;
      if (dx) ref.scroll.scrollLeft += Math.sign(dx) * Math.min(100, 10 + Math.abs(dx));
      if (dy) ref.scroll.scrollTop += Math.sign(dy) * Math.min(200, 10 + Math.abs(dy));
      drawReference(tab, false);
      update();
    }, 50);
    var stop = function () {
      clearInterval(timer);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
      if (tab !== activeTab || tab.ref !== ref) return;
      (ref.sel ? ref.scroll : tab.textarea).focus({ preventScroll: true });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    update();
  }

  function paintReferenceSelection(tab) {
    var ref = tab.ref, sel = ref.sel;
    if (!sel && !ref.boxes.firstChild) return;
    var out = document.createDocumentFragment(), height = lineHeightPx();
    var left = ref.rows.getBoundingClientRect().left;
    var end = sel ? Math.min(sel.last.line, ref.from + ref.html.length - 1) : -1;
    for (var i = sel ? Math.max(sel.first.line, ref.from) : 0; i <= end; i++) {
      var row = ref.text.children[i - ref.from], box = document.createElement('div');
      var x = referenceX(row, i === sel.first.line ? sel.first.col : 0);
      // a little more where the end of the line is selected, too
      var to = i === sel.last.line ? referenceX(row, sel.last.col) : referenceX(row, ref.lines[i].length) + height / 3;
      box.style.cssText = 'left:' + (x - left) + 'px;width:' + (to - x) + 'px;top:' + ((i - ref.from) * height + 4) + 'px';
      out.appendChild(box);
    }
    ref.boxes.textContent = '';
    ref.boxes.appendChild(out);
  }

  function clearReferenceSelection(tab) {
    var sel = window.getSelection();
    if (tab.ref.text.contains(sel.anchorNode)) sel.removeAllRanges();
    if (!tab.ref.sel) return;
    tab.ref.sel = null;
    paintReferenceSelection(tab);
  }

  // The selected text of the pane ('' if none).
  function referenceSelection(tab) {
    var sel = window.getSelection(), text = tab.ref.text, out = [], own = tab.ref.sel;
    if (own) {
      out = tab.ref.lines.slice(own.first.line, own.last.line + 1);
      out[out.length - 1] = out[out.length - 1].slice(0, own.last.col); // first, it may be the only one
      out[0] = out[0].slice(own.first.col);
      return out.join('\n');
    }
    if (sel.isCollapsed || !sel.rangeCount) return '';
    var all = sel.getRangeAt(0);
    for (var i = 0; i < text.children.length; i++) {
      var row = text.children[i];
      if (!all.intersectsNode(row)) continue;
      var part = document.createRange();
      part.selectNodeContents(row);
      if (row.contains(all.startContainer)) part.setStart(all.startContainer, all.startOffset);
      if (row.contains(all.endContainer)) part.setEnd(all.endContainer, all.endOffset);
      out.push(part.toString());
    }
    return out.join('\n');
  }

  function goToReferenceLine(tab, clientY) {
    var ref = tab.ref, ta = tab.textarea, starts = lineStarts(ta.value);
    var y = clientY - ref.scroll.getBoundingClientRect().top + ref.scroll.scrollTop - 4;
    var pos = starts[Math.max(0, Math.min(starts.length - 1, Math.floor(y / lineHeightPx())))];
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(pos, pos);
    scrollCaretIntoView(tab);
    updateStatus();
    updateBracketMatch(tab);
  }

  function onTabInput(tab, e) {
    var kind = 'other';
    if (e && (!e.inputType || e.inputType === 'insertText' ||
               e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward')) {
      kind = 'type';
    }
    commitUndo(tab, kind);
    tab.changed = Date.now();
    tab.jumpBack = null; // text changed: previous jump origin is stale
    updateDirty(tab);
    scheduleRecoverySync(); // mirror unsaved work (debounced)
    // The browser shows uncolored text by itself. With word wrap an unseen copy
    // of all of it has to be measured for the line numbers: that can wait.
    if (tab.wrapEl.classList.contains('plain') && settings.wordWrap) {
      clearTimeout(tab.hlTimer);
      tab.hlTimer = setTimeout(function () { rehighlight(tab, false); }, 50);
      updateStatus();
    } else {
      drawSoon(tab);
    }
  }

  // text: what was written to the file (default: the current content)
  function markClean(tab, text) {
    tab.savedText = text === undefined ? tab.textarea.value : text;
    tab.savedFormat = fileFormat(tab);
    tab.dirty = isDirty(tab);
    tab.recovered = null;
    renderTabBar();
    updateTitle();
    scheduleRecoverySync(); // saved work drops out of the recovery store
  }

  /* ================= settings application ================= */

  function applySettingsToTab(tab) {
    bringBackFar(tab);
    tab.wrapEl.classList.toggle('wrap', settings.wordWrap);
    tab.textarea.setAttribute('wrap', settings.wordWrap ? 'soft' : 'off');
    tab.gutter.classList.toggle('hidden', !settings.lineNumbers);
    // Edge/Chromium show a "Rewrite with Copilot"/dictate affordance on
    // text selections in editable fields unless writing suggestions are
    // turned off; the HTML writingsuggestions attribute is the standard
    // switch for that. Default: suppressed. The View menu's "Selection
    // Embellishment" item flips it.
    if (settings.selectionEmbellishment) tab.textarea.removeAttribute('writingsuggestions');
    else tab.textarea.setAttribute('writingsuggestions', 'false');
    if (tab.wrapEl.classList.contains('plain')) renderPlainRows(tab, tab.textarea.value);
    syncScrollPad(tab);
    updateGutter(tab);
    drawMarks(tab);
    drawSigns(tab);
    layoutReference(tab);
  }

  // In word-wrap mode the textarea shows a classic scrollbar which narrows its
  // wrapping width; pad the highlight layer by the same amount so both layers
  // wrap at identical positions (otherwise they drift apart line by line).
  function syncScrollPad(tab) {
    var ta = tab.textarea;
    var sbw = Math.max(0, ta.offsetWidth - ta.clientWidth), sbh = Math.max(0, ta.offsetHeight - ta.clientHeight);
    if (tab.pads === sbw + ',' + sbh) return;
    tab.pads = sbw + ',' + sbh;
    bringBackFar(tab); // the lines may wrap differently
    // the signs lie above the textarea: they must end where its scrollbars begin
    tab.signs.style.right = sbw + 'px';
    tab.signs.style.bottom = sbh + 'px';
    tab.pre.style.paddingRight = tab.marks.style.paddingRight = (8 + sbw) + 'px';
  }

  // Why a font cannot be used, or ''. The text is drawn beneath a text field
  // with invisible text, so every character, bold or not, must be as wide as
  // the others.
  function fontProblem(name) {
    var ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return '';
    var width = function (text, style, other) {
      ctx.font = style + ' 100px "' + name + '", ' + other;
      return ctx.measureText(text).width;
    };
    // a missing font leaves the text to the other one
    if (width('mmiiWW00', '', 'serif') !== width('mmiiWW00', '', 'monospace')) return 'is not available';
    var one = width('0', '', 'serif');
    var same = ['', 'bold', 'italic', 'italic bold'].every(function (style) {
      return ['i', 'm', 'W', '.'].every(function (c) { return Math.abs(width(c, style, 'serif') - one) < 0.5; });
    });
    return same ? '' : 'has characters of different widths';
  }

  // The setting editorFont: 'auto' is --auto-font in style.css, which also
  // stands in for a font that cannot be used, and for characters it lacks.
  function applyFont() {
    var name = settings.editorFont;
    if (name === applyFont.last) return;
    applyFont.last = name;
    var root = document.documentElement.style, problem = /^auto$/i.test(name) ? '' : fontProblem(name);
    if (problem || /^auto$/i.test(name)) root.removeProperty('--editor-font');
    else root.setProperty('--editor-font', '"' + name + '", var(--auto-font)');
    if (problem) tell('The font ' + name + ' ' + problem + '; Sked uses its own', 6000);
  }

  function applyFontSize() {
    document.documentElement.style.setProperty('--editor-font-size', settings.fontSize + 'px');
    // Integer line height keeps the textarea, the highlight layer and the
    // gutter in exact vertical lock-step (see style.css).
    document.documentElement.style.setProperty('--editor-line-height',
      Math.round(settings.fontSize * 1.35) + 'px');
    updateSettingsStatus();
    tabs.forEach(function (t) { if (t.preview) t.preview.page.zoom(previewZoom()); });
  }

  // Change the font size, keeping the text at height clientY (default: the
  // top of the editor) where it is. Does not save the setting.
  function setFontSize(size, clientY) {
    size = Math.max(8, Math.min(40, Math.round(size)));
    if (size === settings.fontSize) return;
    var ta = activeTab && activeTab.textarea;
    var pad = 4, y = 0, rows = 0; // pad: top padding, see style.css
    if (ta) {
      var box = ta.getBoundingClientRect();
      if (clientY >= box.top && clientY <= box.bottom) y = clientY - box.top;
      rows = (ta.scrollTop + y - pad) / Math.round(settings.fontSize * 1.35);
    }
    settings.fontSize = size;
    applyFontSize();
    if (!ta) return;
    applySettingsToTab(activeTab); // other tabs follow when activated
    ta.scrollTop = Math.max(0, rows * Math.round(size * 1.35) + pad - y);
    syncScroll(activeTab);
  }

  // The touchpad pinch gesture reaches the page as wheel events with ctrlKey
  // set, just like Ctrl + mouse wheel. Unhandled, the browser magnifies the
  // whole user interface; in an editor it should change the font size.
  function initZoomGesture() {
    var target = 0, idle = null; // target: exact size while a gesture lasts
    window.addEventListener('wheel', function (e) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (modalOpen()) return;
      if (!idle) target = settings.fontSize;
      // a pinch sends many small steps, a wheel notch a single big one
      var step = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      step = Math.max(-10, Math.min(10, step));
      target = Math.max(8, Math.min(40, target * Math.exp(-step / 100)));
      setFontSize(target, e.clientY);
      clearTimeout(idle);
      idle = setTimeout(function () { idle = null; saveSettings(); }, 400);
    }, { passive: false });
  }

  function applySettings() {
    applyFont();
    applyFontSize();
    document.documentElement.style.setProperty('--tab-size', settings.tabSize);
    document.getElementById('statusbar').style.display = settings.statusBar ? '' : 'none';
    document.documentElement.setAttribute('writingsuggestions', String(settings.selectionEmbellishment)); // for all other fields
    var finps = document.querySelectorAll('#findbar input');
    for (var j = 0; j < finps.length; j++) {
      if (settings.selectionEmbellishment) finps[j].removeAttribute('writingsuggestions');
      else finps[j].setAttribute('writingsuggestions', 'false');
    }
    for (var i = 0; i < tabs.length; i++) applySettingsToTab(tabs[i]);
    applyTheme();
    saveSettings();
  }

  /* ================= status bar / title ================= */

  /* ================= in-page modal dialogs ================= */
  /* window.alert/confirm/prompt are titled "localhost:PORT says" in the
     WebUI window (Chromium shows the page origin, and that cannot be
     customized). Sked therefore draws its own modal dialogs, titled with
     the application name. */

  function skedDialog(opts) {
    // opts: { message, title, kind: 'alert'|'confirm'|'prompt', value,
    //         okLabel, cancelLabel, logo: show Sked's logo beside the text,
    //         content: an element below the text }
    return new Promise(function (resolve) {
      var veil = document.createElement('div');
      veil.className = 'sked-dialog-veil';
      var box = document.createElement('div');
      box.className = 'sked-dialog';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      var titleBar = document.createElement('div');
      titleBar.className = 'sked-dialog-title';
      titleBar.textContent = opts.title || 'Sked';
      var body = document.createElement('div');
      body.className = 'sked-dialog-body';
      body.textContent = opts.message == null ? '' : String(opts.message);
      box.appendChild(titleBar);
      if (opts.logo) {
        var row = document.createElement('div');
        row.className = 'sked-dialog-row';
        var logo = document.createElement('img');
        logo.className = 'sked-dialog-logo';
        logo.src = rootUrl('ui/logo.png');
        logo.alt = '';
        row.appendChild(logo);
        row.appendChild(body);
        box.appendChild(row);
      } else {
        box.appendChild(body);
      }
      if (opts.content) box.appendChild(opts.content);
      var input = null;
      if (opts.kind === 'prompt') {
        input = document.createElement('input');
        input.type = 'text';
        input.className = 'sked-dialog-input';
        input.value = opts.value == null ? '' : String(opts.value);
        if (!settings.selectionEmbellishment) input.setAttribute('writingsuggestions', 'false');
        box.appendChild(input);
      }
      var btns = document.createElement('div');
      btns.className = 'sked-dialog-buttons';
      var settled = false;
      function done(result) {
        if (settled) return;
        settled = true;
        veil.remove();
        focusTab();
        resolve(result);
        if (diskCheck.again) setTimeout(checkDisk, 0);
      }
      var cancel = null, ok = null;
      if (opts.buttons && opts.buttons.length) {
        // custom button row: [{ label, value, primary }] — resolves value
        for (var bi = 0; bi < opts.buttons.length; bi++) {
          (function (spec) {
            var b = document.createElement('button');
            b.type = 'button';
            if (spec.primary) b.className = 'sked-dialog-ok';
            b.textContent = spec.label;
            b.addEventListener('click', function () { done(spec.value); });
            btns.appendChild(b);
          })(opts.buttons[bi]);
        }
      } else {
        if (opts.kind !== 'alert') {
          cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = opts.cancelLabel || 'Cancel';
          cancel.addEventListener('click', function () { done(opts.kind === 'prompt' ? null : false); });
          btns.appendChild(cancel);
        }
        ok = document.createElement('button');
        ok.type = 'button';
        ok.className = 'sked-dialog-ok';
        ok.textContent = opts.okLabel || 'OK';
        ok.addEventListener('click', function () { done(opts.kind === 'prompt' ? input.value : true); });
        btns.appendChild(ok);
      }
      box.appendChild(btns);
      veil.appendChild(box);
      document.body.appendChild(veil);
      veil.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (opts.buttons && opts.buttons.length) {
            done(opts.escapeValue !== undefined ? opts.escapeValue : null);
          } else {
            done(opts.kind === 'confirm' ? false : opts.kind === 'prompt' ? null : true);
          }
        } else if (e.key === 'Enter' && (opts.kind !== 'prompt' || e.target === input)) {
          e.preventDefault();
          // a focused button gets the Enter, otherwise the primary one
          var prim = btns.contains(e.target) && e.target.tagName === 'BUTTON'
            ? e.target : btns.querySelector('.sked-dialog-ok') || ok;
          if (prim) prim.click();
        } else if (e.key === 'Tab') {
          // keep focus inside the dialog
          e.preventDefault();
          var focusables = Array.prototype.slice.call(box.querySelectorAll('input:not([type=radio]), input:checked, select, button:not(:disabled)'));
          var idx = focusables.indexOf(document.activeElement);
          var next = focusables[(idx + (e.shiftKey ? focusables.length - 1 : 1)) % focusables.length];
          if (next) next.focus();
        }
      });
      var firstFocus = input || btns.querySelector('.sked-dialog-ok') || btns.querySelector('button');
      if (firstFocus) firstFocus.focus();
      if (input) input.select();
    });
  }

  function showAlert(message, title) {
    return skedDialog({ message: message, title: title, kind: 'alert' });
  }
  // okLabel: what the button does, as a verb
  function showConfirm(message, okLabel, title) {
    return skedDialog({ message: message, title: title, kind: 'confirm', okLabel: okLabel });
  }
  function showPrompt(message, value, okLabel, title) {
    return skedDialog({ message: message, title: title, kind: 'prompt', value: value, okLabel: okLabel });
  }

  // A message about something that did not work: also shown over the text for
  // a few seconds (or ms), or until the next click. It takes no focus and no keys.
  function tell(msg, ms) {
    setMessage(msg);
    var box = document.getElementById('popup');
    clearTimeout(tell._t);
    if (!msg) { box.hidden = true; return; }
    box.textContent = msg;
    box.hidden = false;
    var area = document.getElementById('editors').getBoundingClientRect();
    box.style.left = Math.round(area.left + (area.width - box.offsetWidth) / 2) + 'px';
    box.style.top = Math.round(area.top + area.height / 4) + 'px';
    tell._t = setTimeout(function () { box.hidden = true; }, ms || Math.min(5000, 1000 + 25 * msg.length));
  }

  function setMessage(msg) {
    document.getElementById('st-msg').textContent = msg || '';
    if (msg) {
      clearTimeout(setMessage._t);
      setMessage._t = setTimeout(function () {
        document.getElementById('st-msg').textContent = '';
      }, 4000);
    }
  }

  // The indicators that show settings rather than the active tab.
  function updateSettingsStatus() {
    document.getElementById('st-indent').textContent = 'Spaces: ' + settings.indentSize;
    document.getElementById('st-tabs').textContent = 'Tabs: ' + settings.tabSize;
    document.getElementById('st-font').textContent = settings.fontSize + ' px';
    document.getElementById('st-theme').title = 'Theme: ' + settings.theme.replace(/\.css$/i, '');
  }

  // How large the text is; the bytes, which take longest, only if asked for.
  // They are those of the file if it were saved now, in UTF-8 if its encoding
  // does not have all the characters.
  function textSizes(tab, only) {
    var text = tab.textarea.value, out = { lines: lineStarts(text).length, characters: text.length };
    if (only && only !== 'bytes') return out;
    var known = tab.byteCount, format = fileFormat(tab);
    if (!known || known.text !== text || known.format !== format) {
      known = tab.byteCount = { text: text, format: format,
        bytes: (encodeText(text, tab.encoding, tab.eol, tab.bom) || encodeText(text, 'UTF-8', tab.eol, false)).length };
    }
    out.bytes = known.bytes;
    return out;
  }

  // Writing the same text again would make the browser lay it out again.
  function putText(id, text) {
    var el = document.getElementById(id);
    if (el.textContent !== text) el.textContent = text;
  }

  function updateStatus() {
    if (activeTab && activeTab.drawDue) { activeTab.drawDue(); return; } // the text comes first
    showStatus();
    if (activeTab) updateBracketMatch(activeTab);
  }

  // typing: counting the bytes waits for a pause
  function showStatus(typing) {
    var tab = activeTab;
    document.getElementById('statusbar').classList.toggle('no-tab', !tab);
    document.getElementById('welcome').hidden = !!tab;
    updateFind();
    if (!tab) {
      var ids = ['st-pos', 'st-len', 'st-lang', 'st-eol', 'st-enc'];
      for (var i = 0; i < ids.length; i++) putText(ids[i], '');
      return;
    }
    var ta = tab.textarea;
    var pos = ta.selectionStart;
    var starts = lineStarts(ta.value);
    var ln = lineAt(starts, pos) + 1;
    var col = pos - starts[ln - 1] + 1;
    putText('st-pos', 'Ln ' + ln + ', Col ' + col);
    var count = settings.statusCount;
    if (!typing || count !== 'bytes') {
      var size = textSizes(tab, count)[count];
      putText('st-len', size + ' ' + (size === 1 ? count.slice(0, -1) : count));
    }
    var g = grammarForTab(tab);
    var langName = g ? g.name : 'Plain Text';
    if (tab.hlDisabled) langName += ' (coloring off: large file)';
    putText('st-lang', langName);
    putText('st-eol', eolName(tab.eol) + (tab.mixedEol ? ', mixed' : ''));
    putText('st-enc', encodingName(tab));
  }

  function updateTitle() {
    if (!activeTab) { document.title = 'Sked'; return; }
    document.title = activeTab.title + (activeTab.dirty ? ' ●' : '') + ' — Sked';
  }

  /* ================= file commands ================= */

  // File > Exit (Ctrl+Q): close the application with Sked's own dialogs.
  async function cmdExit() {
    var dirtyTabs = [];
    for (var i = 0; i < tabs.length; i++) if (tabs[i].dirty) dirtyTabs.push(tabs[i]);
    if (dirtyTabs.length) {
      var names = dirtyTabs.map(function (t) { return '• ' + tabLabel(t); }).join('\n');
      var choice = await skedDialog({
        title: 'Sked',
        message: (dirtyTabs.length === 1 ? '1 file has' : dirtyTabs.length + ' files have') +
                 ' unsaved changes:\n\n' + names,
        buttons: [
          { label: 'Cancel', value: 'cancel' },
          { label: 'Discard All', value: 'discard' },
          { label: 'Save All', value: 'save', primary: true }
        ],
        escapeValue: 'cancel'
      });
      if (choice === 'cancel' || choice == null) return;
      if (choice === 'save') {
        var unsaved = await saveTabs(dirtyTabs);
        if (unsaved) { setMessage('Exit cancelled — ' + unsaved.title + ' was not saved'); return; }
      } else { // discard
        for (var k = 0; k < dirtyTabs.length; k++) dirtyTabs[k].dirty = false;
        renderTabBar();
        updateTitle();
      }
    }
    // Nothing unsaved remains: the recovery store empties. Wait for it, or
    // discarded buffers and the open files could come back on the next launch.
    recovery.ended = true;
    await Promise.race([recoverySyncNow(), new Promise(function (r) { setTimeout(r, 2000); })]);
    exiting = true;    // static mode: skip the browser's Leave-site guard
    window.close();
    // A plain browser tab usually refuses window.close(); say so instead.
    setMessage('No unsaved changes remain — it is safe to close this tab');
  }

  // New File: kind 'text' (or nothing) makes a plain text buffer; any
  // grammar id makes a buffer with that language preselected and the
  // grammar's first extension in its untitled name.
  function cmdNew(kind) {
    if (!kind || kind === 'text') { createTab({}); return; }
    var g = grammarsById[kind];
    if (!g) { createTab({}); return; }
    return createTab({ title: 'untitled-' + (untitledCounter + 1) + '.' + extensionOf(g),
                       grammarOverride: g.id });
  }

  // The language last chosen under New File, which Ctrl+Shift+N and Shift+click
  // on the + button use again; null if there is none. Text is not kept: it has Ctrl+N.
  function lastNewGrammar() {
    return registry.grammars.filter(function (g) { return g.file === settings.newFileType; })[0] || null;
  }

  function cmdNewLast() {
    var g = lastNewGrammar();
    cmdNew(g ? g.id : 'text');
  }

  function chooseNew(kind) {
    var g = grammarsById[kind];
    if (g && g.file !== settings.newFileType) {
      settings.newFileType = g.file;
      saveSettings();
    }
    cmdNew(kind);
  }

  /* ---- New File submenu, also under the + button: Text + every grammar ---- */

  function newFileItems() {
    var last = lastNewGrammar();
    return [{ kind: 'text', label: 'Text', shortcut: 'Ctrl+N' }].concat(registry.grammars.map(function (g) {
      return { kind: g.id, label: g.name, shortcut: g === last ? 'Ctrl+Shift+N' : '' };
    }));
  }

  function buildNewMenu() {
    var list = document.getElementById('new-list');
    list.innerHTML = '';
    newFileItems().forEach(function (item) { addSubmenuItem(list, 'new:' + item.kind, item.label, item.shortcut); });
  }

  function addSubmenuItem(list, cmd, label, shortcut) {
    var b = list.appendChild(document.createElement('button'));
    b.type = 'button';
    b.dataset.cmd = cmd;
    b.textContent = label;
    if (shortcut) b.appendChild(Object.assign(document.createElement('span'), { className: 'shortcut', textContent: shortcut }));
    return b;
  }

  // While a file dialog is open the UI is covered by a mostly-transparent
  // veil that swallows mouse and keyboard, so the dialog behaves modally
  // even though on Windows it lives outside the browser window.
  function dialogVeil(on) {
    var v = document.getElementById('dialog-veil');
    if (!v) return;
    if (on) {
      v.style.display = 'block';
      try { v.focus(); } catch (e) {}
    } else {
      v.style.display = 'none';
      focusTab();
      if (diskCheck.again) setTimeout(checkDisk, 0);
    }
  }

  async function cmdOpen() {
    var f = null;
    dialogVeil(true);
    try { f = await Bridge.openFile(LARGE_FILE); } finally { dialogVeil(false); }
    if (!f) return;
    var open = findTabByPath(f.path);
    if (open) { // a second tab would overwrite the first one's changes
      if (f.path) Bridge.recentTouch(f.path);
      activateTab(open);
      setMessage('Already open: switched to ' + open.title);
      return;
    }
    f = (await agreedFiles([f]))[0];
    if (!f) return;
    if (f.failed) { tell('Could not open ' + f.name); return; }
    openFileObject(f);
    if (f.path) Bridge.recentTouch(f.path);
  }

  /* ---- files that are no text, or too much of it: the user is asked first ---- */

  // Bytes: with more, opening takes seconds, and so does each key before long.
  var LARGE_FILE = 10 * 1024 * 1024;

  // Text has no zero bytes, and of the other control characters hardly any but
  // those for white space, backspace, bell and escape.
  function looksBinary(bytes) {
    var le = bytes[0] === 0xFF && bytes[1] === 0xFE, wide = le || (bytes[0] === 0xFE && bytes[1] === 0xFF); // UTF-16
    var n = wide ? bytes.length >> 1 : bytes.length, odd = 0;
    for (var i = 0; i < n; i++) {
      var c = wide ? bytes[2 * i + (le ? 0 : 1)] | bytes[2 * i + (le ? 1 : 0)] << 8 : bytes[i];
      if (c === 0) return true;
      if (c < 32 && (c < 7 || c > 13) && c !== 27) odd++;
    }
    return odd > 2 + n / 20;
  }

  function fileSize(f) { return f.size || f.bytes.length; }
  function sizeText(bytes) {
    var mb = bytes / 1048576;
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb.toFixed(mb < 100 ? 1 : 0) + ' MB';
  }

  // Why to ask before this file is opened: { large, binary }, or null
  function doubtsAbout(f) {
    var why = { large: fileSize(f) > LARGE_FILE, binary: looksBinary(f.bytes) };
    return why.large || why.binary ? why : null;
  }

  // Resolves to true if these files are to be opened all the same.
  // doubts: [{ file, large, binary }]
  function askAboutFiles(doubts) {
    var binary = doubts.some(function (x) { return x.binary; }), large = doubts.some(function (x) { return x.large; });
    var f = doubts[0].file, text;
    if (doubts.length === 1) {
      text = '"' + f.name + '" ' + (large ? 'is a large file (' + sizeText(fileSize(f)) + ')' : '') +
             (large && binary ? ' and ' : '') + (binary ? 'does not look like a text file' : '') + '.' +
             (f.path ? '\n\n' + f.path : '');
    } else {
      var shown = doubts.slice(0, 12).map(function (x) {
        return x.file.name + ' — ' + [x.binary && 'not a text file', x.large && sizeText(fileSize(x.file))].filter(Boolean).join(', ');
      });
      if (doubts.length > shown.length) shown.push('… and ' + (doubts.length - shown.length) + ' more');
      text = 'These files are large or do not look like text files:\n\n' + shown.join('\n');
    }
    return skedDialog({
      title: doubts.length > 1 ? 'Large or Binary Files' : binary ? 'Binary File' : 'Large File',
      message: text + (large ? '\n\nOpening can take a while, and typing can be slow.' : '') +
               (binary ? (large ? ' ' : '\n\n') + 'Saving a file that is not text can damage it.' : ''),
      buttons: [{ label: doubts.length > 1 ? 'Skip These' : 'Cancel', value: false, primary: true },
                { label: 'Open Anyway', value: true }]
    });
  }

  // Of these files (see openDropped()) the ones to open, now read completely:
  // the user is asked about binary and large ones, unless they are open or sure
  // is set. Files that Sked cannot read for their size are only told about.
  async function agreedFiles(list, sure) {
    var doubts = [], huge = [], out = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (f.failed || await openTabOf(f)) continue;
      if (fileSize(f) > Bridge.maxFile()) { huge.push(f); continue; }
      var why = doubtsAbout(f);
      if (why) doubts.push(Object.assign(why, { file: f }));
    }
    list = list.filter(function (f) { return huge.indexOf(f) === -1; });
    if (huge.length) {
      await showAlert('Too large for Sked, which can open files up to ' + Math.floor(Bridge.maxFile() / 1048576) + ' MB:\n\n' +
                      huge.map(function (f) { return f.name + ' — ' + sizeText(fileSize(f)); }).join('\n'), 'Large File');
    }
    if (doubts.length && !sure && !await askAboutFiles(doubts)) {
      list = list.filter(function (f) { return !doubts.some(function (x) { return x.file === f; }); });
    }
    for (i = 0; i < list.length; i++) {
      f = list[i];
      if (!f.failed && fileSize(f) > f.bytes.length && !await openTabOf(f)) {
        setMessage('Reading ' + f.name + '…');
        dialogVeil(true);
        try { f = await Bridge.readRest(f) || { name: f.name, path: f.path, failed: true }; } finally { dialogVeil(false); }
      }
      out.push(f);
    }
    return out;
  }

  // Two spellings of one path are the same file: \ and / on Windows, where
  // case does not matter either.
  function samePath(a, b) {
    if (/^([a-z]:|\\\\)/i.test(a) && /^([a-z]:|\\\\)/i.test(b)) {
      a = a.replace(/\//g, '\\').toLowerCase();
      b = b.replace(/\//g, '\\').toLowerCase();
    }
    return a === b;
  }
  function findTabByPath(path) {
    if (!path) return null;
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].path && samePath(tabs[i].path, path)) return tabs[i];
    }
    return null;
  }

  // Shared by Open... and Open Recent: show opened file content in a tab
  // (reusing the active tab when it is a pristine untitled buffer).
  function openFileObject(f) {
    var dec = decodeBytes(f.bytes);
    var cur = activeTab;
    var reuse = cur && !cur.dirty && !cur.path && !cur.handle && /^untitled-/.test(cur.title);
    var tab;
    if (reuse) {
      tab = cur;
      tab.title = f.name; tab.path = f.path; tab.handle = f.handle || null;
      tab.encoding = dec.encoding; tab.eol = dec.eol; tab.bom = dec.bom;
      tab.mixedEol = dec.mixedEol;
      tab.stamp = f.stamp === undefined ? null : f.stamp;
      tab.textarea.value = dec.text;
      tab.textarea.setSelectionRange(0, 0); // like a new tab: caret at the top
      tab.grammarOverride = null;
      tab.bracketMatch = null;
      tab.jumpBack = null;
      initUndo(tab);
      markClean(tab);
      renderTabBar();
      rehighlight(tab, true);
    } else {
      tab = createTab({ title: f.name, path: f.path, handle: f.handle, text: dec.text, encoding: dec.encoding,
                        eol: dec.eol, bom: dec.bom, mixedEol: dec.mixedEol, stamp: f.stamp });
    }
    autoPreview(tab);
    setMessage('Opened ' + f.name + openNote(dec));
    return tab;
  }

  /* ---- Open Recent: MRU list kept by the backend (max 10, persisted) ---- */

  var recentPaths = [];

  // Rebuilt every time the File menu opens (the list lives in the backend
  // and can change between sessions).
  async function buildRecentMenu() {
    var list = document.getElementById('recent-list');
    if (!list) return;
    var paths = await Bridge.recentFiles();
    recentPaths = paths || [];
    list.innerHTML = '';
    addSubmenuItem(list, 'reopenclosed', 'Reopen Closed Tab', 'Ctrl+Shift+T').disabled = !closedFiles.length;
    list.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    if (paths === null || !recentPaths.length) {
      // null = the backend did not answer at all: say so instead of
      // pretending the list is merely empty
      var empty = document.createElement('button');
      empty.type = 'button';
      empty.className = 'recent-empty';
      empty.disabled = true;
      empty.textContent = paths === null
        ? (Bridge.mode() === 'webui'
           ? '(not supported by this sked.exe — rebuild it with nmake)'
           : '(not available in ' + Bridge.mode() + ' mode)')
        : '(Empty)';
      list.appendChild(empty);
      return;
    }
    recentPaths.forEach(function (p, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.cmd = 'recent:' + i;
      b.textContent = p;
      b.title = p;
      list.appendChild(b);
    });
    list.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    var clr = document.createElement('button');
    clr.type = 'button';
    clr.dataset.cmd = 'recent:clear';
    clr.textContent = 'Clear Recent Files';
    list.appendChild(clr);
  }

  // sure: no question about a binary or large file
  async function openRecentFile(path, sure) {
    var open = findTabByPath(path);
    if (open) { // already open: just switch to its tab
      activateTab(open);
      Bridge.recentTouch(path);
      setMessage('Switched to ' + open.title);
      return;
    }
    var f = await Bridge.openByPath(path, LARGE_FILE);
    if (f) f = (await agreedFiles([f], sure))[0];
    if (f === undefined) return;
    if (!f || f.failed) {
      // missing or unreadable: drop it from the list so it self-heals
      tell('Could not open ' + Bridge.baseName(path) + ' — removed from Open Recent');
      Bridge.recentRemove(path);
      return;
    }
    openFileObject(f);
    Bridge.recentTouch(path);
  }

  async function doSave(tab, saveAs) {
    if (tab.saving) return false; // Ctrl+S held down
    tab.saving = true;
    try { return await saveTab(tab, saveAs); }
    finally { tab.saving = false; }
  }

  async function saveTab(tab, saveAs) {
    var others = saveAs ? [] : sameFileTabs(tab).filter(function (t) {
      return t.textarea.value !== tab.textarea.value;
    });
    if (others.length) { // this would silently replace what was saved from the other tab
      if (tab !== activeTab) activateTab(tab);
      var choice = await skedDialog({
        title: 'Different Versions',
        message: '"' + tab.title + '" is open in ' + (others.length + 1) + ' tabs with different text.\n\n' +
                 'Save "' + tabLabel(tab) + '" to the file? The text of ' +
                 others.map(function (t) { return '"' + tabLabel(t) + '"'; }).join(', ') +
                 ' stays in its tab, but will not be in the file.',
        buttons: [{ label: 'Cancel', value: null }, { label: 'Save As…', value: 'as' },
                  { label: 'Save This Version', value: 'this', primary: true }]
      });
      if (!choice) return false;
      saveAs = choice === 'as';
    }
    var text = tab.textarea.value;
    tab.undoLastType = null; // the saved text stays an undo step of its own, see revertTab
    var bytes = encodeText(text, tab.encoding, tab.eol, tab.bom);
    if (!bytes) {
      var utf8 = await showConfirm('"' + tab.title + '" contains characters that ' + tab.encoding +
                                   ' cannot store.\nSave it as UTF-8 instead?', 'Save as UTF-8');
      if (!utf8) return false;
      tab.encoding = 'UTF-8';
      text = tab.textarea.value;
      bytes = encodeText(text, tab.encoding, tab.eol, tab.bom);
    }
    var suggested = tab.title;
    if (!/\.[a-zA-Z0-9]+$/.test(suggested) && grammarForTab(tab)) {
      suggested += '.' + extensionOf(grammarForTab(tab));
    }
    var again = false;
    if (!saveAs && (tab.path || tab.handle)) { // did another program write to the file?
      var change = await diskChange(tab);
      if (change && (modalOpen() || tabs.indexOf(tab) === -1)) return false;
      if (change && change.dec) {
        if (tab !== activeTab) activateTab(tab);
        var way = await skedDialog({
          title: 'File Changed',
          message: '"' + tabLabel(tab) + '" was changed on disk by another program.\n\n' + (tab.path || tab.title) +
                   '\n\nSaving would replace those changes. Reload shows them, and Undo then brings your text back.',
          buttons: [{ label: 'Cancel', value: null, primary: true }, { label: 'Reload', value: 'reload' },
                    { label: 'Save As…', value: 'as' }, { label: 'Replace', value: 'replace' }]
        });
        if (!way) return false;
        if (way === 'reload') {
          tab.stamp = change.stamp;
          reloadTab(tab, change.dec);
          return false;
        }
        saveAs = way === 'as';
      }
      again = !!change && !change.dec;
    }
    var usePath = saveAs ? null : tab.path;
    var useHandle = saveAs ? null : tab.handle;
    var res = null;
    dialogVeil(true);
    try { res = await Bridge.saveFile(suggested, bytes, usePath, useHandle); }
    finally { dialogVeil(false); }
    if (!res) return false;
    tab.path = res.path;
    tab.handle = res.handle || null;
    tab.stamp = res.stamp === undefined ? null : res.stamp;
    tab.title = res.name || tab.title;
    tab.mixedEol = false;
    markClean(tab, text);
    sameFileTabs(tab).forEach(function (t) { // their file is another one now, by our own doing
      t.stamp = tab.stamp;
      t.savedText = text;
      t.savedFormat = tab.savedFormat;
      updateDirty(t);
    });
    rehighlight(tab, true);
    if (tab.path) Bridge.recentTouch(tab.path);
    setMessage('Saved ' + tab.title + (again ? ' — its file was gone and has been created again' : ''));
    return true;
  }

  // Save these tabs one after another. Resolves to null, or to the first one
  // that was not saved (cancelled or failed): the rest is left alone then.
  async function saveTabs(list) {
    var front = activeTab;
    for (var i = 0; i < list.length; i++) {
      var tab = list[i];
      // it will be asked for a file name: show which document this is about
      if (!tab.path && !tab.handle && tab !== activeTab) activateTab(tab);
      if (!await doSave(tab, false)) return tab;
    }
    if (activeTab !== front && tabs.indexOf(front) !== -1) activateTab(front);
    return null;
  }

  async function cmdSaveAll() {
    var dirtyTabs = tabs.filter(function (t) { return t.dirty; });
    if (!dirtyTabs.length) { tell('Nothing to save'); return; }
    var unsaved = await saveTabs(dirtyTabs);
    setMessage(unsaved ? 'Save All stopped — ' + unsaved.title + ' was not saved'
      : 'Saved ' + dirtyTabs.length + (dirtyTabs.length === 1 ? ' file' : ' files'));
  }

  /* ================= files changed by other programs ================= */

  // Whenever the window is activated, the files of all tabs are compared with
  // the disk. While a dialog is open this waits until it is closed.
  var diskCheck = { running: false, again: false };

  async function checkDisk() {
    if (diskCheck.running || modalOpen()) { diskCheck.again = true; return; }
    diskCheck.running = true;
    diskCheck.again = false;
    try {
      var changes = await Promise.all(tabs.map(diskChange));
      changes = changes.filter(function (c) { // not saved or closed meanwhile
        return c && tabs.indexOf(c.tab) !== -1 && c.tab.stamp === c.was;
      });
      if (changes.length && modalOpen()) diskCheck.again = true;
      else if (changes.length) await settleChanges(changes, await askAboutChanges(changes));
    } finally {
      diskCheck.running = false;
      if (diskCheck.again && !modalOpen()) setTimeout(checkDisk, 0);
    }
  }

  // What happened to the file of a tab: null if nothing the user has to decide
  // about, otherwise { tab, was, stamp, dec }, dec being the decoded new
  // content, or null if the file is gone.
  async function diskChange(tab) {
    if (!tab.path && !tab.handle) return null;
    var was = tab.stamp;
    var stamp = await Bridge.fileStamp(tab.path, tab.handle);
    if (stamp === null || stamp === was || tab.stamp !== was) return null;
    if (was === null) { tab.stamp = stamp; return null; } // nothing to compare with
    if (stamp === '') return { tab: tab, was: was, stamp: stamp, dec: null };
    var f = await readTabFile(tab);
    if (!f || tab.stamp !== was) return null; // unreadable just now: next time
    var dec = decodeAgain(f.bytes, tab.savedFormat);
    if (dec.text === tab.savedText && fileFormat(dec) === tab.savedFormat) {
      tab.stamp = f.stamp; // written again, but with the same content
      return null;
    }
    if (dec.text === tab.textarea.value && fileFormat(dec) === fileFormat(tab)) {
      tab.stamp = f.stamp; // it became what the tab shows
      markClean(tab);
      return null;
    }
    return { tab: tab, was: was, stamp: f.stamp, dec: dec };
  }

  // Resolves to one answer per change: true = follow the disk (reload, or close
  // the tab of a file that is gone), false = keep the tab as it is; or to null
  // if the user did not decide.
  async function askAboutChanges(changes) {
    closeMenus();
    var gone = changes.filter(function (c) { return !c.dec; }).length;
    var follow = function (c) { return c.dec ? 'Reload' : 'Close'; };
    var note = function (c) {
      return (c.dec ? 'changed on disk' : 'deleted, moved or renamed') +
             (c.tab.dirty ? ', and has unsaved changes here' : '');
    };
    // nothing is lost by default
    var suggested = function (c) { return !!c.dec && !c.tab.dirty; };

    if (changes.length === 1) {
      var c = changes[0];
      var one = await skedDialog({
        title: c.dec ? 'File Changed' : 'File Missing',
        message: '"' + tabLabel(c.tab) + '" was ' + note(c) + '.\n\n' + (c.tab.path || c.tab.title),
        buttons: [{ label: 'Keep Mine', value: [false], primary: !suggested(c) },
                  { label: follow(c), value: [true], primary: suggested(c) }]
      });
      return one;
    }

    var list = document.createElement('div');
    list.className = 'changed-files';
    var boxes = changes.map(function (c, i) {
      var row = list.appendChild(document.createElement('div'));
      var text = row.appendChild(document.createElement('div'));
      text.title = c.tab.path || c.tab.title;
      text.appendChild(document.createElement('b')).textContent = tabLabel(c.tab);
      text.appendChild(document.createElement('small')).textContent = note(c);
      return [follow(c), 'Keep mine'].map(function (label, k) {
        var l = row.appendChild(document.createElement('label'));
        var radio = l.appendChild(document.createElement('input'));
        radio.type = 'radio';
        radio.name = 'changed-' + i;
        radio.checked = suggested(c) === (k === 0);
        l.appendChild(document.createTextNode(label));
        return radio;
      })[0];
    });
    var answer = await skedDialog({
      title: 'Files Changed',
      message: 'Other programs changed ' + changes.length + ' of the open files:',
      content: list,
      buttons: [{ label: 'Keep All Mine', value: 'keep' },
                { label: gone === changes.length ? 'Close All' : 'Reload All', value: 'follow' },
                { label: 'Apply Choices', value: 'choices', primary: true }]
    });
    if (!answer) return null;
    return changes.map(function (c, i) {
      if (answer === 'keep') return false;
      // "Reload All" leaves files that are gone to their own choice
      if (answer === 'follow' && (c.dec || gone === changes.length)) return true;
      return boxes[i].checked;
    });
  }

  async function settleChanges(changes, answers) {
    if (!answers) return; // asked again when the window is activated next time
    var front = activeTab, reloaded = 0, kept = 0;
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i], tab = c.tab;
      if (answers[i] && c.dec) {
        tab.stamp = c.stamp;
        reloadTab(tab, c.dec);
        reloaded++;
        continue;
      }
      if (answers[i]) {
        if (tab.dirty) activateTab(tab); // closeTab() asks about this one
        await closeTab(tab);
        if (tabs.indexOf(tab) === -1) continue;
      }
      // Kept: unsaved work from now on. Asked again only after another change.
      tab.stamp = c.stamp;
      tab.savedText = c.dec ? c.dec.text : null;
      if (c.dec) tab.savedFormat = fileFormat(c.dec);
      updateDirty(tab);
      kept++;
    }
    scheduleRecoverySync();
    if (activeTab !== front && tabs.indexOf(front) !== -1) activateTab(front);
    setMessage([reloaded && reloaded + ' file(s) reloaded', kept && kept + ' kept as unsaved work']
      .filter(Boolean).join(', '));
  }

  // How many characters two texts have in common at the start and at the end.
  function commonEnds(a, b) {
    var least = Math.min(a.length, b.length), head = 0, tail = 0;
    if (a === b) return { head: least, tail: 0 };
    // whole blocks first: much faster in long texts
    var size = 4096, endA = a.length, endB = b.length;
    while (head + size <= least && a.slice(head, head + size) === b.slice(head, head + size)) head += size;
    while (head < least && a.charCodeAt(head) === b.charCodeAt(head)) head++;
    while (tail + size <= least - head &&
           a.slice(endA - tail - size, endA - tail) === b.slice(endB - tail - size, endB - tail)) tail += size;
    while (tail < least - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++;
    return { head: head, tail: tail };
  }

  // Replace the text by what is on disk now. This is one undo step, so the old
  // text can be brought back; the caret stays at the same piece of text.
  function reloadTab(tab, dec) {
    var ta = tab.textarea, old = ta.value, text = dec.text;
    var top = ta.scrollTop, left = ta.scrollLeft;
    var same = commonEnds(old, text), head = same.head, tail = same.tail;
    function moved(pos) {
      if (pos <= head) return pos;
      return pos >= old.length - tail ? pos + text.length - old.length : Math.min(pos, text.length - tail);
    }
    var start = moved(ta.selectionStart), end = moved(ta.selectionEnd);
    tab.encoding = dec.encoding; tab.eol = dec.eol; tab.bom = dec.bom; tab.mixedEol = dec.mixedEol;
    ta.value = text;
    ta.setSelectionRange(start, end);
    commitUndo(tab, 'other');
    tab.jumpBack = null;
    markClean(tab);
    rehighlight(tab, true);
    updateGutter(tab);
    updateBracketMatch(tab);
    updateStatus();
    ta.scrollTop = top;
    ta.scrollLeft = left;
  }

  /* ================= preview ================= */

  /* View > Preview Pane: the pane above the text shows what Markdown or HTML
     looks like (preview.js). It is drawn anew when the text stays the same for
     a moment, unless that takes too long: then the Reload button stands out.
     Reload also reads the images and styles again.
     tab.preview: { pane, border, height: see switchPane(), page, reload: the button,
                    text: what is shown, theme, remote: also images from the internet,
                    timer, cost: how long drawing took, in ms,
                    sync: the button, ownTop: where Sked has scrolled the text to } */

  var markdownRenderer = null; // loaded with the first preview

  function previewKind(tab) {
    var g = tab && grammarForTab(tab);
    return g && (g.id === 'markdown' || g.id === 'html') ? g.id : null;
  }

  function focusTab() {
    if (activeTab) activeTab.textarea.focus();
  }

  async function loadMarkdown() {
    if (markdownRenderer) return true;
    if (!window.markdownit) {
      await new Promise(function (resolve) {
        var script = document.createElement('script');
        script.src = rootUrl('vendor/markdown-it/markdown-it.min.js');
        script.onload = script.onerror = resolve;
        document.head.appendChild(script);
      });
    }
    if (!window.markdownit) return false;
    markdownRenderer = Preview.createRenderer(window.markdownit, function (code, language) {
      var g = registry.byName(language);
      return g && code.length <= MAX_HIGHLIGHT_CHARS ? g.renderHtml(code) : '';
    });
    return true;
  }

  // The rules of the theme for colored text
  function themeCss() {
    try {
      return Array.from(document.getElementById('theme-link').sheet.cssRules).map(function (r) { return r.cssText; })
        .filter(function (css) { return /^(\.tok-|html\.dark)/.test(css); }).join('\n');
    } catch (e) { return ''; }
  }

  function togglePreview(tab) {
    if (tab.preview) closePane(tab);
    else if (previewKind(tab)) switchPane(tab, openPreview);
    else tell('Only Markdown and HTML have a preview');
  }

  /* View > Auto Preview: a document that has just been opened gets its preview
     when its tab is in front. Of several opened together the others wait until
     they are looked at. */
  function autoPreview(tab) {
    tab.previewDue = settings.autoPreview;
    setTimeout(showDuePreview, 0);
  }

  function showDuePreview() {
    var tab = activeTab;
    if (!tab || !tab.previewDue) return;
    tab.previewDue = false;
    if (tab.ref || tab.preview || !previewKind(tab)) return;
    var ta = tab.textarea, top = ta.scrollTop, focused = document.activeElement;
    var y = lineAt(lineStarts(ta.value), ta.selectionStart) * lineHeightPx();
    var inView = settings.wordWrap || y >= top && y < top + ta.clientHeight;
    switchPane(tab, openPreview);
    ta.scrollTop = top; // the text stays where it was, unless this hides the caret
    if (inView) scrollCaretIntoView(tab);
    tab.preview.ownTop = ta.scrollTop;
    if (focused && focused !== document.body && focused !== ta) focused.focus({ preventScroll: true }); // the find bar, a dialog
  }

  function openPreview(tab, height) {
    var ta = tab.textarea, p = { pane: document.createElement('div'), height: height, text: null, remote: false, timer: null, cost: 0 };
    p.pane.className = 'refpane';
    var el = p.pane.appendChild(document.createElement('div')), bar = el.appendChild(document.createElement('div'));
    el.className = 'preview';
    bar.className = 'preview-bar';
    bar.hidden = true;
    bar.appendChild(document.createElement('span')).textContent = 'Images or styles from the internet are not shown';
    var button = function (html, parent, run) {
      var b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = html;
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // the text keeps the keyboard
      b.addEventListener('click', run);
      return parent.appendChild(b);
    };
    button('Load images', bar, function () { p.remote = true; drawPreview(tab); });
    var frames = el.appendChild(document.createElement('div'));
    frames.className = 'preview-page';
    p.reload = button('<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6"><path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13.4 1.6v3.6H9.8"/></svg>', frames, function () { drawPreview(tab, true); });
    p.sync = button('<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6"><path d="M5 13.5V3M2.2 5.6 5 2.8l2.8 2.8M11 2.5V13M8.2 10.4 11 13.2l2.8-2.8"/></svg>', frames, function () {
      settings.previewSync = !settings.previewSync;
      saveSettings();
      tabs.forEach(showSync);
      if (settings.previewSync) syncPreview(tab);
    });
    p.sync.className = 'ref-close preview-sync';
    p.sync.setAttribute('aria-label', 'Scroll the text and the preview together');
    p.reload.className = 'ref-close preview-reload';
    p.reload.title = 'Reload the preview';
    p.reload.setAttribute('aria-label', 'Reload the preview');
    var close = button('\u00D7', frames, function () { closePane(tab); });
    close.className = 'ref-close';
    close.title = 'Close the preview pane';

    // events in the frame, for the handlers of the page around it
    var handOver = function (e, type, more) {
      var init = {};
      for (var k in e) if (/^(string|number|boolean)$/.test(typeof e[k])) init[k] = e[k];
      var copy = new type(e.type, Object.assign(init, { bubbles: true, cancelable: true }, more));
      window.dispatchEvent(copy);
      if (copy.defaultPrevented) e.preventDefault();
    };
    var place = function (e) {
      var box = page.frame.getBoundingClientRect();
      return { clientX: e.clientX + box.left, clientY: e.clientY + box.top };
    };
    var toText = function () { ta.focus({ preventScroll: true }); };
    var go = function (line) {
      var starts = lineStarts(ta.value), pos = starts[Math.min(line, starts.length - 1)];
      toText();
      ta.setSelectionRange(pos, pos);
      scrollCaretIntoView(tab);
      p.ownTop = ta.scrollTop; // what was clicked stays where it is
      updateStatus();
    };
    var page = p.page = new Preview.Page(frames, {
      read: async function (path) { var f = await Bridge.openByPath(path); return f && f.bytes; },
      css: themeCss,
      remote: function (left) { bar.hidden = !left; },
      link: function (address) { tell(address); },
      go: function (line) {
        page.frame.contentDocument.getSelection().removeAllRanges(); // the word
        go(lineNow(tab, line));
      },
      clicked: toText,
      scrolled: function () { previewScrolled(tab); },
      key: function (e) {
        if (e.key === 'Escape' && !document.querySelector('.menu.open, #context-menu')) {
          e.preventDefault();
          page.frame.contentDocument.getSelection().removeAllRanges();
          toText();
        } else handOver(e, KeyboardEvent, { modifierAltGraph: e.getModifierState('AltGraph') });
      },
      wheel: function (e) { if (e.ctrlKey) handOver(e, WheelEvent, place(e)); },
      dragenter: filesDraggedIn,
      drop: function (e) { handOver(e, DragEvent, { dataTransfer: e.dataTransfer }); },
      pressed: function () { closeMenus(); document.getElementById('popup').hidden = true; },
      menu: function (e) {
        var doc = page.frame.contentDocument, at = place(e), line = page.lineOf(e.target);
        showContextMenu({ clientX: at.clientX, clientY: at.clientY, preventDefault: function () { e.preventDefault(); },
                          stopPropagation: function () {} }, [
          { label: 'Copy', shortcut: 'Ctrl+C', disabled: !String(doc.getSelection()), run: function () { copyFromPreview(tab, false); } },
          { label: 'Select All', shortcut: 'Ctrl+A', run: function () { page.focus(); doc.execCommand('selectAll'); } },
          { label: 'Go to This Line', disabled: line === null, run: function () { go(lineNow(tab, line)); } },
          null,
          { label: 'Reload', run: function () { drawPreview(tab, true); } },
          { label: 'Close Preview Pane', run: function () { closePane(tab); } }
        ]);
      }
    });
    tab.preview = p;
    showSync(tab);
    page.at = { line: lineAt(lineStarts(ta.value), ta.selectionStart), y: Math.round(height / 4) };
    addPane(tab, p);
    paneAdded(tab, p);
    drawPreview(tab);
  }

  function showSync(tab) {
    if (!tab.preview) return;
    var b = tab.preview.sync, on = settings.previewSync;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = 'Scroll the text and the preview together: ' + (on ? 'on' : 'off');
  }

  /* Scrolling both: what is at the same height in both views, measured in
     their parts, belongs together. So the starts meet at the top and the ends
     at the bottom, however long the preview is. */

  // The line (with a fraction) there in the text, or the scroll position that
  // puts `line` there. null if it cannot be told.
  function textPosition(tab, line) {
    var ta = tab.textarea, n = lineStarts(ta.value).length, view = linesInView(tab, n);
    var room = ta.scrollHeight - ta.clientHeight;
    if (!view || room <= 0) return null;
    var end = view.rows ? view.top(n - 1) + view.rows[n - 1].offsetHeight : view.top(n);
    var top = function (i) { return i < n ? view.top(i) : end; };
    var i;
    if (line === undefined) {
      var y = ta.scrollTop / room * end;
      i = view.at(y);
      return Math.min(n, i + (y - top(i)) / (top(i + 1) - top(i)));
    }
    i = Math.max(0, Math.min(n - 1, Math.floor(line)));
    return (top(i) + Math.min(1, line - i) * (top(i + 1) - top(i))) / end * room;
  }

  function syncPreview(tab) {
    var line = textPosition(tab);
    if (line !== null) tab.preview.page.showLine(line, lineStarts(tab.textarea.value).length);
  }

  function textScrolled(tab) {
    var p = tab.preview, ta = tab.textarea;
    if (Math.abs(ta.scrollTop - p.ownTop) < 1.5) return;
    p.ownTop = NaN; // null would count as 0
    // while typing the preview goes to what is typed, see drawPreview()
    if (settings.previewSync && tab === activeTab && Date.now() - tab.changed > 300) syncPreview(tab);
  }

  function previewScrolled(tab) {
    if (!settings.previewSync || tab !== activeTab) return;
    var line = tab.preview.page.lineShown(lineStarts(tab.textarea.value).length);
    var top = line === null ? null : textPosition(tab, line);
    if (top === null) return;
    tab.textarea.scrollTop = top;
    tab.preview.ownTop = tab.textarea.scrollTop;
  }

  // The text selected in the preview, if there is any. inUse: only if the
  // preview has the keyboard
  function copyFromPreview(tab, inUse) {
    var frame = tab.preview && tab.preview.page.frame;
    if (!frame || inUse && document.activeElement !== frame || !String(frame.contentDocument.getSelection())) return false;
    frame.contentDocument.execCommand('copy');
    return true;
  }

  // Where a line of the text in the preview is by now
  function lineNow(tab, line) {
    var old = tab.preview.text, text = tab.textarea.value;
    if (old === text || old === null) return line;
    var same = commonEnds(old, text), starts = lineStarts(old), pos = starts[Math.min(line, starts.length - 1)];
    if (pos > same.head) pos = Math.max(same.head, pos + text.length - old.length);
    return lineAt(lineStarts(text), pos);
  }

  // reload: also the files beside the text
  async function drawPreview(tab, reload) {
    var p = tab.preview, kind = previewKind(tab);
    clearTimeout(p.timer);
    if (!kind) { closePane(tab); return; }
    if (kind === 'markdown' && !await loadMarkdown()) {
      if (tab.preview === p) { closePane(tab); tell('Could not load vendor/markdown-it'); }
      return;
    }
    if (tab.preview !== p) return;
    var ta = tab.textarea, text = ta.value, old = p.text;
    if (old !== null) {
      p.page.remember();
      p.page.at.line = lineNow(tab, p.page.at.line);
    }
    p.text = text;
    p.theme = settings.theme;
    checkPreview(tab);
    var start = performance.now(), html = kind === 'markdown' ? markdownRenderer.render(text) : Preview.markLines(text);
    var rendered = performance.now() - start;
    await p.page.show(html, {
      reload: reload,
      markdown: kind === 'markdown', dark: /dark/i.test(settings.theme), zoom: previewZoom(),
      base: tab.path ? Preview.fileUrl(tab.path) : '', remote: p.remote,
      // what has been edited comes into view
      reveal: old !== null && old !== text ? lineAt(lineStarts(text), ta.selectionStart) : null
    });
    p.cost = rendered + p.page.cost;
  }

  function previewZoom() { return settings.fontSize / 14; }

  var PREVIEW_PAUSE = 500, PREVIEW_MAX_COST = 1000; // ms

  // The text or its language has changed.
  function checkPreview(tab) {
    var p = tab.preview;
    if (!p || p.text === null) return;
    if (!previewKind(tab)) { closePane(tab); return; }
    var other = p.text !== tab.textarea.value, slow = p.cost > PREVIEW_MAX_COST;
    clearTimeout(p.timer);
    p.reload.classList.toggle('stale', other && slow);
    p.reload.title = 'Reload the preview' + (other && slow ? ': the text has changed' : '');
    if (!other || slow || tab !== activeTab) return; // done when it is activated
    var draw = function () {
      if (tab.preview !== p || tab !== activeTab) return;
      // not while something is selected there, perhaps to be copied
      if (p.page.selected()) p.timer = setTimeout(draw, PREVIEW_PAUSE);
      else drawPreview(tab);
    };
    p.timer = setTimeout(draw, Math.max(PREVIEW_PAUSE, 10 * p.cost));
  }

  // The style sheet of another theme has been loaded.
  function themeLoaded() {
    tabs.forEach(function (t) { if (t.preview && t.preview.theme !== settings.theme) drawPreview(t); });
  }

  // View > Open in Browser: the file as it is saved, with its scripts.
  async function openInBrowser(tab) {
    if (previewKind(tab) !== 'html') { tell('Only HTML files can be opened in the browser'); return; }
    if (!tab.path) { tell('Save the file first'); return; }
    var result = await Bridge.openInBrowser(tab.path);
    if (result === 'gone') tell(tab.path + ' does not exist any more');
    else if (result !== 'ok') tell('Could not open the browser');
    else if (tab.dirty) tell('The browser shows the file without your unsaved changes');
  }

  /* ================= printing ================= */

  // The browser prints #paper instead of the page (see @media print in
  // style.css): a copy of the text that exists only while printing. There is
  // one, too, if the printing was started from the browser's own menu.

  function removePaper() {
    ['paper', 'paper-style'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.remove();
    });
  }

  // The part [from, to) of the text, with the numbers of its lines if the
  // editor shows them. What precedes it in its first line leaves a gap.
  function makePaper(tab, from, to) {
    removePaper();
    var text = tab.textarea.value, g = grammarForTab(tab), starts = lineStarts(text);
    if (text.charAt(to - 1) === '\n' && to > from) to--; // not another, empty line
    if (g && tab.hlText !== text) rehighlight(tab, false);
    var colored = g && tab.hlText === text;
    var first = lineAt(starts, from), last = lineAt(starts, to), html = '';
    for (var i = first; i <= last; i++) {
      var end = i + 1 < starts.length ? starts[i + 1] - 1 : text.length;
      var line = text.slice(starts[i], end), cached = tab.lineCache[i];
      var a = i === first ? from - starts[i] : 0, b = i === last ? to - starts[i] : line.length;
      var part;
      if (!colored) part = Highlight.escapeHtml(line.slice(a, b));
      else if (a === 0 && b === line.length) part = cached.html;
      else {
        part = renderTokensHtml(line.slice(a, b), g.tokenizeLine(line, cached.stateIn).tokens.filter(function (t) {
          return t.end > a && t.start < b;
        }).map(function (t) {
          return { start: Math.max(t.start, a) - a, end: Math.min(t.end, b) - a, scope: t.scope };
        }));
      }
      html += '<div class="pl" data-n="' + (i + 1) + '">' +
              (a ? '<span class="before">' + Highlight.escapeHtml(line.slice(0, a)) + '</span>' : '') + (part || ' ') + '</div>';
    }
    var paper = document.createElement('div');
    paper.id = 'paper';
    paper.className = settings.lineNumbers ? 'numbered' : '';
    paper.style.setProperty('--number-width', String(last + 1).length + 'ch');
    paper.innerHTML = html;
    document.body.appendChild(paper);

    var quoted = function (s) { // a CSS string
      return '"' + s.replace(/["\\<\x00-\x1f]/g, function (c) { return '\\' + c.charCodeAt(0).toString(16) + ' '; }) + '"';
    };
    var whole = from === 0 && last === lineAt(starts, text.length - (text.slice(-1) === '\n' ? 1 : 0)) && to >= text.length - 1;
    var style = document.createElement('style');
    style.id = 'paper-style';
    style.textContent = '@page { @top-left { content: ' + quoted(tab.title) + '; font: 9pt sans-serif; }' +
      (whole ? '' : ' @top-right { content: ' + quoted(first === last ? 'line ' + (first + 1) : 'lines ' + (first + 1) + '–' + (last + 1)) +
                    '; font: 9pt sans-serif; }') +
      ' @bottom-center { content: "Page " counter(page) " of " counter(pages); font: 9pt sans-serif; } }';
    document.head.appendChild(style);
    document.title = tab.title; // the name offered for a PDF file
  }

  // File > Print, File > Print Selection
  async function printTab(tab, selected) {
    var ta = tab.textarea, text = ta.value;
    var from = selected ? ta.selectionStart : 0, to = selected ? ta.selectionEnd : text.length;
    if (from === to) { tell(selected ? 'Nothing is selected' : 'Nothing to print'); return; }
    // about 60 lines of 90 characters fit on a page
    var rows = text.slice(from, to).split('\n').reduce(function (n, line) { return n + Math.max(1, Math.ceil(line.length / 90)); }, 0);
    if (rows > 6000 && !await skedDialog({
      title: 'Print',
      message: 'This will take about ' + Math.ceil(rows / 60) + ' pages, and preparing them can take a while.\nPrint them?',
      buttons: [{ label: 'Cancel', value: false }, { label: 'Print…', value: true, primary: true }]
    })) return;
    if (tab !== activeTab || ta.value !== text) return;
    makePaper(tab, from, to);
    window.print(); // most browsers come back when their dialog is closed
    ta.focus();
  }

  function initPrinting() {
    window.addEventListener('beforeprint', function () {
      if (activeTab && !document.getElementById('paper')) makePaper(activeTab, 0, activeTab.textarea.value.length);
    });
    window.addEventListener('afterprint', function () {
      removePaper();
      updateTitle();
    });
  }

  // The undo step nearest to the current one with this text, those before it
  // first; or -1
  function undoStepWith(tab, text) {
    var steps = tab.undoStack, i;
    for (i = tab.undoPos; i >= 0; i--) if (steps[i].text === text) return i;
    for (i = tab.undoPos + 1; i < steps.length; i++) if (steps[i].text === text) return i;
    return -1;
  }

  // The file of a tab as it is now: { bytes, stamp }, or null if unreadable
  async function readTabFile(tab) {
    try {
      if (tab.path) return await Bridge.openByPath(tab.path);
      return await Bridge.openByHandle(tab.handle);
    } catch (e) { return null; }
  }

  // Lines that show whether the encoding is right: those with characters
  // other than ASCII, if there are any
  function encodingSample(text) {
    var telling = /[^\n]*[^\x00-\x7F][^\n]*/g, lines = [], m;
    while (lines.length < 8 && (m = telling.exec(text))) {
      var at = Math.max(0, m[0].search(/[^\x00-\x7F]/) - 30);
      lines.push((at ? '…' : '') + m[0].slice(at, at + 200));
    }
    return lines.length ? lines.join('\n') : text.slice(0, 2000).split('\n').slice(0, 8).join('\n');
  }

  // File > Reopen with Encoding: reads the file of the tab again
  async function reopenWithEncoding(tab) {
    if (!tab.path && !tab.handle) { tell('This tab has no file yet'); return; }
    var hold = !diskCheck.running; // as in revertTab
    if (hold) diskCheck.running = true;
    try {
      var f = await readTabFile(tab);
      if (tabs.indexOf(tab) === -1 || modalOpen()) return;
      if (!f) { tell('Could not read ' + (tab.path || tab.title) + ' — nothing was changed'); return; }
      var content = document.createElement('div');
      content.className = 'encodings';
      var list = content.appendChild(document.createElement('select'));
      list.size = 8;
      list.setAttribute('aria-label', 'Encoding');
      var add = function (name, use) {
        var o = list.appendChild(document.createElement('option'));
        o.value = name;
        o.textContent = name + (use ? ' (' + use + ')' : '');
        o.selected = name === tab.encoding;
      };
      ['UTF-8', 'UTF-16 LE', 'UTF-16 BE'].forEach(function (name) { add(name); });
      add('Windows-1252', 'Western European');
      Object.keys(CODE_PAGES).forEach(function (name) { add(name, CODE_PAGES[name][1]); });
      var sample = content.appendChild(document.createElement('pre'));
      var answer = skedDialog({
        title: 'Reopen with Encoding',
        message: 'Which encoding is "' + tabLabel(tab) + '" in?\n\n' +
                 (tab.dirty ? 'The unsaved changes will be lost, and the Undo history will be cleared.'
                            : 'The Undo history will be cleared.'),
        content: content,
        buttons: [{ label: 'Cancel', value: null, primary: tab.dirty }, { label: 'Reopen', value: true, primary: !tab.dirty }]
      });
      var reopen = Array.from(content.parentNode.querySelectorAll('.sked-dialog-buttons button')).pop();
      var preview = function () {
        var dec = decodeAs(f.bytes, list.value);
        sample.textContent = dec ? encodingSample(dec.text) : 'The file is not valid ' + list.value + '.';
        reopen.disabled = !dec;
      };
      list.addEventListener('change', preview);
      preview();
      list.focus();
      if (!await answer) return;
      f = await readTabFile(tab); // it may have changed while the dialog was open
      if (tabs.indexOf(tab) === -1) return;
      var dec = f && decodeAs(f.bytes, list.value);
      if (!dec) { tell('Could not read ' + (tab.path || tab.title) + ' as ' + list.value + ' — nothing was changed'); return; }
      tab.stamp = f.stamp === undefined ? null : f.stamp;
      reloadTab(tab, dec);
      initUndo(tab);
      setMessage('Reopened as ' + encodingName(tab) + (dec.mixedEol ? openNote(dec) : ''));
    } finally {
      if (hold) {
        diskCheck.running = false;
        if (diskCheck.again) setTimeout(checkDisk, 0);
      }
    }
  }

  // File > Revert Tab to Saved: the text as it is in the file now. There is
  // nothing to undo then; but if the undo history went through that text, the
  // steps after it can be redone.
  async function revertTab(tab) {
    if (!tab.path && !tab.handle) { tell('This tab has no file yet'); return; }
    var hold = !diskCheck.running; // no question about a file that is just being read
    if (hold) diskCheck.running = true;
    try {
      for (;;) {
        var f = await readTabFile(tab);
        if (tabs.indexOf(tab) === -1 || modalOpen()) return; // closed or asked about meanwhile
        if (!f) { tell('Could not read ' + (tab.path || tab.title) + ' — nothing was changed'); return; }
        var dec = decodeAgain(f.bytes, tab.savedFormat), step = undoStepWith(tab, dec.text);
        var redoable = step !== -1 && step < tab.undoStack.length - 1;
        if (!await skedDialog({
          title: 'Revert Tab to Saved',
          message: 'Go back to the text of "' + tabLabel(tab) + '" in its file?\n\n' +
                   (redoable ? 'Redo will be available afterwards, for the changes made after that text.'
                             : 'Redo will not be available afterwards' + (tab.dirty ? ': the unsaved changes will be lost.' : '.')) +
                   '\nThe Undo history will be cleared.',
          buttons: [{ label: 'Cancel', value: false, primary: true }, { label: 'Revert', value: true }]
        })) return;
        // written while it asked: what it said may be wrong by now
        if (!tab.path || !f.stamp) break;
        var now = await Bridge.fileStamp(tab.path);
        if (now === null || now === f.stamp) break;
      }
      if (tabs.indexOf(tab) === -1) return;
      var steps = redoable ? tab.undoStack.slice(step) : null;
      tab.stamp = f.stamp === undefined ? null : f.stamp;
      reloadTab(tab, dec);
      initUndo(tab);
      if (steps) tab.undoStack = tab.undoStack.concat(steps.slice(1));
      setMessage('Reverted to the saved file' + openNote(dec));
    } finally {
      if (hold) {
        diskCheck.running = false;
        if (diskCheck.again) setTimeout(checkDisk, 0);
      }
    }
  }

  /* ================= moving a tab to a separate window ================= */

  // The undo steps, newest first, each as its difference to the next newer
  // one: [equal at the start, equal at the end, text between, selection]. The
  // oldest ones stay behind if all of them would take too long or too much
  // space. null if not even the current state fits in. A difference is worked
  // out once and kept with its step: recovery needs them after every edit.
  var PACK_MOVE = { compared: 2e8, chars: 1e7 };
  var PACK_RECOVERY = { compared: 3e7, chars: 1e6 }; // what is left out by the
                      // first limit gets in the next time

  function packUndo(tab, limit) {
    var stack = tab.undoStack, compared = 0, chars = 0, steps = [];
    var newest = stack[stack.length - 1].text;
    for (var i = stack.length - 1; i >= 0; i--) {
      var step = stack[i], next = stack[i + 1] || step;
      if (!step.diff || step.diff.next !== next) {
        if (compared > limit.compared) break;
        var same = commonEnds(step.text, next.text);
        compared += step.text.length;
        step.diff = { next: next, head: same.head, tail: same.tail,
                      between: step.text.slice(same.head, step.text.length - same.tail) };
      }
      chars += step.diff.between.length;
      if (chars > limit.chars) break;
      steps.push([step.diff.head, step.diff.tail, step.diff.between, step.s, step.e]);
    }
    var pos = stack.length - 1 - tab.undoPos; // counted from the newest one
    if (pos >= steps.length) return null;
    return { newest: newest === tab.textarea.value ? null : newest, pos: pos, steps: steps };
  }

  // Returns whether the history could be used.
  function unpackUndo(tab, undo) {
    if (!undo) return false;
    var next = undo.newest === null ? tab.textarea.value : undo.newest;
    var stack = undo.steps.map(function (s) {
      next = next.slice(0, s[0]) + s[2] + next.slice(next.length - s[1]);
      return { text: next, s: s[3], e: s[4] };
    }).reverse();
    var pos = stack.length - 1 - undo.pos;
    if (!stack[pos] || stack[pos].text !== tab.textarea.value) return false;
    tab.undoStack = stack;
    tab.undoPos = pos;
    return true;
  }

  // Which text is the saved one, so that undoing back to it is noticed after a
  // recovery, too: { step } = this undo step, counted from the newest one, or
  // { diff } = its difference to the current text. null if it is not known.
  function packSaved(tab, undo) {
    var saved = tab.savedText;
    if (saved === null || (tab.path && typeof tab.stamp !== 'string')) return null;
    var stack = tab.undoStack, count = undo ? undo.steps.length : 0;
    for (var i = 0; i < count; i++) {
      var step = stack[stack.length - 1 - i];
      if (step.text.length !== saved.length) continue;
      // comparing long texts takes time: remember the answer
      if (!step.saved || step.saved.text !== saved) step.saved = { text: saved, same: step.text === saved };
      if (step.saved.same) return { step: i, format: tab.savedFormat };
    }
    var same = commonEnds(saved, tab.textarea.value);
    var between = saved.slice(same.head, saved.length - same.tail);
    if (between.length > PACK_RECOVERY.chars) return null;
    return { diff: [same.head, same.tail, between], format: tab.savedFormat };
  }

  function unpackSaved(tab, saved, hasUndo) {
    if (!saved || typeof saved.format !== 'string') return;
    var text = tab.textarea.value;
    if (saved.diff) {
      text = text.slice(0, saved.diff[0]) + saved.diff[2] + text.slice(text.length - saved.diff[1]);
    } else {
      var step = hasUndo && tab.undoStack[tab.undoStack.length - 1 - saved.step];
      if (!step) return;
      text = step.text;
    }
    tab.savedText = text;
    tab.savedFormat = saved.format;
    if (!isDirty(tab)) tab.savedText = null; // only unsaved work is stored: something is wrong
  }

  function packTab(tab) {
    var ta = tab.textarea;
    return { title: tab.title, path: tab.path, text: ta.value, encoding: tab.encoding, eol: tab.eol,
             bom: tab.bom, mixedEol: tab.mixedEol, stamp: tab.stamp, grammarOverride: tab.grammarOverride,
             savedText: tab.savedText === ta.value ? true : tab.savedText, savedFormat: tab.savedFormat,
             changed: tab.changed, undo: packUndo(tab, PACK_MOVE), view: packView(tab) };
  }

  function packView(tab) {
    var ta = tab.textarea;
    return { start: ta.selectionStart, end: ta.selectionEnd, direction: ta.selectionDirection,
             top: tab.scrollTop, left: tab.scrollLeft };
  }

  // The tab must be the visible one: others cannot be scrolled.
  function restoreView(tab, view) {
    if (!view) return;
    tab.textarea.setSelectionRange(view.start, view.end, view.direction);
    tab.textarea.scrollTop = tab.scrollTop = view.top;
    tab.textarea.scrollLeft = tab.scrollLeft = view.left;
    updateBracketMatch(tab);
  }

  // The title of a tab that comes from another window. An "untitled-3" gets
  // another number if there is one already, and no new document its name.
  function freeTitle(d) {
    var parts = /^untitled-(\d+)(.*)$/.exec(d.title);
    if (d.path || !parts) return d.title;
    untitledCounter = Math.max(untitledCounter, +parts[1]);
    if (!tabs.some(function (t) { return t.title === d.title; })) return d.title;
    return 'untitled-' + (untitledCounter + 1) + parts[2]; // createTab() counts it
  }

  async function moveTabOut(tab) {
    if (tabs.length < 2 || modalOpen()) return;
    activateTab(tab);
    dialogVeil(true); // nothing may change meanwhile
    setMessage('Moving ' + tab.title + ' to a separate window…');
    var moved = false;
    try {
      moved = await Bridge.moveOut(JSON.stringify(packTab(tab)));
      if (moved) {
        removeTab(tab);
        recoverySyncNow(); // unsaved text belongs to the other window now
      }
    } finally { dialogVeil(false); }
    setMessage(moved ? 'Moved ' + tab.title + ' to a separate window'
                     : 'Could not open a separate window — ' + tab.title + ' stays here');
  }

  // The other side, in the new window. Resolves to false if the old window has
  // given up waiting and kept the tab.
  async function takeMovedTab(d) {
    if (!d) return false;
    var tab = createTab({ title: freeTitle(d), changed: d.changed, path: d.path, text: d.text, encoding: d.encoding, eol: d.eol,
                          bom: d.bom, mixedEol: d.mixedEol, stamp: d.stamp, grammarOverride: d.grammarOverride });
    tab.savedText = d.savedText === true ? tab.textarea.value : d.savedText;
    tab.savedFormat = d.savedFormat;
    unpackUndo(tab, d.undo);
    updateDirty(tab);
    if ((tab.dirty && !await recoverySyncNow()) || !await Bridge.movedDone()) {
      removeTab(tab);
      await recoverySyncNow();
      return false;
    }
    restoreView(tab, d.view);
    autoPreview(tab);
    return true;
  }

  /* ================= find & replace ================= */

  // Ctrl+F and Ctrl+H; also switches the open bar between the two.
  function openFind(withReplace) {
    var tab = activeTab;
    if (!tab) return;
    var bar = document.getElementById('findbar');
    var input = document.getElementById('find-text');
    var ta = tab.textarea;
    if (!findState.visible || document.activeElement === ta) {
      findState.origin = findState.placed = ta.selectionStart;
      // search for the selected text, unless it is what was found last
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (sel && sel.indexOf('\n') === -1 && currentMatch(tab) === -1) {
        input.value = settings.findRegexp ? Search.escapeRegExp(sel) : sel;
      }
    }
    findState.visible = true;
    bar.classList.add('visible');
    bar.classList.toggle('replace', withReplace);
    input.focus(); input.select();
    refreshFind(false);
  }

  function closeFind() {
    findState.visible = false;
    clearTimeout(findState.timer);
    findState.timer = null;
    document.getElementById('findbar').classList.remove('visible');
    tabs.forEach(drawMarks);
    focusTab();
  }

  // What the bar asks for. Which characters make a word depends on the
  // language: see wordChars() in highlight.js.
  function findQuery(tab) {
    var g = grammarForTab(tab);
    return { needle: document.getElementById('find-text').value, matchCase: settings.findCase,
             wholeWord: settings.findWord, regexp: settings.findRegexp,
             wordChars: g ? g.wordChars() : '' };
  }

  /* Regular expressions run in a worker (ui/search.js) and are stopped after
     FIND_TIME_LIMIT_MS: some take practically forever. Everything else, and
     browsers without workers, get the result at once. */
  var FIND_TIME_LIMIT_MS = 2000;
  var workersFail = !window.Worker;

  function stopSearch() {
    var job = findState.job;
    if (!job) return;
    clearTimeout(job.timer);
    job.worker.terminate();
    findState.job = null;
  }

  // Runs message {op, query, text, ...} and calls done(result). Only one
  // search runs at a time: a new one replaces it.
  function runSearch(message, done) {
    stopSearch();
    function here() {
      done(message.op === 'replace' ? Search.replaceAll(message.query, message.text, message.template, message.pos)
                                    : Search.findAll(message.query, message.text));
    }
    if (!message.query.regexp || workersFail) { here(); return; }
    var worker = findState.worker;
    findState.worker = null;
    try {
      if (!worker) worker = new Worker(rootUrl('ui/search.js'));
    } catch (e) { workersFail = true; here(); return; }
    var job = findState.job = { worker: worker };
    job.timer = setTimeout(function () {
      stopSearch();
      done({ error: 'Takes too long, stopped' });
    }, FIND_TIME_LIMIT_MS);
    worker.onmessage = function (e) {
      clearTimeout(job.timer);
      findState.job = null;
      findState.worker = worker;
      done(e.data);
    };
    worker.onerror = function () { stopSearch(); workersFail = true; here(); };
    worker.postMessage(message);
  }

  function resultsFor(tab, key) {
    var r = findState.results;
    return r && r.key === key && r.text === tab.textarea.value ? r : null;
  }

  // Calls done(results) for the bar's query and the tab's current text.
  function withResults(tab, done) {
    var query = findQuery(tab), key = JSON.stringify(query);
    var known = resultsFor(tab, key);
    if (known) { done(known); return; }
    var job = findState.job, text = tab.textarea.value;
    if (job && job.key === key && job.text === text) { job.waiting.push(done); return; }
    var waiting = [done];
    runSearch({ op: 'find', query: query, text: text }, function (r) {
      if (!r.starts) r.starts = r.ends = [];
      r.key = key;
      r.text = text;
      findState.results = r;
      waiting.forEach(function (fn) { fn(r); });
    });
    job = findState.job;
    if (job) { job.key = key; job.text = text; job.waiting = waiting; }
  }

  // Index of the first match that starts at pos or later (or: ends after pos).
  function firstMatch(list, pos) {
    var lo = 0, hi = list.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (list[mid] < pos) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  // Index of the match that is selected, or -1.
  function currentMatch(tab) {
    var r = findState.results, ta = tab.textarea;
    if (!r || r.text !== ta.value) return -1;
    var i = firstMatch(r.starts, ta.selectionStart);
    return r.starts[i] === ta.selectionStart && r.ends[i] === ta.selectionEnd ? i : -1;
  }

  function selectMatch(tab, r, i) {
    tab.textarea.setSelectionRange(r.starts[i], r.ends[i]);
    findState.placed = r.starts[i];
    scrollCaretIntoView(tab);
    updateStatus();
  }

  // Search again; jump: select the first match from where the user started.
  function refreshFind(jump) {
    clearTimeout(findState.timer);
    findState.timer = null;
    var tab = activeTab;
    if (!findState.visible || !tab) return;
    withResults(tab, function (r) {
      if (tab !== activeTab || r.text !== tab.textarea.value) return;
      var pos = tab.textarea.selectionStart;
      if (pos !== findState.placed) findState.origin = findState.placed = pos; // moved by the user
      if (jump && r.starts.length) {
        var i = firstMatch(r.starts, findState.origin);
        selectMatch(tab, r, i < r.starts.length ? i : 0);
      } else {
        showFind(tab);
      }
    });
  }

  // Called by updateStatus(), that is after everything that changes the text,
  // the caret, the language or the active tab.
  function updateFind() {
    if (!findState.visible) return;
    var tab = activeTab;
    if (!tab) { closeFind(); return; }
    if (resultsFor(tab, JSON.stringify(findQuery(tab)))) { showFind(tab); return; }
    if (findState.timer && findState.typing) return;
    clearTimeout(findState.timer);
    findState.typing = false;
    findState.timer = setTimeout(refreshFind, tab.textarea.value.length > 300000 ? 300 : 60, false);
  }

  // Show the results: count, color of the field and marks.
  function showFind(tab) {
    var r = findState.results, n = r.starts.length;
    var needle = document.getElementById('find-text').value;
    var cur = currentMatch(tab);
    var count = document.getElementById('find-count');
    count.textContent = !needle ? '' : r.error ? r.error : !n ? 'No results'
      : cur === -1 ? n + ' found' : (cur + 1) + ' of ' + n;
    count.title = r.error || '';
    document.getElementById('find-text').parentNode.classList.toggle('nomatch', !!needle && !n);
    drawMarks(tab);
  }

  // Mark the matches behind the text: all of them in pale orange (if wanted),
  // the selected one darker, since a selection does not show while the
  // keyboard is in the find bar. Only the lines on the screen and a screenful
  // around them are drawn, however long the text is.
  function drawMarks(tab) {
    var r = findState.results, ta = tab.textarea;
    drawOverview(tab);
    tab.marksDrawn = null;
    if (!findState.visible || tab !== activeTab || !r || !r.starts.length) {
      if (tab.marksRows.firstChild) tab.marksRows.textContent = '';
      return;
    }
    if (r.text !== ta.value) return; // the next search is on its way
    var starts = lineStarts(r.text), n = starts.length, view = linesInView(tab, n);
    if (!view) { tab.marksRows.textContent = ''; return; }
    var rows = view.rows, top = view.top, first = view.first, last = view.last;
    tab.marksDrawn = view;
    var cur = currentMatch(tab), html = '', k = firstMatch(r.ends, starts[first]);
    for (var line = first; line <= last && k < r.starts.length; line++) {
      var from = starts[line], end = line + 1 < n ? starts[line + 1] - 1 : r.text.length;
      var row = '', pos = from;
      for (; k < r.starts.length && r.starts[k] <= end; k++) {
        var s = Math.max(from, r.starts[k]), e = Math.min(end, r.ends[k]);
        var empty = r.starts[k] === r.ends[k];
        // [a-z]* also matches the nothing between all other characters: such
        // an empty match shows, as a thin line, only while it is the current one
        if (k === cur ? e > s || empty : e > s && settings.findMarkAll) {
          row += Highlight.escapeHtml(r.text.slice(pos, s)) + '<mark' +
                 (k === cur ? ' class="current' + (empty ? ' empty' : '') + '"' : '') +
                 '>' + Highlight.escapeHtml(r.text.slice(s, e)) + '</mark>';
          pos = e;
        }
        if (r.ends[k] > end) break; // goes on in the next line
      }
      // wrapping depends on the whole line
      if (row) html += '<div style="top:' + top(line) + 'px">' + row + (rows ? Highlight.escapeHtml(r.text.slice(pos, end)) : '') + '</div>';
    }
    tab.marksRows.innerHTML = html;
  }

  /* Where in the text the matches are: a transparent strip along the scroll
     bar, with a line for each match and a shaded area for the part in view.
     Matches close to each other share a line, the longer the more there are;
     a darker piece of it stands for the current one, the first at the left.
     The shaded area lies beside the thumb of the scroll bar and has its size.
     Browsers do not tell where that is; these are the measures of Edge: */
  function scrollTrack(ta) {
    var bar = Math.max(0, ta.offsetWidth - ta.clientWidth);
    var end = bar >= 17 ? bar : Math.round(bar * 1.25); // arrow button; 17: before Windows 11
    var size = Math.max(1, ta.clientHeight - 2 * end);
    var thumb = Math.min(size, Math.max(bar >= 17 ? 17 : 16, size * ta.clientHeight / ta.scrollHeight));
    return { bar: bar, start: end, size: size, thumb: thumb, range: ta.scrollHeight - ta.clientHeight };
  }

  var OVERVIEW_ROW = 2; // pixels, see .overview in style.css
  var OVERVIEW_WIDTH = 16;

  function drawOverview(tab) {
    var o = tab.overview, r = findState.results, ta = tab.textarea;
    var shown = findState.visible && tab === activeTab && settings.findMarkAll && r && r.starts.length;
    if (shown && r.text !== ta.value) return; // the next search is on its way
    var track = shown ? scrollTrack(ta) : null;
    var starts = shown ? lineStarts(r.text) : null;
    var view = shown && track.range > 1 ? linesInView(tab, starts.length) : null;
    o.el.classList.toggle('visible', !!view);
    if (!view) { o.results = null; o.hits.textContent = ''; return; }
    var cur = currentMatch(tab);
    var key = [ta.clientWidth, ta.clientHeight, ta.scrollHeight, settings.fontSize, settings.wordWrap].join();
    var same = o.results === r && o.drawn === key;
    if (same && o.current === cur) return;
    o.results = r;
    o.drawn = key;
    o.current = cur;
    o.track = track;
    o.el.style.right = track.bar + 'px';
    o.el.style.height = ta.clientHeight + 'px';
    o.view.style.top = track.start + 'px';
    o.view.style.height = track.thumb + 'px';
    o.el.style.setProperty('--view-travel', (track.size - track.thumb) + 'px');

    // a match in the middle of the window is in the middle of the shaded area
    var lh = lineHeightPx(), perPixel = (track.size - track.thumb) / track.range;
    var rowOf = function (i, line) { // match i, which starts in that line
      var y = view.top(line) + lh / 2 + 4; // 4: padding
      if (view.rows) { // about where in a wrapped line
        var end = line + 1 < starts.length ? starts[line + 1] : r.text.length + 1;
        y += (r.starts[i] - starts[line]) / (end - starts[line]) * (view.rows[line].offsetHeight - lh);
      }
      y = track.thumb / 2 + (y - ta.clientHeight / 2) * perPixel;
      return Math.floor(Math.max(0, Math.min(track.size - 1, y)) / OVERVIEW_ROW);
    };
    if (!same) { // there may be very many: count them only once
      o.counts = [];
      o.first = []; // number of the first match in each row
      for (var i = 0, line = 0; i < r.starts.length; i++) {
        if (r.starts[i] === r.ends[i]) continue; // not marked in the text either
        while (line + 1 < starts.length && starts[line + 1] <= r.starts[i]) line++;
        var row = rowOf(i, line);
        if (!o.counts[row]) { o.counts[row] = 0; o.first[row] = i; }
        o.counts[row]++;
      }
    }
    var counts = o.counts.slice(), most = 5, html = '';
    var curRow = cur === -1 ? -1 : rowOf(cur, firstMatch(starts, r.starts[cur] + 1) - 1);
    if (curRow !== -1 && !counts[curRow]) counts[curRow] = 1; // an empty match
    counts.forEach(function (n) { most = Math.max(most, n); });
    counts.forEach(function (n, at) {
      var width = Math.round(5 + (OVERVIEW_WIDTH - 5) * Math.sqrt((n - 1) / (most - 1)));
      var piece = '';
      if (at === curRow) {
        var before = 0, long = n === 1 ? width : Math.max(4, width / n);
        for (var j = o.first[at]; j < cur; j++) if (r.starts[j] !== r.ends[j]) before++;
        piece = '<b style="left:' + (n === 1 ? 0 : (width - long) * Math.min(1, before / (n - 1))).toFixed(1) +
                'px;width:' + long.toFixed(1) + 'px"></b>';
      }
      html += '<div style="top:' + (track.start + at * OVERVIEW_ROW) + 'px;width:' + width + 'px">' + piece + '</div>';
    });
    o.hits.innerHTML = html;
    placeView(tab);
  }

  // Without CSS_SCROLL_SYNC, move the shaded area along.
  function placeView(tab) {
    var o = tab.overview;
    if (CSS_SCROLL_SYNC || !o.results) return;
    o.view.style.transform = 'translateY(' +
      tab.textarea.scrollTop / o.track.range * (o.track.size - o.track.thumb) + 'px)';
  }

  // The lines on the screen and a screenful around them, of the n lines of a
  // tab: { first, last, top(line) = its y position, rows = the measured rows
  // with word wrap, above, below = scroll positions this is good for }. Null
  // while the measured rows are not those of the current text.
  function linesInView(tab, n) {
    var ta = tab.textarea, lh = Math.round(settings.fontSize * 1.35);
    var rows = settings.wordWrap ? tab.rows : null;
    if (rows && rows.length !== n) return null;
    var top = function (i) { return rows ? rowTop(rows[i]) - rowTop(rows[0]) : i * lh; };
    var lineAtY = function (y) {
      if (!rows) return Math.max(0, Math.min(n - 1, Math.floor(y / lh)));
      var lo = 0, hi = n - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (top(mid) <= y) lo = mid; else hi = mid - 1; }
      return lo;
    };
    var h = ta.clientHeight;
    var first = lineAtY(ta.scrollTop - h), last = lineAtY(ta.scrollTop + 2 * h);
    return { first: first, last: last, at: lineAtY, top: top, rows: rows,
             above: first ? ta.scrollTop - h : -1, below: last < n - 1 ? ta.scrollTop + 2 * h : Infinity };
  }

  // Is it time to draw the lines around the new scroll position?
  function scrolledAway(tab, view) {
    var ta = tab.textarea;
    return !!view && (ta.scrollTop < view.above + ta.clientHeight / 2 ||
                      ta.scrollTop + ta.clientHeight * 1.5 > view.below);
  }

  // View > White Space and Non-ASCII Characters: dots for spaces, arrows for
  // tabs, grey rectangles around other characters than ASCII. Like the marks
  // these are invisible copies of the lines, but above the text, so that they
  // show in a selection, too. The text itself never changes.
  function drawSigns(tab) {
    tab.signsDrawn = null;
    var kinds = [];
    if (settings.showWhiteSpace) kinds.push(' +', '\\t');
    if (settings.showNonAscii) kinds.push('[^\\x00-\\x7F]+');
    var text = tab.textarea.value, starts = lineStarts(text), n = starts.length;
    var view = kinds.length && tab === activeTab ? linesInView(tab, n) : null;
    if (!view) {
      if (tab.signsRows.firstChild) tab.signsRows.textContent = '';
      return;
    }
    tab.signsDrawn = view;
    var re = new RegExp(kinds.join('|'), 'g'), html = '', count = 0;
    for (var i = view.first; i <= view.last && count < MAX_SIGNS; i++) {
      var line = text.slice(starts[i], i + 1 < n ? starts[i + 1] - 1 : text.length);
      var row = '', pos = 0, m;
      re.lastIndex = 0;
      while (count < MAX_SIGNS && (m = re.exec(line))) {
        var c = m[0].charAt(0);
        row += Highlight.escapeHtml(line.slice(pos, m.index)) +
               (c === ' ' ? '<span class="sp" data-dots="' + new Array(m[0].length + 1).join('\u00B7') + '">'
                : c === '\t' ? '<span class="ht">' : '<span class="na">') +
               Highlight.escapeHtml(m[0]) + '</span>';
        pos = re.lastIndex;
        count++;
      }
      // wrapping depends on the whole line
      if (row) html += '<div style="top:' + view.top(i) + 'px">' + row + (view.rows ? Highlight.escapeHtml(line.slice(pos)) : '') + '</div>';
    }
    tab.signsRows.innerHTML = html;
  }

  // Select the next or previous match. skipEmpty: not an empty one at the
  // caret, which a replacement has just dealt with.
  function findNext(backwards, skipEmpty) {
    var tab = activeTab;
    var needle = document.getElementById('find-text').value;
    if (!tab || !needle) return;
    withResults(tab, function (r) {
      var ta = tab.textarea;
      if (tab !== activeTab || r.text !== ta.value) return;
      var n = r.starts.length;
      if (!n) {
        if (findState.visible) showFind(tab);
        else tell(r.error || 'Cannot find "' + needle + '"');
        return;
      }
      var i = currentMatch(tab);
      if (backwards) i = (i !== -1 ? i : firstMatch(r.starts, ta.selectionStart)) - 1;
      else if (i !== -1 && !skipEmpty) i++;
      else {
        i = firstMatch(r.starts, ta.selectionEnd);
        if (skipEmpty && r.starts[i] === ta.selectionEnd && r.ends[i] === ta.selectionEnd) i++;
      }
      i = (i + n) % n;
      findState.origin = r.starts[i];
      selectMatch(tab, r, i);
    });
  }

  // Replace the selected match and go to the next; select one first if none is.
  function replaceOne() {
    var tab = activeTab;
    if (!tab) return;
    withResults(tab, function (r) {
      var ta = tab.textarea;
      if (tab !== activeTab || r.text !== ta.value) return;
      var i = currentMatch(tab);
      var text = i === -1 ? null : Search.replacementAt(findQuery(tab), r.text,
        document.getElementById('replace-text').value, r.starts[i]);
      if (text === null) { findNext(false); return; }
      ta.setRangeText(text, r.starts[i], r.ends[i], 'end');
      onTabInput(tab);
      findNext(false, true);
    });
  }

  function replaceAll() {
    var tab = activeTab;
    if (!tab) return;
    var ta = tab.textarea, text = ta.value, query = findQuery(tab);
    if (!query.needle) return;
    runSearch({ op: 'replace', query: query, text: text, pos: ta.selectionStart,
                template: document.getElementById('replace-text').value }, function (r) {
      if (ta.value !== text || tabs.indexOf(tab) === -1) return;
      if (r.error) { tell(r.error); return; }
      if (r.count) {
        var top = ta.scrollTop, left = ta.scrollLeft;
        ta.value = r.text;
        ta.setSelectionRange(r.pos, r.pos); // the caret and the view stay where they were
        ta.scrollTop = top;
        ta.scrollLeft = left;
        onTabInput(tab);
      }
      setMessage('Replaced ' + r.count + ' occurrence' + (r.count === 1 ? '' : 's'));
    });
  }

  /* ================= editor key handling ================= */

  function onEditorKeydown(e, tab) {
    noteCaret(tab);
    if (e.key === 'Tab') {
      e.preventDefault();
      handleTabKey(tab, e.shiftKey);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.ctrlKey && !e.altKey && !e.metaKey) {
      moveByWord(tab, e);
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      deleteWord(tab, e);
    } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      startNewLine(tab, e);
    } else if (e.key === 'Backspace' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      deleteIndent(tab, e);
    }
  }

  /* Auto Indent (status bar > Spaces): Enter, Backspace in the indentation and
     a } at the start of a line follow the rules in indent.js. Only the line of
     the caret ever changes. Null, and all three do what the browser does: if it
     is switched off, in languages without such a rule ("indent" in the grammar
     file) and in texts too large for colors. */
  function autoIndentDoc(tab) {
    var g = grammarForTab(tab), text = tab.textarea.value;
    return settings.autoIndent && g && g.json.indent && text.length <= MAX_HIGHLIGHT_CHARS ? indentDoc(tab, g) : null;
  }

  // The text of the tab, as the functions in indent.js want it.
  function indentDoc(tab, g) {
    var text = tab.textarea.value;
    if (tab.hlText !== text || tab.hlGrammar !== g) rehighlight(tab, false);
    return { text: text, starts: lineStarts(text), real: realBracketsOf(tab), grammar: g,
             state: function (line) { return tab.lineCache[line].stateIn; },
             size: settings.indentSize, tabSize: settings.tabSize };
  }

  // The blanks before the caret if there is nothing else in the line, or null.
  function blanksBefore(ta) {
    var a = ta.selectionStart, before = ta.value.slice(a ? ta.value.lastIndexOf('\n', a - 1) + 1 : 0, a);
    return /\S/.test(before) ? null : before;
  }

  // Enter; Shift+Enter is left to the browser: a new line without indentation.
  function startNewLine(tab, e) {
    var doc = autoIndentDoc(tab), ta = tab.textarea;
    if (!doc) return;
    var a = ta.selectionStart, b = ta.selectionEnd, text = doc.text, blanks = blanksBefore(ta);
    var eol = text.indexOf('\n', b), rest = text.slice(b, eol === -1 ? text.length : eol);
    var above = blanks !== null && /\S/.test(rest); // an empty line above this one, which stays as it is
    var indent = above ? blanks : Indent.newLine(doc, a, rest);
    e.preventDefault();
    // no blanks stay in an empty line, nor in front of what moves down
    ta.setRangeText('\n' + indent, a - (blanks || '').length, above ? b : b + /^[ \t]*/.exec(rest)[0].length, 'end');
    onTabInput(tab);
    scrollCaretIntoView(tab);
  }

  function deleteIndent(tab, e) {
    var ta = tab.textarea, a = ta.selectionStart;
    var doc = a === ta.selectionEnd && blanksBefore(ta) && autoIndentDoc(tab);
    var indent = doc ? Indent.back(doc, a) : null;
    if (indent === null) return;
    e.preventDefault();
    ta.setRangeText(indent, a - blanksBefore(ta).length, a, 'end');
    onTabInput(tab);
    scrollCaretIntoView(tab);
  }

  function typeClosingBrace(tab, e) {
    var ta = tab.textarea, a = ta.selectionStart;
    var doc = a === ta.selectionEnd && blanksBefore(ta) && !e.isComposing && autoIndentDoc(tab);
    var indent = doc ? Indent.closing(doc, a) : null;
    if (indent === null) return;
    e.preventDefault();
    ta.setRangeText(indent + '}', a - blanksBefore(ta).length, a, 'end');
    onTabInput(tab);
    scrollCaretIntoView(tab);
  }

  // The / of an end tag of HTML that starts a line.
  function typeEndTag(tab, e) {
    var ta = tab.textarea, a = ta.selectionStart, from = a ? ta.value.lastIndexOf('\n', a - 1) + 1 : 0;
    var doc = a === ta.selectionEnd && /^[ \t]+<$/.test(ta.value.slice(from, a)) && !e.isComposing && autoIndentDoc(tab);
    var indent = doc ? Indent.endTag(doc, a) : null;
    if (indent === null) return;
    e.preventDefault();
    ta.setRangeText(indent + '</', from, a, 'end');
    onTabInput(tab);
    scrollCaretIntoView(tab);
  }

  // Ctrl+Backspace and Ctrl+Delete delete as far as Ctrl+Left and Ctrl+Right
  // go, but from within the indentation only back to the start of the line. A
  // selection, and words in plain text, are left to the browser.
  function deleteWord(tab, e) {
    var g = grammarForTab(tab), ta = tab.textarea, pos = ta.selectionStart;
    if (!g || pos !== ta.selectionEnd) return;
    e.preventDefault();
    var text = ta.value, back = e.key === 'Backspace';
    var to = Search.wordStop(text, pos, back, g.wordChars());
    if (back && to < pos - 1 && text.charAt(to) === '\n') to++;
    if (to === pos) return;
    ta.setRangeText('', Math.min(pos, to), Math.max(pos, to), 'end');
    onTabInput(tab); // one undo step
    scrollCaretIntoView(tab);
  }

  // Ctrl+Left and Ctrl+Right, with Shift extending the selection: by the words
  // of the language, as in the find bar. In plain text the browser does it.
  function moveByWord(tab, e) {
    var g = grammarForTab(tab), ta = tab.textarea;
    if (!g) return;
    e.preventDefault();
    var back = ta.selectionDirection === 'backward';
    var fixed = back ? ta.selectionEnd : ta.selectionStart;
    var to = Search.wordStop(ta.value, back ? ta.selectionStart : ta.selectionEnd, e.key === 'ArrowLeft', g.wordChars());
    if (!e.shiftKey) fixed = to;
    ta.setSelectionRange(Math.min(fixed, to), Math.max(fixed, to), to < fixed ? 'backward' : 'forward');
    scrollCaretIntoView(tab, to);
    updateStatus();
  }

  // Tab: indent selection (or insert spaces without one);
  // Shift+Tab: dedent selection (or the current line). Width is
  // settings.indentSize (status bar, default 2).
  function handleTabKey(tab, shift) {
    var ta = tab.textarea;
    var indent = new Array(settings.indentSize + 1).join(' ');
    var val = ta.value;
    var selStart = ta.selectionStart, selEnd = ta.selectionEnd;
    var hasSel = selEnd > selStart;
    if (!hasSel && !shift) {
      ta.setRangeText(indent, selStart, selEnd, 'end');
      onTabInput(tab);
      return;
    }
    var blockEnd = selEnd;
    // a selection ending exactly at a line start does not include that line
    if (hasSel && blockEnd > selStart && val.charAt(blockEnd - 1) === '\n') blockEnd--;
    var lineStart = selStart ? val.lastIndexOf('\n', selStart - 1) + 1 : 0;
    var lineEnd = val.indexOf('\n', blockEnd);
    if (lineEnd === -1) lineEnd = val.length;
    var block = val.slice(lineStart, lineEnd);
    var lines = block.split('\n');
    var changed = false, i, k;
    if (!shift) {
      for (i = 0; i < lines.length; i++) lines[i] = indent + lines[i];
      changed = true;
    } else {
      for (i = 0; i < lines.length; i++) {
        k = 0;
        while (k < settings.indentSize && lines[i].charAt(k) === ' ') k++;
        if (k > 0) { lines[i] = lines[i].slice(k); changed = true; }
      }
    }
    if (!changed) return;
    ta.setSelectionRange(lineStart, lineEnd);
    ta.setRangeText(lines.join('\n'), lineStart, lineEnd, 'select');
    onTabInput(tab);
  }

  // How many columns text without tabs takes. Characters other than ASCII are
  // measured: some have no width, others are wider than a column.
  function columnsOf(text) {
    var cols = text.replace(/[^\x00-\x7F]+/g, '').length;
    if (cols === text.length) return cols;
    var ctx = columnsOf.ctx || (columnsOf.ctx = document.createElement('canvas').getContext('2d'));
    var others = text.match(/[^\x00-\x7F]+/g);
    if (!ctx) return cols + Array.from(others.join('')).length;
    var style = getComputedStyle(activeTab.textarea);
    ctx.font = style.fontSize + ' ' + style.fontFamily;
    var one = ctx.measureText('0').width;
    return others.reduce(function (sum, s) { return sum + ctx.measureText(s).width / one; }, cols);
  }

  // Selection > Convert Spaces to Tabs and back ("tabify", "untabify"): only
  // blanks in the selection are replaced, but their columns count from the
  // start of the line, so that nothing moves on the screen. A single space
  // between words stays a space, even if it ends at a tab stop.
  function convertBlanks(tab, toTabs) {
    var ta = tab.textarea, text = ta.value, size = settings.tabSize;
    var start = ta.selectionStart, end = ta.selectionEnd;
    if (start === end) return;
    // where a tab at col ends; like the browser (and CSS) it skips a stop less
    // than half a column away
    var tabEnd = function (col) {
      var next = (Math.floor(col / size) + 1) * size;
      return next - col < 0.5 ? next + size : next;
    };
    // was, is: the column in the old and the new text; they differ only by
    // fractions, behind characters that are not a whole number of columns wide
    var was = 0, is = 0, out = '';
    var pass = function (part, convert) {
      (part.match(/\n|[ \t]+|[^ \t\n]+/g) || []).forEach(function (s) {
        var c = s.charAt(0), from = is;
        if (c === '\n') was = is = 0;
        else if (c !== ' ' && c !== '\t') { var w = columnsOf(s); was += w; is += w; }
        else {
          for (var i = 0; i < s.length; i++) {
            if (s.charAt(i) === ' ') { was++; is++; }
            else { was = tabEnd(was); is = tabEnd(is); }
          }
          var tabsIn = s.indexOf('\t') !== -1;
          if (convert && (toTabs ? s.length > 1 && s.indexOf(' ') !== -1 : tabsIn)) {
            for (s = ''; toTabs && tabEnd(from) < was + 0.5; from = tabEnd(from)) s += '\t';
            var spaces = Math.max(s ? 0 : 1, Math.round(was - from));
            s += new Array(spaces + 1).join(' ');
            is = from + spaces;
          }
        }
        if (convert) out += s;
      });
    };
    pass(text.slice(start ? text.lastIndexOf('\n', start - 1) + 1 : 0, start), false);
    pass(text.slice(start, end), true);
    if (out === text.slice(start, end)) {
      tell(toTabs ? 'No spaces to convert in the selection' : 'No tabs in the selection');
      return;
    }
    ta.focus();
    ta.setRangeText(out, start, end, 'select'); // one undo step, result stays selected
    onTabInput(tab);
    setMessage(toTabs ? 'Spaces converted to tabs' : 'Tabs converted to spaces');
  }

  // The column behind text that starts at column col
  function columnAfter(text, col) {
    var size = settings.tabSize;
    return text.split('\t').reduce(function (at, part, i) {
      return (i ? (Math.floor(at / size) + 1) * size : at) + columnsOf(part);
    }, col);
  }

  // The same line, starting at column col, with spaces instead of tabs
  function withoutTabs(line, col) {
    var out = '';
    line.split('\t').forEach(function (part, i) {
      if (i) {
        var next = (Math.floor(col / settings.tabSize) + 1) * settings.tabSize;
        out += ' '.repeat(Math.max(1, Math.round(next - col)));
        col = next;
      }
      out += part;
      col += columnsOf(part);
    });
    return out;
  }

  function columnOfOffset(text, pos) {
    return Math.round(columnAfter(text.slice(pos ? text.lastIndexOf('\n', pos - 1) + 1 : 0, pos), 0));
  }

  // Edit > Copy Indented: the selection, with the lines after the first moved
  // left by its column, so that the copy keeps its shape on its own. A line
  // that starts further left than the selection loses all its indentation.
  // Tabs become spaces where the shift would change their width.
  function copyIndented(tab) {
    var ta = tab.textarea, text = ta.value, start = ta.selectionStart, end = ta.selectionEnd;
    if (start === end) { tell('Nothing is selected'); return; }
    var col = columnOfOffset(text, start), lines = text.slice(start, end).split('\n');
    if (lines.length > 1 && col) {
      lines = lines.map(function (line, i) {
        if (col % settings.tabSize) line = withoutTabs(line, i ? 0 : col);
        if (!i) return line;
        for (var n = 0, at = 0; at < col && /[ \t]/.test(line.charAt(n)); n++) at = columnAfter(line.charAt(n), at);
        return line.slice(n);
      });
    }
    ta.focus();
    copyText(lines.join('\n'), 'Copied with its indentation');
  }

  // Edit > Paste and Indent: the lines after the first start below the first
  // pasted character, so that the block keeps its shape. Lines that are empty
  // stay so. Where the shift would change the width of tabs, they become spaces.
  function pasteIndented(tab, pasted) {
    var ta = tab.textarea, start = ta.selectionStart, col = columnOfOffset(ta.value, start);
    var lines = pasted.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length > 1 && col % settings.tabSize) lines = lines.map(function (line) { return withoutTabs(line, 0); });
    var out = lines.map(function (line, i) {
      return (i && (line || i === lines.length - 1) ? ' '.repeat(col) : '') + line;
    }).join('\n');
    ta.setRangeText(out, start, ta.selectionEnd, 'end'); // one undo step
    onTabInput(tab);
    scrollCaretIntoView(tab);
  }

  // Ctrl+Shift+V makes the browser paste, without asking for permission to read
  // the clipboard; the paste event that follows is then ours. Until when:
  var indentPasteUntil = 0;

  function onPaste(tab, e) {
    var ours = Date.now() < indentPasteUntil;
    indentPasteUntil = 0;
    if (!ours || !e.clipboardData) return;
    e.preventDefault();
    var pasted = e.clipboardData.getData('text/plain');
    if (pasted) pasteIndented(tab, pasted);
    else tell('No text to paste');
  }

  // Paste and Paste and Indent from the menus
  async function pasteCommand(tab, indented) {
    var ta = tab.textarea;
    var byBrowser = function () {
      indentPasteUntil = indented ? Date.now() + 1000 : 0;
      if (!document.execCommand('paste')) tell('Could not read the clipboard. ' + (indented ? 'Ctrl+Shift+V' : 'Ctrl+V') + ' works without permission.');
      indentPasteUntil = 0;
    };
    var paste = function (t) {
      if (!t) { tell('No text to paste'); return; }
      if (indented) { pasteIndented(tab, t); return; }
      ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end');
      onTabInput(tab);
    };
    ta.focus();
    var text = await Bridge.readClipboard();
    if (text !== null) { paste(text); return; }
    // the browser asks for permission here
    if (!navigator.clipboard || !navigator.clipboard.readText) { byBrowser(); return; }
    navigator.clipboard.readText().then(paste, byBrowser);
  }

  // The mouse button goes down on the line numbers: select whole lines, with
  // their line ends. Dragging adds lines, and scrolls when it leaves the text
  // at the top or bottom; with Shift, the lines selected before are extended.
  function selectByNumbers(tab, e) {
    if (e.button !== 0 || !e.isPrimary) return;
    var ta = tab.textarea, gutter = tab.gutter, y = e.clientY, current = -1;
    var lineUnder = function () {
      var starts = lineStarts(ta.value), box = ta.getBoundingClientRect();
      var inside = Math.max(box.top, Math.min(box.top + ta.clientHeight - 1, y));
      var offset = inside - box.top - parseFloat(getComputedStyle(ta).paddingTop) + ta.scrollTop;
      var view = linesInView(tab, starts.length);
      return view ? view.at(offset) : -1;
    };
    var anchor = lineUnder();
    if (anchor === -1) return;
    if (e.shiftKey) { // from the line where the selection began
      var touched = touchedLines(ta), back = ta.selectionDirection === 'backward';
      anchor = lineAt(lineStarts(ta.value), touched[back ? touched.length - 1 : 0].start);
    }
    var update = function () {
      var line = lineUnder();
      if (line === -1 || line === current) return;
      current = line;
      var starts = lineStarts(ta.value), end = Math.max(anchor, line) + 1;
      ta.setSelectionRange(starts[Math.min(anchor, line)], end < starts.length ? starts[end] : ta.value.length,
                           line < anchor ? 'backward' : 'forward');
      updateStatus();
    };
    var move = function (ev) { y = ev.clientY; update(); };
    var timer = setInterval(function () { // faster further away
      if (tab !== activeTab) { stop(); return; }
      var box = ta.getBoundingClientRect(), bottom = box.top + ta.clientHeight;
      var beyond = y < box.top ? y - box.top : y >= bottom ? y - bottom + 1 : 0;
      if (!beyond) return;
      ta.scrollTop += Math.sign(beyond) * Math.min(200, 10 + Math.abs(beyond));
      update();
    }, 50);
    var stop = function () {
      clearInterval(timer);
      gutter.removeEventListener('pointermove', move);
      ENDS.forEach(function (n) { gutter.removeEventListener(n, stop); });
    };
    var ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'];
    gutter.addEventListener('pointermove', move);
    ENDS.forEach(function (n) { gutter.addEventListener(n, stop); });
    try { gutter.setPointerCapture(e.pointerId); } catch (err) { /* released already */ }
    ta.focus({ preventScroll: true });
    update();
  }

  // The lines the selection touches (or the line of the caret), as {start, end}
  // offsets. One that the selection only reaches, without any of its
  // characters, does not count.
  function touchedLines(ta) {
    var text = ta.value, starts = lineStarts(text), end = ta.selectionEnd;
    var first = lineAt(starts, ta.selectionStart), last = lineAt(starts, end);
    if (last > first && starts[last] === end) last--;
    var lines = [];
    for (var i = first; i <= last; i++) {
      lines.push({ start: starts[i], end: i + 1 < starts.length ? starts[i + 1] - 1 : text.length });
    }
    return lines;
  }

  // Offset of the line comment marker a line begins with, or -1.
  function commentAt(text, line, marker) {
    var at = line.start;
    while (at < line.end && /\s/.test(text.charAt(at))) at++;
    return at + marker.length <= line.end && text.startsWith(marker, at) ? at : -1;
  }

  // The marker of line comments in the language of the first line with text that
  // the selection touches, or ''.
  function lineCommentAt(tab) {
    var text = tab.textarea.value, lines = touchedLines(tab.textarea);
    var line = lines.filter(function (l) { return /\S/.test(text.slice(l.start, l.end)); })[0] || lines[0];
    var g = grammarAt(tab, line.start);
    return g ? g.lineComment() : '';
  }

  // Edit > Insert Line Comment, Remove Line Comment. Insert puts one marker in
  // front of all the lines, at the smallest indentation of them, with a space
  // unless another marker follows: ; then ;; then ;;; and Remove takes one away
  // again where there is one. Lines without text are skipped, unless there are
  // no others. The selection or caret stays on the same text.
  function commentLines(tab, insert) {
    var ta = tab.textarea, g = grammarForTab(tab), marker = lineCommentAt(tab);
    if (!marker) { tell('This language has no line comments'); return; }
    var text = ta.value, lines = touchedLines(ta);
    if (tab.hlText !== null && tab.hlText !== text) rehighlight(tab, false);
    if (tab.hlText === text) { // else too large for colors: cannot tell
      var state = tab.lineCache[lineAt(lineStarts(text), lines[0].start)].stateIn;
      var token = g.tokenizeLine(marker, state).tokens[0];
      if (!token || !/^comment/.test(token.scope || '')) {
        tell('No comment is possible here: the line starts inside a string');
        return;
      }
    }
    var edits = []; // {at, remove: characters, insert: text}
    if (insert) {
      var full = lines.filter(function (l) { return /\S/.test(text.slice(l.start, l.end)); });
      var least = Infinity;
      // offset in a line where column max is, or its text starts
      var indent = function (l, max) {
        var at = l.start, col = 0;
        for (; at < l.end && /\s/.test(text.charAt(at)); at++) {
          var next = text.charAt(at) === '\t' ? col + settings.tabSize - col % settings.tabSize : col + 1;
          if (next > max) break;
          col = next;
        }
        return { at: at, col: col };
      };
      full.forEach(function (l) { least = Math.min(least, indent(l, Infinity).col); });
      (full.length ? full : lines).forEach(function (l) {
        var at = indent(l, least).at;
        edits.push({ at: at, remove: 0, insert: marker + (text.startsWith(marker, at) ? '' : ' ') });
      });
    } else {
      lines.forEach(function (l) {
        var at = commentAt(text, l, marker);
        if (at === -1) return;
        var after = at + marker.length;
        edits.push({ at: at, remove: marker.length + (after < l.end && text.charAt(after) === ' ' ? 1 : 0), insert: '' });
      });
      if (!edits.length) { tell('No line comment to remove'); return; }
    }
    // where offset pos goes; stay: in front of a marker inserted there
    var moved = function (pos, stay) {
      return edits.reduce(function (to, e) {
        if (e.at < pos || e.at === pos && !stay) to += e.insert.length - Math.min(e.remove, pos - e.at);
        return to;
      }, pos);
    };
    var from = ta.selectionStart, to = ta.selectionEnd, dir = ta.selectionDirection;
    // a selection from the start of a line keeps the whole line
    var a = moved(from, from < to && from === lines[0].start), b = moved(to, from < to);
    var last = edits[edits.length - 1], start = edits[0].at, out = '', pos = start;
    edits.forEach(function (e) {
      out += text.slice(pos, e.at) + e.insert;
      pos = e.at + e.remove;
    });
    ta.focus();
    ta.setRangeText(out, start, last.at + last.remove, 'end'); // one undo step
    ta.setSelectionRange(a, Math.max(a, b), dir);
    onTabInput(tab);
  }

  // Colorizer state at the start of a line.
  function stateAtLine(tab, g, line) {
    var text = tab.textarea.value, state = EMPTY_STATE;
    if (tab.hlText === text && tab.hlGrammar === g) return tab.lineCache[line].stateIn;
    text.split('\n', line).forEach(function (l) { state = g.tokenizeLine(l, state).state; });
    return state;
  }

  // What Insert Block Comment would do to the selection, or at the caret:
  // {a, b, text, from, to}, that is replace [a, b) by text and select
  // [from, to), or else {problem}. The result must be exactly one comment,
  // which the colorizer decides: whether one can start there, and whether it
  // ends where it should.
  function blockCommentToInsert(tab) {
    var g = grammarForTab(tab), here = grammarAt(tab, tab.textarea.selectionStart), kind = here && here.blockComments()[0];
    if (!kind) return { problem: 'This language has no block comments' };
    var ta = tab.textarea, text = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    if (b - a > 1 && text.charAt(b - 1) === '\n') b--; // whole lines: the end marker stays on the last one
    var around = findBlockComment(tab, a);
    if (around && around.a < a && !kind.nested) return { problem: 'In this language, block comments cannot be nested' };
    var added = kind.begin + ' ' + text.slice(a, b) + ' ' + kind.end;
    var starts = lineStarts(text), line = lineAt(starts, a), state = stateAtLine(tab, g, line);
    var at = a - starts[line], depth = 0, end = -1, offset = 0;
    (text.slice(starts[line], a) + added).split('\n').forEach(function (l) {
      var marks = [];
      if (end === -1) state = g.tokenizeLine(l, state, marks).state;
      marks.forEach(function (m) {
        if (end !== -1) return;
        if (depth) {
          depth += m.open ? 1 : -1;
          if (!depth) end = offset + m.end;
        } else if (m.open && offset + m.start === at && m.rule === kind.rule) depth = 1;
      });
      offset += l.length + 1;
    });
    if (end === -1 && !depth) return { problem: 'No block comment can start here' };
    if (end !== at + added.length) {
      return { problem: end === -1 ? 'The selection has a ' + kind.begin + ' without its ' + kind.end
                 : 'The selection has a ' + kind.end + (kind.nested ? ' without its ' + kind.begin : ', which would end the comment') };
    }
    var from = a + kind.begin.length + 1;
    return { a: a, b: b, text: added, from: from, to: from + b - a };
  }

  // The same for Remove Block Comment: the innermost comment around the caret
  // or the whole selection loses its markers, each with one space inside.
  function blockCommentToRemove(tab) {
    var g = grammarForTab(tab);
    if (!g || !blockCommentsIn(g).length) return { problem: 'This language has no block comments' };
    var ta = tab.textarea, text = ta.value, s = ta.selectionStart, e = ta.selectionEnd, m;
    if (s === e) {
      m = findEnclosing(tab, s);
      if (m && !m.begin) m = null; // a string
    } else {
      var from = s, to = e;
      while (from < to && /\s/.test(text.charAt(from))) from++;
      while (from < to && /\s/.test(text.charAt(to - 1))) to--;
      if (from === to) { from = s; to = e; }
      m = findBlockComment(tab, from);
      while (m && !m.unmatched && m.b < to) m = findBlockComment(tab, m.a - 1);
    }
    if (!m) return { problem: 'No block comment ' + (s === e ? 'at the caret' : 'around the selection') };
    if (m.unmatched) return { problem: 'Block comment has no end marker' };
    var a = m.a + m.begin, b = m.b - m.end; // what stays
    if (a < b && text.charAt(a) === ' ') a++;
    if (a < b && text.charAt(b - 1) === ' ') b--;
    var moved = function (pos) { // positions in a marker go to where it was
      return pos <= m.a ? pos : pos >= m.b ? pos - (a - m.a) - (m.b - b) : m.a + Math.min(Math.max(pos, a), b) - a;
    };
    return { a: m.a, b: m.b, text: text.slice(a, b), from: moved(s), to: moved(e) };
  }

  // Edit > Insert Block Comment, Remove Block Comment.
  function commentBlock(tab, insert) {
    var ta = tab.textarea, dir = ta.selectionDirection;
    var edit = insert ? blockCommentToInsert(tab) : blockCommentToRemove(tab);
    if (edit.problem) { tell(edit.problem); return; }
    ta.focus();
    ta.setRangeText(edit.text, edit.a, edit.b, 'end'); // one undo step
    ta.setSelectionRange(edit.from, edit.to, dir);
    onTabInput(tab);
  }

  function insertDateTime(tab) {
    var d = new Date();
    var ta = tab.textarea;
    var s = d.toLocaleTimeString() + ' ' + d.toLocaleDateString();
    ta.setRangeText(s, ta.selectionStart, ta.selectionEnd, 'end');
    onTabInput(tab);
  }

  /* ================= Edit > Insert Character =================
   * A panel with the characters of the section [characters] in ~/.skedrc, see
   * characters.js. Alt+V opens it, and the key of a character inserts that.
   * Alt may stay down for all of this, so it makes no difference here. The
   * keyboard focus stays in the text (or the field of the find bar), as with
   * showContextMenu(); charactersKey() gets the keys first. */
  var characters = { lines: Characters.DEFAULTS, panel: null, target: null, last: null, altDown: false };

  function openCharacters() {
    var tab = activeTab, focus = document.activeElement;
    closeMenus();
    if (!tab || modalOpen()) return;
    var field = focus && /^(find|replace)-text$/.test(focus.id) ? focus : null;
    characters.target = field || tab.textarea;
    if (!field) { tab.textarea.focus({ preventScroll: true }); scrollCaretIntoView(tab); }
    var panel = characters.panel = document.createElement('div');
    panel.id = 'characters';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Insert Character');
    ['click', 'contextmenu'].forEach(function (type) {
      panel.addEventListener(type, function (e) { e.preventDefault(); e.stopPropagation(); }); // these close menus
    });
    panel.addEventListener('mousedown', function (e) { e.preventDefault(); });
    document.body.appendChild(panel);
    window.addEventListener('keydown', charactersKey, true);
    drawCharacters();
    // the config file may have got others since the last time
    Bridge.getConfig().then(function (cfg) {
      if (!cfg || !Array.isArray(cfg.characters) || cfg.characters.join('\n') === characters.lines.join('\n')) return;
      characters.lines = cfg.characters;
      if (characters.panel === panel) drawCharacters();
    });
  }

  function closeCharacters() {
    if (!characters.panel) return;
    window.removeEventListener('keydown', charactersKey, true);
    characters.panel.remove();
    characters.panel = characters.target = null;
  }

  function drawCharacters() {
    var panel = characters.panel, set = Characters.parse(characters.lines);
    panel.innerHTML = '';
    characters.items = {};
    set.rows.forEach(function (row) {
      var el = panel.appendChild(document.createElement('div'));
      el.className = 'row';
      row.forEach(function (c) {
        var b = document.createElement('button');
        b.type = 'button';
        b.tabIndex = -1;
        b.dataset.key = c.key;
        b.setAttribute('aria-label', c.info);
        var shown = b.appendChild(document.createElement('span'));
        shown.textContent = c.label;
        if (/\w\w/.test(c.label)) shown.className = 'word';
        b.appendChild(document.createElement('kbd')).textContent = c.key.toUpperCase();
        b.addEventListener('mouseenter', function () { chooseCharacter(b); });
        b.addEventListener('click', function (e) { insertCharacter(c, e.ctrlKey || e.metaKey); });
        el.appendChild(b);
        characters.items[c.key] = c;
      });
    });
    var info = panel.appendChild(document.createElement('div'));
    info.className = 'info';
    info.appendChild(document.createElement('span'));
    if (set.skipped) {
      info.appendChild(document.createElement('span')).textContent =
        set.skipped + (set.skipped === 1 ? ' line' : ' lines') + ' in [characters] not understood';
    }
    var buttons = Array.from(panel.querySelectorAll('button'));
    chooseCharacter(buttons.filter(function (b) { return b.dataset.key === characters.last; })[0] || buttons[0]);
    if (!buttons.length) info.firstChild.textContent = 'The section [characters] of the config file is empty';
    placeCharacters();
  }

  // Below the caret, or above it if there is no room.
  function placeCharacters() {
    var panel = characters.panel, target = characters.target, box = target.getBoundingClientRect();
    var x = box.left, top = box.top, bottom = box.bottom;
    if (target === activeTab.textarea) {
      var ta = target, lh = lineHeightPx(), style = getComputedStyle(ta);
      var before = ta.value.slice(0, ta.selectionStart), line = before.split('\n').length - 1;
      var row = settings.wordWrap ? activeTab.rows[line] : null, cols = 0;
      for (var i = before.lastIndexOf('\n') + 1; i < before.length; i++) {
        cols += before.charAt(i) === '\t' ? settings.tabSize - cols % settings.tabSize : 1;
      }
      top = box.top + parseFloat(style.paddingTop) + (row ? rowTop(row) : line * lh) - ta.scrollTop;
      bottom = top + (row ? row.offsetHeight : lh);
      if (!settings.wordWrap) x += parseFloat(style.paddingLeft) + cols * columnWidth(activeTab) - ta.scrollLeft;
    }
    var h = panel.offsetHeight, y = bottom + 4;
    if (y + h > window.innerHeight && top - 4 - h >= 0) y = top - 4 - h;
    panel.style.left = Math.max(0, Math.min(x, window.innerWidth - panel.offsetWidth)) + 'px';
    panel.style.top = Math.max(0, Math.min(y, window.innerHeight - h)) + 'px';
  }

  function chooseCharacter(button) {
    var panel = characters.panel, old = panel.querySelector('.current');
    if (old) old.classList.remove('current');
    if (!button) return;
    button.classList.add('current');
    button.scrollIntoView({ block: 'nearest' });
    panel.querySelector('.info span').textContent = characters.items[button.dataset.key].info;
  }

  // The one next to the current one; up and down: the nearest in the next row.
  function nextCharacter(key) {
    var panel = characters.panel, current = panel.querySelector('.current');
    if (!current) return null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      var all = Array.from(panel.querySelectorAll('button')), at = all.indexOf(current) + (key === 'ArrowLeft' ? -1 : 1);
      return all[(at + all.length) % all.length];
    }
    var rows = Array.from(panel.querySelectorAll('.row')), r = rows.indexOf(current.parentNode) + (key === 'ArrowUp' ? -1 : 1);
    var middle = function (b) { return b.offsetLeft + b.offsetWidth / 2; };
    return Array.from(rows[(r + rows.length) % rows.length].children).reduce(function (a, b) {
      return Math.abs(middle(b) - middle(current)) < Math.abs(middle(a) - middle(current)) ? b : a;
    });
  }

  function charactersKey(e) {
    var altGr = e.getModifierState('AltGraph'), digit = /^Numpad\d$/.test(e.code);
    if (/^(Control|Shift|Meta|AltGraph)$/.test(e.key)) return;
    if (digit && e.altKey) return; // Windows makes a character of them
    if ((e.ctrlKey || e.metaKey) && !altGr && !(e.ctrlKey && e.altKey) || /^F\d+$/.test(e.key)) {
      closeCharacters(); // a shortcut, which now does its work
      return;
    }
    e.preventDefault(); // nothing is typed, and Alt does not reach the browser
    e.stopPropagation();
    if (/^Arrow/.test(e.key)) { if (!digit) chooseCharacter(nextCharacter(e.key)); return; }
    if (e.repeat || digit || e.key === 'Alt') return;
    var current = characters.panel.querySelector('.current');
    if (e.key === 'Escape') { closeCharacters(); return; }
    if (e.key === 'Enter') { if (current) insertCharacter(characters.items[current.dataset.key]); return; }
    var key = Characters.keyOf(e, function (k) { return k === 'v' || !!characters.items[k]; });
    if (key === 'v') closeCharacters();
    else if (characters.items[key]) insertCharacter(characters.items[key]);
  }

  // One character replaces the selection; a pair goes around it.
  function insertCharacter(c, stay) {
    var el = characters.target, tab = activeTab, s = el.selectionStart, e = el.selectionEnd;
    var pair = c.parts.length === 2, inside = pair ? el.value.slice(s, e) : '';
    var text = c.parts.join(inside);
    characters.last = c.key;
    if (!stay) closeCharacters();
    if (el === tab.textarea) {
      noteCaret(tab);
      el.setRangeText(text, s, e, 'end');
      if (pair) el.setSelectionRange(s + c.parts[0].length, s + c.parts[0].length + inside.length);
      onTabInput(tab);
      scrollCaretIntoView(tab);
    } else {
      // so that the field can undo it
      if (!document.execCommand || !document.execCommand('insertText', false, text)) {
        el.setRangeText(text, s, e, 'end');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (pair) el.setSelectionRange(s + c.parts[0].length, s + c.parts[0].length + inside.length);
    }
    if (stay) placeCharacters();
  }

  // "123" or "123:45" (line:column), counted as in the status bar. What is
  // beyond the end of the text or of the line means that end.
  async function gotoLine() {
    var tab = activeTab;
    if (!tab) return;
    var text = tab.textarea.value, starts = lineStarts(text), caret = tab.textarea.selectionStart;
    var at = lineAt(starts, caret);
    var answer = await showPrompt('Line, or line:column', (at + 1) + ':' + (caret - starts[at] + 1),
                                  'Go', 'Go to Line');
    if (!answer || !answer.trim()) return;
    var m = /^\s*(\d+)\s*(?::\s*(\d*)\s*)?$/.exec(answer);
    var line = m ? parseInt(m[1], 10) : 0;
    if (!line) { tell('Not a line number: ' + answer.trim()); return; }
    var pos = text.length;
    if (line <= starts.length) {
      var end = line < starts.length ? starts[line] - 1 : text.length;
      pos = Math.min(end, starts[line - 1] + Math.max(1, parseInt(m[2] || '1', 10)) - 1);
      // not between the two halves of a character like an emoji
      if (pos > starts[line - 1] && /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(pos - 1, pos + 1))) pos--;
    }
    tab.textarea.focus();
    tab.textarea.setSelectionRange(pos, pos);
    scrollCaretIntoView(tab);
    updateStatus();
  }

  async function setRightMargin() {
    var answer = await showPrompt('Column, 1 to ' + MAX_MARGIN, String(settings.rightMargin), 'Set', 'Right Margin');
    if (!answer || !answer.trim()) return;
    var column = /^\s*\d+\s*$/.test(answer) ? parseInt(answer, 10) : 0;
    if (column < 1 || column > MAX_MARGIN) { tell('Not a column from 1 to ' + MAX_MARGIN + ': ' + answer.trim()); return; }
    settings.rightMargin = column;
    applySettings();
    setMessage('Right margin: column ' + column + (settings.showRightMargin ? '' : ' (its line is hidden)'));
  }

  /* ================= menus ================= */

  // One builder per data-menu name; menus without one are fixed in index.html.
  // The menu bar and the status bar share them.
  var MENU_BUILDERS = {
    edit: function (menu) {
      var g = activeTab && grammarForTab(activeTab), none = !g || !lineCommentAt(activeTab);
      menu.querySelector('[data-cmd=comment]').disabled = menu.querySelector('[data-cmd=uncomment]').disabled = none;
      none = !g || !blockCommentsIn(g).length;
      menu.querySelector('[data-cmd=blockcomment]').disabled = menu.querySelector('[data-cmd=unblockcomment]').disabled = none;
    },
    go: function (menu) {
      var g = activeTab && grammarForTab(activeTab);
      menu.querySelector('[data-cmd=definition]').disabled = !g || !g.json.definitionScopes;
    },
    file: function (menu) {
      buildNewMenu();
      buildRecentMenu();
      menu.querySelector('[data-cmd=print]').disabled = !activeTab || !activeTab.textarea.value;
      menu.querySelector('[data-cmd=printselection]').disabled =
        !activeTab || activeTab.textarea.selectionStart === activeTab.textarea.selectionEnd;
      menu.querySelector('[data-cmd=reopenencoding]').disabled =
        menu.querySelector('[data-cmd=revert]').disabled = !activeTab || !activeTab.path && !activeTab.handle;
      menu.querySelector('[data-cmd=saveall]').disabled = !tabs.some(function (t) { return t.dirty; });
    },
    selection: function (menu) {
      buildSelectionMenu(menu);
      refreshSelectionCommands().then(function () {
        if (!menu.classList.contains('open')) return;
        buildSelectionMenu(menu);
      });
    },
    count: buildCountMenu,
    format: buildFormatMenu,
    language: buildLanguageMenu,
    theme: buildThemeMenu,
    view: buildViewMenu,
    indent: buildIndentMenu,
    tabs: buildTabsMenu,
    encoding: buildEncodingMenu,
    eol: buildEolMenu
  };

  // Status bar menus grow to the left: push one back that would leave the
  // window there.
  function placeStatusMenu(menu) {
    if (!menu.closest('#statusbar')) return;
    var dd = menu.querySelector('.menu-dropdown');
    dd.style.right = '';
    var left = dd.getBoundingClientRect().left;
    if (left < 2) dd.style.right = (left - 2) + 'px';
  }

  function initPopup() {
    var box = document.getElementById('popup');
    box.addEventListener('mousedown', function (e) { e.preventDefault(); }); // the text keeps the keyboard
    document.addEventListener('pointerdown', function () { box.hidden = true; }, true);
    // the next command makes it outdated; typing does not
    window.addEventListener('keydown', function (e) {
      if (/^F\d/.test(e.key) || (e.ctrlKey || e.altKey || e.metaKey) && !/^(Control|Alt|Shift|Meta|AltGraph)$/.test(e.key)) box.hidden = true;
    }, true);
  }

  function initMenus() {
    initPopup();
    initPrinting();
    var bars = [document.getElementById('menubar'), document.getElementById('statusbar')];
    // Clicking menu buttons and items must NOT move focus out of the
    // editor: Chromium stops painting a textarea's ::selection the moment
    // it blurs, so pulling down a menu used to make the selection
    // visually disappear (bracket highlights stayed visible — they live in
    // the highlight layer, not in the textarea). Preventing mousedown's
    // default keeps keyboard focus — and the visible selection — in the
    // editor while menus are opened and used.
    bars.forEach(function (bar) {
      bar.addEventListener('mousedown', function (e) {
        if (e.target && e.target.closest && e.target.closest('button')) e.preventDefault();
      });
    });
    var menus = document.querySelectorAll('.menu');
    var openMenu = function (menu) {
      closeMenus();
      var build = MENU_BUILDERS[menu.dataset.menu];
      if (build) build(menu);
      menu.classList.add('open');
      placeStatusMenu(menu);
    };
    var slidTo = null, slidAt = 0; // the menu opened by moving the mouse there, and when
    menus.forEach(function (menu) {
      var btn = menu.querySelector(':scope > button');
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!menu.classList.contains('open')) openMenu(menu);
        // a click right after the mouse got there was meant to open it
        else if (menu !== slidTo || Date.now() - slidAt > 400) closeMenus();
        slidTo = null;
      });
      // while a menu of the menu bar is open, the mouse opens the others
      btn.addEventListener('pointerenter', function (e) {
        var open = document.querySelector('#menubar .menu.open');
        if (e.pointerType === 'touch' || !open || open === menu || !menu.closest('#menubar')) return;
        openMenu(menu);
        slidTo = menu;
        slidAt = Date.now();
      });
    });
    ['recent', 'new'].forEach(function (id) {
      var btn = document.getElementById(id + '-btn');
      if (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation(); // keep the File menu open, toggle the flyout
          document.getElementById(id + '-host').classList.toggle('open');
        });
      }
    });
    document.addEventListener('click', closeMenus);
    document.addEventListener('contextmenu', closeMenus);
    window.addEventListener('blur', closeMenus);
    window.addEventListener('resize', closeMenus);
    document.getElementById('newtab').addEventListener('contextmenu', function (e) {
      showContextMenu(e, [{ label: 'Reopen Closed Tab', shortcut: 'Ctrl+Shift+T', disabled: !closedFiles.length,
                            run: reopenClosedTab }, null].concat(newFileItems().map(function (item) {
        return { label: item.label, shortcut: item.shortcut, run: function () { chooseNew(item.kind); } };
      })));
    });
    bars.forEach(function (bar) {
      bar.addEventListener('click', function (e) {
        var cmd = e.target.closest && e.target.closest('button[data-cmd]');
        if (cmd) {
          closeMenus();
          runCommand(cmd.dataset.cmd);
        }
      });
    });
  }

  // A menu at the mouse pointer. items: { label, shortcut, disabled, run },
  // null for a separator. The keyboard focus stays where it is, since the text
  // does not show its selection without it; contextMenuKey() gets the keys first.
  function showContextMenu(e, items) {
    e.preventDefault();
    e.stopPropagation();
    closeMenus();
    if (modalOpen()) return null;
    var menu = document.createElement('div');
    menu.id = 'context-menu';
    menu.className = 'menu-dropdown';
    items.forEach(function (item) {
      if (!item) {
        menu.appendChild(document.createElement('div')).className = 'sep';
        return;
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.label;
      b.disabled = !!item.disabled;
      if (item.shortcut) {
        var s = document.createElement('span');
        s.className = 'shortcut';
        s.textContent = item.shortcut;
        b.appendChild(s);
      }
      b.addEventListener('click', function (ev) { ev.stopPropagation(); closeMenus(); item.run(); });
      menu.appendChild(b);
    });
    menu.addEventListener('contextmenu', function (ev) { ev.preventDefault(); ev.stopPropagation(); });
    menu.addEventListener('click', function (ev) { ev.stopPropagation(); }); // separators, disabled items
    menu.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    window.addEventListener('keydown', contextMenuKey, true);
    document.body.appendChild(menu);
    menu.style.left = Math.max(0, Math.min(e.clientX, window.innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(e.clientY, window.innerHeight - menu.offsetHeight)) + 'px';
    return menu;
  }

  function contextMenuKey(e) {
    var menu = document.getElementById('context-menu');
    var current = menu.querySelector('.current');
    if (/^(Control|Shift|Alt|Meta|AltGraph)$/.test(e.key)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') {
      var list = Array.prototype.slice.call(menu.querySelectorAll('button:enabled'));
      var at = list.indexOf(current), up = e.key === 'ArrowUp' || e.shiftKey;
      if (current) current.classList.remove('current');
      if (list.length) {
        current = list[up ? (at < 1 ? list.length : at) - 1 : (at + 1) % list.length];
        current.classList.add('current');
        current.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (current) current.click();
    } else if (e.key === 'Escape') {
      closeMenus();
    } else if (e.ctrlKey || e.metaKey || e.altKey || e.key.length > 1) {
      closeMenus(); // a shortcut, which now does its work
      return;
    }
    e.preventDefault(); // nothing is typed into the text meanwhile
    e.stopPropagation();
  }

  // The right-click menu of the text: what applies of the Edit, Selection and Go
  // menus, with a line between them.
  function textMenuItems(tab) {
    var ta = tab.textarea, pos = ta.selectionStart;
    var hasSel = pos !== ta.selectionEnd;
    // label and shortcut as in the menu bar
    function item(cmd, disabled) {
      var b = document.querySelector('#menubar [data-cmd=' + cmd + ']');
      return { label: b.firstChild.data.trim(), shortcut: (b.querySelector('.shortcut') || {}).textContent,
               disabled: disabled, run: function () { runCommand(cmd); } };
    }
    var items = [item('undo', tab.undoPos <= 0), item('redo', tab.undoPos >= tab.undoStack.length - 1)];
    var g = grammarForTab(tab), marker = g && lineCommentAt(tab), comments = [];
    if (marker) {
      comments.push(item('comment'));
      if (touchedLines(ta).some(function (l) { return commentAt(ta.value, l, marker) !== -1; })) comments.push(item('uncomment'));
    }
    if (g && blockCommentsIn(g).length) {
      // checking takes too long in a text too large for colors
      if (tab.hlText !== ta.value || !blockCommentToInsert(tab).problem) comments.push(item('blockcomment'));
      if (!blockCommentToRemove(tab).problem) comments.push(item('unblockcomment'));
    }
    var named = g && g.json.definitionScopes && nameAtCaret(tab, g);
    if (hasSel) {
      items.push(item('cut'), item('copy'), item('paste'), item('copyindent'), item('pasteindent'), item('insertchar'), item('find'), item('replace'));
      items = items.concat(comments, null, item('selectall'));
      var sel = ta.value.slice(pos, ta.selectionEnd);
      if (/ [ \t]|\t /.test(sel)) items.push(item('tabify'));
      if (sel.indexOf('\t') !== -1) items.push(item('untabify'));
      selectionCommands.forEach(function (c, i) {
        items.push({ label: c.label, shortcut: c.shortcutText, run: function () { runCommand('sel:' + i); } });
      });
      if (named) items.push(null, item('definition'));
      return items;
    }
    var paired = !delimitersAt(tab, pos).problem;
    items.push(item('paste'), item('pasteindent'), item('insertchar'), item('datetime'));
    items = items.concat(comments, null, item('selectall', !ta.value));
    if (paired) items.push(item('selectmatch'));
    items.push(null, item('goto'));
    if (named) items.push(item('definition'));
    if (paired) items.push(item('jumpmatch'));
    return items;
  }

  function showTextMenu(e, tab) {
    updateStatus(); // the right button may have moved the caret
    var menu = showContextMenu(e, textMenuItems(tab));
    if (!menu || tab.textarea.selectionStart === tab.textarea.selectionEnd) return;
    // the config file may have got other commands since the last time
    var known = JSON.stringify(selectionCommands);
    refreshSelectionCommands().then(function () {
      if (menu.isConnected && JSON.stringify(selectionCommands) !== known) showContextMenu(e, textMenuItems(tab));
    });
  }

  function closeMenus() {
    closeCharacters();
    var context = document.getElementById('context-menu');
    if (context) {
      window.removeEventListener('keydown', contextMenuKey, true);
      context.remove();
    }
    document.querySelectorAll('.menu.open').forEach(function (m) { m.classList.remove('open'); });
    ['recent', 'new'].forEach(function (id) {
      var h = document.getElementById(id + '-host');
      if (h) h.classList.remove('open'); // submenu state resets with the menu
    });
  }

  function addRadio(dd, cmd, label, on) {
    var b = document.createElement('button');
    b.type = 'button';
    b.dataset.cmd = cmd;
    b.className = on ? 'radio' : 'radio-off';
    b.textContent = label;
    dd.appendChild(b);
  }

  function buildCountMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown'), sizes = activeTab ? textSizes(activeTab) : {};
    dd.innerHTML = '';
    ['lines', 'characters', 'bytes'].forEach(function (what) {
      addRadio(dd, 'count:' + what, what.charAt(0).toUpperCase() + what.slice(1), settings.statusCount === what);
      dd.lastChild.appendChild(Object.assign(document.createElement('span'), { className: 'shortcut', textContent: sizes[what] }));
    });
  }

  function buildIndentMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    INDENT_SIZES.forEach(function (n) {
      addRadio(dd, 'indent:' + n, 'Indent: ' + n + (n === 1 ? ' space' : ' spaces'), settings.indentSize === n);
    });
    dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    addRadio(dd, 'autoindent', 'Auto Indent', false);
    dd.lastChild.className = settings.autoIndent ? 'check' : '';
  }

  function buildTabsMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    TAB_SIZES.forEach(function (n) {
      addRadio(dd, 'tabsize:' + n, 'Tab Stops: every ' + (n === 1 ? 'column' : n + ' columns'), settings.tabSize === n);
    });
  }

  // UTF-16 always gets its BOM: without one the file could not be recognized
  // when it is opened again.
  var ENCODINGS = ['UTF-8', 'UTF-8 BOM', 'UTF-16 LE BOM', 'UTF-16 BE BOM', 'Windows-1252'];

  function buildEncodingMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    var names = ENCODINGS.slice(), now = activeTab ? encodingName(activeTab) : '';
    // the one the file has, if it was chosen when it was reopened
    [activeTab && activeTab.savedText !== null && String(activeTab.savedFormat).split('|')[0], now].forEach(function (name) {
      if (name && names.indexOf(name) === -1) names.push(name);
    });
    names.forEach(function (name) { addRadio(dd, 'enc:' + name, name, now === name); });
    dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    var b = dd.appendChild(document.createElement('button'));
    b.type = 'button';
    b.dataset.cmd = 'reopenencoding';
    b.textContent = 'Reopen with Encoding…';
    b.disabled = !activeTab || !activeTab.path && !activeTab.handle;
  }

  function buildEolMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    ['CRLF', 'LF', 'CR'].forEach(function (eol) {
      addRadio(dd, 'eol:' + eol, eolName(eol),
               !!activeTab && !activeTab.mixedEol && activeTab.eol === eol);
    });
  }

  // The file format of the tab was changed from the status bar.
  function formatChanged(tab, before) {
    updateDirty(tab);
    updateStatus();
    scheduleRecoverySync();
    if (fileFormat(tab) === before) return;
    var lossy = encodeText(tab.textarea.value, tab.encoding, tab.eol, tab.bom) === null;
    setMessage(lossy ? tab.encoding + ' cannot store some of these characters — saving will offer UTF-8 instead'
                     : 'Will be saved as ' + encodingName(tab) + ', ' + eolName(tab.eol));
  }

  function buildLanguageMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    var tab = activeTab;
    var current = tab ? (grammarForTab(tab) ? grammarForTab(tab).id : 'plain') : 'plain';
    var auto = tab && tab.grammarOverride === null;
    function addItem(label, value, checked) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.cmd = 'lang:' + value;
      b.className = checked ? 'radio' : 'radio-off';
      b.textContent = label;
      dd.appendChild(b);
    }
    addItem('Auto (by extension)', 'auto', auto);
    dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    addItem('Plain Text', 'plain', !auto && current === 'plain');
    for (var i = 0; i < registry.grammars.length; i++) {
      var g = registry.grammars[i];
      addItem(g.name, g.id, !auto && current === g.id);
    }
  }

  function buildThemeMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    for (var i = 0; i < themeNames.length; i++) {
      (function (name) {
        var b = document.createElement('button');
        b.type = 'button';
        b.dataset.cmd = 'theme:' + name;
        b.className = name === settings.theme ? 'radio' : 'radio-off';
        b.textContent = name.replace(/\.css$/i, '');
        dd.appendChild(b);
      })(themeNames[i]);
    }
  }

  function buildViewMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    function add(cmd, label, on, value) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.cmd = cmd;
      if (on) b.className = 'check';
      b.textContent = label;
      if (value) b.appendChild(Object.assign(document.createElement('span'), { className: 'shortcut', textContent: value }));
      dd.appendChild(b);
    }
    add('linenumbers', 'Line Numbers', settings.lineNumbers);
    add('statusbar', 'Status Bar', settings.statusBar);
    add('margin', 'Right Margin', settings.showRightMargin);
    add('margincolumn', 'Right Margin Column…', false, String(settings.rightMargin));
    add('whitespace', 'White Space', settings.showWhiteSpace, 'Ctrl+Alt+T');
    add('nonascii', 'Non-ASCII Characters', settings.showNonAscii, 'Ctrl+Alt+A');
    dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    add('selembell', 'Selection Embellishment', settings.selectionEmbellishment);
    dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    add('reference', 'Reference Pane', !!(activeTab && activeTab.ref), 'Ctrl+\\');
    add('preview', 'Preview Pane', !!(activeTab && activeTab.preview), 'Ctrl+Shift+\\');
    dd.lastChild.disabled = !previewKind(activeTab);
    add('autopreview', 'Auto Preview', settings.autoPreview);
    add('openinbrowser', 'Open in Browser', false);
    dd.lastChild.disabled = previewKind(activeTab) !== 'html' || !activeTab.path || !Bridge.isNative();
  }

  function buildFormatMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    function add(cmd, label, cls, shortcut) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.cmd = cmd;
      if (cls) b.className = cls;
      b.textContent = label;
      if (shortcut) {
        var sp = document.createElement('span');
        sp.className = 'shortcut';
        sp.textContent = shortcut;
        b.appendChild(sp);
      }
      dd.appendChild(b);
    }
    add('wrap', 'Word Wrap', settings.wordWrap ? 'check' : '');
    add('fontbigger', 'Bigger Font', '', 'Ctrl+=');
    add('fontsmaller', 'Smaller Font', '', 'Ctrl+-');
  }

  /* ================= unsaved-buffer recovery ================= */
  /* Closing the window must never lose work — and never show the browser's
     own "Leave site?" box. Every unsaved (dirty) buffer is mirrored to a
     recovery store in the backend (one per-instance JSON file in the home
     directory in the native app, the dev server's state file in
     development; plain static hosting has no store). If the window goes
     down with unsaved changes, the next launch restores them as unsaved
     tabs. The store uses claim/ownership semantics (like vim swap files):
     only buffers whose owning instance is no longer running are restored,
     so starting several Sked editors never duplicates a running one's
     unsaved buffers.
     If several windows were closed, the unsaved buffers of all of them come
     back in one window. Each buffer carries the id of its window.
     The store also lists the open files without changes ({ open: true }), but
     not their text: they are opened again, unless the session was ended by
     File > Exit, which empties the store. */

  var windowId = Date.now().toString(36) + Math.random().toString(36).slice(2);
  var recovery = { docs: 0, windows: [], hidden: false, // restored so far
                   ended: false,     // by File > Exit: nothing is to come back
                   claiming: false }; // what was claimed is not in tabs yet
  var REOPEN_WAIT_MS = 4000; // for one file, which may be on a drive that is gone
  var RECOVERY_DELAY_MS = 600;
  var recoveryTimer = null;

  function hasRecoveryStore() {
    return Bridge.isNative() || Bridge.mode() === 'devserver';
  }

  function buildRecoveryData() {
    var out = [];
    if (recovery.ended) return out;
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (!t.dirty) {
        if (t.path) out.push({ window: windowId, open: true, front: t === activeTab, title: t.title, path: t.path, format: t.savedFormat,
                               grammarOverride: t.grammarOverride, view: packView(t) });
        continue;
      }
      var undo = packUndo(t, PACK_RECOVERY);
      out.push({ window: windowId, front: t === activeTab, changed: t.changed, title: t.title, path: t.path, text: t.textarea.value,
                 encoding: t.encoding, eol: t.eol, bom: t.bom, mixedEol: t.mixedEol,
                 grammarOverride: t.grammarOverride, stamp: t.stamp,
                 undo: undo, saved: packSaved(t, undo), view: packView(t) });
    }
    return out;
  }

  function recoverySyncNow() {
    if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
    if (!hasRecoveryStore() || recovery.claiming) return Promise.resolve();
    var data = buildRecoveryData();
    return Bridge.recoveryStore(data.length ? JSON.stringify(data) : '');
  }

  function scheduleRecoverySync() {
    if (!hasRecoveryStore()) return;
    recovery.ended = false; // still in use: a browser may refuse to close the window
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(recoverySyncNow, RECOVERY_DELAY_MS);
  }

  // The same text twice helps nobody.
  function isOpenAlready(d) {
    return tabs.some(function (t) {
      return t.textarea.value === d.text && t.encoding === d.encoding && t.eol === d.eol && t.bom === !!d.bom &&
             (t.path && d.path ? samePath(t.path, d.path) : !t.path && !d.path);
    });
  }

  // For the tooltip of a tab.
  function recoveredNote(tab) {
    var r = tab.recovered;
    if (!r) return '';
    return '\nRecovered from ' + (recovery.windows.length > 1
      ? 'closed window ' + (recovery.windows.indexOf(r.window) + 1) : 'the last session') +
      (r.changed ? ', last changed ' + new Date(r.changed).toLocaleString() : '');
  }

  // Stays until it is closed, or until everything restored is saved or closed.
  function renderRecoveryBar() {
    var bar = document.getElementById('recoverybar');
    bar.hidden = recovery.hidden || !tabs.some(function (t) { return t.recovered; });
    if (bar.hidden) return;
    var several = [];
    tabs.forEach(function (t) {
      if (t.recovered && sameFileTabs(t).length && several.indexOf(t.title) === -1) several.push(t.title);
    });
    bar.querySelector('span').textContent = 'Recovered ' +
      (recovery.docs === 1 ? '1 unsaved document' : recovery.docs + ' unsaved documents') + ' from ' +
      (recovery.windows.length > 1 ? recovery.windows.length + ' closed windows.' : 'the last session.') +
      (several.length ? ' Different versions of the same file: ' + several.join(', ') + '.' : '');
  }

  // A Sked that seemed to be running at the start may just have been closing:
  // it ends a little later than its window. So look again for a while.
  async function restoreLater() {
    var waits = [1500, 2000, 3000, 5000];
    for (var i = 0; i < waits.length; i++) {
      await new Promise(function (r) { setTimeout(r, waits[i]); });
      while (modalOpen() || document.getElementById('context-menu') || document.querySelector('.menu.open')) {
        await new Promise(function (r) { setTimeout(r, 300); });
      }
      if (exiting) return;
      var rec = await restoreFromRecovery();
      if (rec.restored) {
        setMessage('Restored ' + rec.restored + ' more unsaved document(s)');
        checkDisk();
      } else if (rec.reopened) {
        setMessage('Reopened ' + rec.reopened + ' more file(s) of the last session');
      }
      if (!rec.skipped) return;
    }
  }

  async function restoreFromRecovery() {
    recovery.claiming = true;
    try {
      var claim = await Bridge.recoveryClaim();
      // the files are read first, so that all tabs appear at once and in order
      await Promise.all((claim && claim.tabs || []).map(async function (d) {
        if (!d.open || d.window === windowId || findTabByPath(d.path)) return;
        d.file = await Promise.race([Bridge.openByPath(d.path),
                                     new Promise(function (r) { setTimeout(r, REOPEN_WAIT_MS, null); })]);
      }));
    } finally {
      recovery.claiming = false;
    }
    return restoreTabs(claim);
  }

  // A file that was open without changes. Returns its tab.
  function reopenFile(d) {
    var dec = decodeAgain(d.file.bytes, d.format);
    var tab = createTab({ title: d.file.name, path: d.file.path, text: dec.text, encoding: dec.encoding, eol: dec.eol,
                          bom: dec.bom, mixedEol: dec.mixedEol, stamp: d.file.stamp, grammarOverride: d.grammarOverride || null });
    try { restoreView(tab, d.view); } catch (e) { /* only the caret */ }
    autoPreview(tab);
    return tab;
  }

  function restoreTabs(claim) {
    var out = { restored: 0, reopened: 0, skipped: 0, kept: 0 };
    if (!claim) return out;
    out.skipped = claim.skipped || 0;
    out.kept = claim.kept || 0;
    // (a later claim returns the buffers of this window, too)
    var data = (claim.tabs || []).filter(function (d) { return d.window !== windowId; });
    if (!data.length) return out;
    var front = activeTab, wasFront = null, missing = [];
    data.forEach(function (d) {
      if (!d.open && recovery.windows.indexOf(d.window) === -1) recovery.windows.push(d.window);
    });
    for (var i = 0; i < data.length; i++) {
      var d = data[i];
      if (d.open) {
        var same = findTabByPath(d.path);
        if (!same && d.file) { same = reopenFile(d); out.reopened++; }
        if (!same) missing.push(d.path);
        else if (d.front) wasFront = same;
        continue;
      }
      if (isOpenAlready(d)) continue;
      var clean = tabs.filter(function (t) { return !t.dirty && !t.recovered && d.path && t.path && samePath(t.path, d.path); })[0];
      var tab = createTab({ title: freeTitle(d), changed: d.changed, path: d.path || null, text: d.text || '',
                            encoding: d.encoding || 'UTF-8', eol: d.eol || defaultEol(),
                            bom: !!d.bom, mixedEol: !!d.mixedEol,
                            grammarOverride: d.grammarOverride || null, stamp: d.stamp });
      tab.savedText = null; // unsaved work, unless it gets back to the saved text (see below)
      tab.dirty = true;
      tab.recovered = { window: d.window, changed: d.changed };
      out.restored++;
      if (clean) { // the unsaved text takes the place of what is on disk
        if (clean === front) front = tab;
        if (clean === wasFront) wasFront = tab;
        removeTab(clean);
        activateTab(tab);
      }
      if (d.front) wasFront = tab;
      rehighlight(tab, true);
      try {
        unpackSaved(tab, d.saved, unpackUndo(tab, d.undo));
        restoreView(tab, d.view);
      } catch (e) { /* the text is what matters */ }
      autoPreview(tab);
    }
    recovery.docs += out.restored;
    if (out.restored) recovery.hidden = false;
    if (front || wasFront) activateTab(front || wasFront); // later on: do not disturb
    if (missing.length) tell('Could not reopen ' + missing.join(', '));
    renderTabBar();
    showActiveTab(); // the marks of unsaved text have moved it
    updateTitle();
    // This instance is the buffers' owner now: mirror them into its own
    // store immediately, so the chain survives further restarts.
    recoverySyncNow();
    return out;
  }

  /* ================= Selection menu ================= */
  /* Fixed group: Select All, Select to Matching Delimiter.
     Below it the CONFIGURED commands from the [selection] section of the
     config file, in ascending command-ID order, enabled only when the
     selection is nonempty. Nothing is hardwired: the default commands
     live in the ~/.skedrc that Sked creates on the first run — an empty
     or missing [selection] section yields an empty group.
     Line format (one command per line):
       <id>: <Menu Name> [<Shortcut as written>] = <symbol | "command line">
     The id is a number starting from 0 and determines menu order; the
     shortcut text is shown exactly as written and bound as a key combo;
     the definition is either a predefined symbol (lowercase, uppercase,
     titlecase, trim-eol, trim, sort-asc, sort-desc, reverse-lines) or a
     external command: run <command line>. */

  // Apply fn to the array of selected lines. A final newline ends the last
  // line; it does not start another, empty one that takes part.
  function mapLines(t, fn) {
    var tail = /\n$/.test(t) ? '\n' : '';
    return fn(t.slice(0, t.length - tail.length).split('\n')).join('\n') + tail;
  }

  var SELECT_TRANSFORMS = {
    'lowercase':     { label: 'Convert to lowercase',
                       fn: function (t) { return t.toLowerCase(); } },
    'uppercase':     { label: 'Convert to UPPERCASE',
                       fn: function (t) { return t.toUpperCase(); } },
    'titlecase':     { label: 'Convert to Title Case',
                       fn: function (t) {
                         return t.toLowerCase().replace(/(^|[\s([{])(\S)/g, function (m, a, b) { return a + b.toUpperCase(); });
                       } },
    'trim-eol':      { label: 'Trim Trailing Spaces',
                       fn: function (t) { return t.split('\n').map(function (l) { return l.replace(/[ \t]+$/, ''); }).join('\n'); } },
    'trim':          { label: 'Trim Leading and Trailing Spaces',
                       fn: function (t) { return t.replace(/^\s+|\s+$/g, ''); } },
    'sort-asc':      { label: 'Sort Lines Ascending',
                       fn: function (t) { return mapLines(t, function (a) { return a.sort(); }); } },
    'sort-desc':     { label: 'Sort Lines Descending',
                       fn: function (t) { return mapLines(t, function (a) { return a.sort().reverse(); }); } },
    'reverse-lines': { label: 'Reverse Line Order',
                       fn: function (t) { return mapLines(t, function (a) { return a.reverse(); }); } }
  };

  var selectionLines = [];    // raw [selection] lines from the config
  var selectionCommands = []; // [{ id, label, shortcutText, binding, kind, symbol, template }]

  /* ---- shortcut parsing: "Ctrl+Alt+U" -> {ctrl, shift, alt, key} ---- */

  function parseShortcut(text) {
    if (!text) return null;
    var parts = String(text).split('+');
    var binding = { ctrl: false, shift: false, alt: false, key: null };
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      var low = p.toLowerCase();
      if (i < parts.length - 1) {
        if (low === 'ctrl' || low === 'control') binding.ctrl = true;
        else if (low === 'shift') binding.shift = true;
        else if (low === 'alt') binding.alt = true;
        else return null;
      } else {
        if (/^f([1-9]|1[0-2])$/.test(low)) binding.key = 'F' + low.slice(1);
        else if (/^[a-z0-9]$/.test(low)) binding.key = low;
        else if (low === 'del' || low === 'delete') binding.key = 'Delete';
        else if (low === 'home') binding.key = 'Home';
        else if (low === 'end') binding.key = 'End';
        else return null;
      }
    }
    return binding.key ? binding : null;
  }

  function matchShortcut(e, b) {
    if (!!e.ctrlKey !== b.ctrl || !!e.altKey !== b.alt || !!e.shiftKey !== b.shift) return false;
    var k = e.key;
    // with Shift a digit key reports its symbol ('!' for 1): use the key code
    if (/^[0-9]$/.test(b.key) && e.code === 'Digit' + b.key) return true;
    if (b.key.length === 1) return k.toLowerCase() === b.key;
    return k === b.key;
  }

  // Built-in key combos a selection shortcut must not steal.
  function shortcutConflicts(b) {
    if (!b.ctrl && !b.alt) return true; // bare keys / Shift+key belong to typing
    var k = b.key;
    if (b.ctrl && !b.alt) {
      if (['z', 'y', 'x', 'c', 'v', 'a', 's', 'o', 'n', 'f', 'h', 'g', 'w', 'q'].indexOf(k) !== -1) return true;
      if (b.shift && (k === 's')) return true;
    }
    if (!b.ctrl && !b.shift && (k === 'F3' || k === 'F5')) return true;
    if (!b.ctrl && b.shift && k === 'F3') return true;
    return false;
  }

  /* ---- [selection] line parsing ---- */

  function parseSelectionConfig(lines) {
    var byId = {}, unknown = [], warnings = [], legacy = [];
    for (var i = 0; i < (lines || []).length; i++) {
      var line = String(lines[i]).trim();
      if (!line || line.charAt(0) === '#') continue;
      var m = line.match(/^(\d+)\s*:\s*(.+)$/);
      if (!m) { legacy.push(line); continue; } // old forms: handled below
      var id = parseInt(m[1], 10);
      var rest = m[2];
      var eq = rest.indexOf('=');
      if (eq === -1) { warnings.push('line without = ignored: ' + line); continue; }
      var left = rest.slice(0, eq).trim();
      var def = rest.slice(eq + 1).trim();
      var shortcutText = null;
      var bm = left.match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
      if (bm) { left = bm[1].trim(); shortcutText = bm[2].trim(); }
      var label = left;
      var cmd = { id: id, label: label, shortcutText: shortcutText, binding: null,
                  kind: null, symbol: null, template: null };
      var rm = def.match(/^run\s+(.+)$/);
      if (rm) {
        // external command: the word "run", whitespace, then the command
        // line exactly as written (no quoting, no backslash escaping)
        var tmpl = rm[1];
        if (tmpl.indexOf('${IN}') === -1 || tmpl.indexOf('${OUT}') === -1) {
          warnings.push('selection command ' + id + ': a run command must contain ${IN} and ${OUT}');
          continue;
        }
        cmd.kind = 'external';
        cmd.template = tmpl;
        if (!cmd.label) cmd.label = tmpl;
      } else if (def.charAt(0) === '"') {
        warnings.push('selection command ' + id + ': quoted command lines are not supported — write: run <command>');
        continue;
      } else if (SELECT_TRANSFORMS[def]) {
        cmd.kind = 'transform';
        cmd.symbol = def;
        if (!cmd.label) cmd.label = SELECT_TRANSFORMS[def].label;
      } else {
        unknown.push(def);
        continue;
      }
      if (cmd.shortcutText) {
        cmd.binding = parseShortcut(cmd.shortcutText);
        if (!cmd.binding) {
          warnings.push('bad shortcut "' + cmd.shortcutText + '" for selection command ' + id);
        } else if (shortcutConflicts(cmd.binding)) {
          cmd.binding = null;
          warnings.push('shortcut "' + cmd.shortcutText + '" for selection command ' + id + ' conflicts with a built-in shortcut');
        }
      }
      if (byId[id]) warnings.push('duplicate selection command id ' + id + ' — the last line wins');
      byId[id] = cmd;
    }
    /* legacy phase-1 forms: a bare symbol or "transform <id> = <label>" */
    var nextId = 0;
    for (var k in byId) { if (byId.hasOwnProperty(k)) nextId = Math.max(nextId, parseInt(k, 10) + 1); }
    for (var j = 0; j < legacy.length; j++) {
      var lm = legacy[j].match(/^transform\s+([A-Za-z0-9_-]+)\s*(?:=\s*(.+))?$/) ||
               legacy[j].match(/^([A-Za-z0-9_-]+)\s*$/);
      if (!lm) { warnings.push('unparseable [selection] line ignored: ' + legacy[j]); continue; }
      if (!SELECT_TRANSFORMS[lm[1]]) { unknown.push(lm[1]); continue; }
      byId[nextId] = { id: nextId, label: (lm[2] && lm[2].trim()) || SELECT_TRANSFORMS[lm[1]].label,
                       shortcutText: null, binding: null, kind: 'transform', symbol: lm[1], template: null };
      nextId++;
    }
    var ids = Object.keys(byId).map(function (x) { return parseInt(x, 10); })
                     .sort(function (a, b) { return a - b; });
    var out = [];
    for (var n = 0; n < ids.length; n++) out.push(byId[ids[n]]);
    return { commands: out, unknown: unknown, warnings: warnings };
  }

  function applySelectionConfig(lines) {
    selectionLines = Array.isArray(lines) ? lines : [];
    var parsed = parseSelectionConfig(selectionLines);
    selectionCommands = parsed.commands;
    var msgs = [];
    if (parsed.unknown.length) msgs.push('Unknown [selection] command(s): ' + parsed.unknown.join(', '));
    for (var i = 0; i < parsed.warnings.length; i++) msgs.push(parsed.warnings[i]);
    if (msgs.length) setMessage(msgs.join(' — '));
  }

  // Re-read the [selection] section — and the output size limit — from the
  // backend so hand-edited config values show up the next time the menu
  // opens (no restart needed here).
  async function refreshSelectionCommands() {
    var cfg = await Bridge.getConfig();
    if (cfg && Array.isArray(cfg.selection)) applySelectionConfig(cfg.selection);
    ['selectionOutputLimit', 'selectionTimeout'].forEach(function (key) {
      if (!cfg || !cfg.settings || cfg.settings[key] === undefined) return;
      var v = coerceSetting(key, cfg.settings[key]);
      if (v !== undefined) settings[key] = v;
    });
  }

  function buildSelectionMenu(menu) {
    var dd = menu.querySelector('.menu-dropdown');
    dd.innerHTML = '';
    var tab = activeTab;
    var hasTab = !!tab;
    var hasSel = hasTab && tab.textarea.selectionStart !== tab.textarea.selectionEnd;
    function sep() {
      dd.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
    }
    function add(cmd, label, shortcut, enabled) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.cmd = cmd;
      b.textContent = label;
      if (shortcut) {
        var sp = document.createElement('span');
        sp.className = 'shortcut';
        sp.textContent = shortcut;
        b.appendChild(sp);
      }
      if (!enabled) b.disabled = true;
      dd.appendChild(b);
    }
    add('selectall', 'Select All', 'Ctrl+A', hasTab);
    add('selectmatch', 'Select to Matching Delimiter', 'Ctrl+Shift+]', hasTab);
    sep();
    add('tabify', 'Convert Spaces to Tabs', '', hasSel);
    add('untabify', 'Convert Tabs to Spaces', '', hasSel);
    if (selectionCommands.length) {
      sep();
      for (var i = 0; i < selectionCommands.length; i++) {
        add('sel:' + i, selectionCommands[i].label, selectionCommands[i].shortcutText, hasSel);
      }
    }
  }

  function runSelectionCommand(idx) {
    var tab = activeTab;
    var c = selectionCommands[idx];
    if (!tab || !c) return;
    var ta = tab.textarea;
    var start = ta.selectionStart, end = ta.selectionEnd;
    if (start === end) return;
    if (c.kind === 'external') {
      runExternalCommand(c, start, end);
      return;
    }
    var sel = ta.value.slice(start, end);
    var result;
    try { result = SELECT_TRANSFORMS[c.symbol].fn(sel); }
    catch (e) { tell(c.label + ' failed: ' + ((e && e.message) || e)); return; }
    if (typeof result !== 'string' || result === sel) { tell(c.label + ': no change'); return; }
    ta.setRangeText(result, start, end, 'select'); // one undo step, result stays selected
    onTabInput(tab);
    setMessage(c.label + ' applied');
  }

  // External command (run <command>): the selection is written to a temp
  // file the command reads as ${IN}; its ${OUT} file replaces the selection.
  // ${COL} (0-based column of the selection start, as it is on the screen),
  // ${TAB} (distance of the tab stops) and ${ARGS} (asked in a small dialog,
  // inserted verbatim) are substituted here, as is ${MARGIN}, the right margin
  // column, whether its line is shown or not; ${IN}/${OUT} are substituted by
  // the backend. The replacement is a single undo step.
  async function runExternalCommand(c, start, end) {
    var tab = activeTab;
    var ta = tab.textarea;
    var sel = ta.value.slice(start, end);
    var template = c.template;
    var argsText = '';
    if (template.indexOf('${ARGS}') !== -1) {
      var answer = await showPrompt('Arguments:', '', 'Run', c.label);
      if (answer === null) { setMessage(c.label + ' cancelled'); return; }
      argsText = answer; // substituted verbatim, no sanitation
    }
    var cmdline = template.split('${COL}').join(String(columnOfOffset(ta.value, start)))
                          .split('${TAB}').join(String(settings.tabSize))
                          .split('${MARGIN}').join(String(settings.rightMargin))
                          .split('${ARGS}').join(argsText);
    setMessage('Running: ' + c.label + '…');
    var res = await Bridge.runFilter(cmdline, sel, settings.selectionOutputLimit, settings.selectionTimeout);
    if (tabs.indexOf(tab) === -1) return; // the tab was closed meanwhile
    if (!res) { tell(c.label + ': external commands need the native app or the dev server'); return; }
    if (!res.ok) {
      tell(c.label + ': ' + (res.error || 'failed') +
                 (res.size ? ' (' + res.size + ' bytes, limit ' + settings.selectionOutputLimit + ')' : ''));
      return;
    }
    if (res.code !== 0) { tell(c.label + ' exited with code ' + res.code + ' — selection unchanged'); return; }
    if (res.data == null) { tell(c.label + ' produced no output file — selection unchanged'); return; }
    var bytes = Bridge.b64ToBytes(res.data);
    for (var i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0) { tell(c.label + ': output contains zero bytes — selection unchanged'); return; }
    }
    var out;
    try { out = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { tell(c.label + ': output is not valid UTF-8 — selection unchanged'); return; }
    out = out.replace(/\r\n/g, '\n');
    if (end > ta.value.length || ta.value.slice(start, end) !== sel) {
      tell(c.label + ': the text changed while the command ran — result discarded');
      return;
    }
    ta.setRangeText(out, start, end, 'select'); // one undo step, result stays selected
    onTabInput(tab);
    ta.focus();
    setMessage(c.label + ' applied');
  }

  // Keyboard binding for configured selection commands: fires only when a
  // tab is open and the selection is nonempty (same rule as the menu).
  function runSelectionShortcut(e) {
    if (!activeTab) return false;
    if (activeTab.textarea.selectionStart === activeTab.textarea.selectionEnd) return false;
    for (var i = 0; i < selectionCommands.length; i++) {
      var b = selectionCommands[i].binding;
      if (b && matchShortcut(e, b)) { runSelectionCommand(i); return true; }
    }
    return false;
  }

  /* ================= commands ================= */

  function runCommand(cmd) {
    var tab = activeTab;
    if (tab) noteCaret(tab);
    if (!tab && ['new', 'open', 'reopenclosed', 'about', 'selembell', 'exit', 'wrap', 'fontbigger', 'fontsmaller',
                 'linenumbers', 'statusbar', 'margin', 'margincolumn',
                 'whitespace', 'nonascii', 'autoindent'].indexOf(cmd) === -1 &&
        cmd.indexOf('theme:') !== 0 && cmd.indexOf('indent:') !== 0 && cmd.indexOf('tabsize:') !== 0 && cmd.indexOf('recent:') !== 0 &&
        cmd.indexOf('new:') !== 0) return;
    if (cmd.indexOf('new:') === 0) { chooseNew(cmd.slice(4)); return; }
    if (cmd.indexOf('sel:') === 0) { runSelectionCommand(parseInt(cmd.slice(4), 10)); return; }
    if (cmd.indexOf('recent:') === 0) {
      var r = cmd.slice(7);
      if (r === 'clear') {
        Bridge.recentClear();
        setMessage('Recent files list cleared');
      } else {
        var idx = parseInt(r, 10);
        if (!isNaN(idx) && recentPaths[idx] != null) openRecentFile(recentPaths[idx]);
      }
      return;
    }
    if (cmd.indexOf('lang:') === 0) {
      var v = cmd.slice(5);
      tab.grammarOverride = v === 'auto' ? null : v;
      rehighlight(tab, true);
      return;
    }
    if (cmd.indexOf('enc:') === 0 || cmd.indexOf('eol:') === 0) {
      var before = fileFormat(tab), to = cmd.slice(4);
      if (cmd.indexOf('eol:') === 0) {
        tab.eol = to;
        tab.mixedEol = false; // saving writes this one everywhere
      } else {
        tab.bom = / BOM$/.test(to);
        tab.encoding = to.replace(/ BOM$/, '');
      }
      formatChanged(tab, before);
      return;
    }
    if (cmd.indexOf('theme:') === 0) {
      settings.theme = cmd.slice(6);
      applySettings();
      return;
    }
    if (cmd.indexOf('count:') === 0) {
      settings.statusCount = cmd.slice(6);
      saveSettings();
      updateStatus();
      return;
    }
    if (cmd.indexOf('indent:') === 0) {
      settings.indentSize = parseInt(cmd.slice(7), 10) || 2;
      saveSettings();
      return;
    }
    if (cmd.indexOf('tabsize:') === 0) {
      settings.tabSize = parseInt(cmd.slice(8), 10) || 8;
      applySettings();
      return;
    }
    switch (cmd) {
      case 'new': cmdNew(); break;
      case 'exit': cmdExit(); break;
      case 'open': cmdOpen(); break;
      case 'reopenclosed': reopenClosedTab(); break;
      case 'save': doSave(tab, false); break;
      case 'saveas': doSave(tab, true); break;
      case 'saveall': cmdSaveAll(); break;
      case 'print': printTab(tab, false); break;
      case 'printselection': printTab(tab, true); break;
      case 'close': closeTab(tab); break;
      case 'revert': revertTab(tab); break;
      case 'reopenencoding': reopenWithEncoding(tab); break;
      case 'undo': tab.textarea.focus(); undo(tab); break;
      case 'redo': tab.textarea.focus(); redo(tab); break;
      case 'selectmatch': selectToMatching(tab); break;
      case 'tabify': convertBlanks(tab, true); break;
      case 'untabify': convertBlanks(tab, false); break;
      case 'jumpmatch': jumpToMatching(tab); break;
      case 'cut': tab.textarea.focus(); document.execCommand('cut'); break;
      case 'copy':
        if (copyFromPreview(tab, true)) break;
        tab.textarea.focus(); document.execCommand('copy'); break;
      case 'paste': pasteCommand(tab, false); break;
      case 'copyindent': copyIndented(tab); break;
      case 'pasteindent': pasteCommand(tab, true); break;
      case 'find': openFind(false); break;
      case 'replace': openFind(true); break;
      case 'goto': gotoLine(); break;
      case 'definition': goToDefinition(tab); break;
      case 'selectall': tab.textarea.focus(); tab.textarea.select(); break;
      case 'insertchar': setTimeout(openCharacters, 0); break; // after the click that would close it
      case 'datetime': insertDateTime(tab); break;
      case 'comment': commentLines(tab, true); break;
      case 'uncomment': commentLines(tab, false); break;
      case 'blockcomment': commentBlock(tab, true); break;
      case 'unblockcomment': commentBlock(tab, false); break;
      case 'autoindent':
        settings.autoIndent = !settings.autoIndent;
        saveSettings();
        setMessage('Auto Indent is ' + (settings.autoIndent ? 'on' : 'off'));
        break;
      case 'wrap': settings.wordWrap = !settings.wordWrap; applySettings(); break;
      case 'fontbigger': setFontSize(settings.fontSize + 1); saveSettings(); break;
      case 'fontsmaller': setFontSize(settings.fontSize - 1); saveSettings(); break;
      case 'linenumbers': settings.lineNumbers = !settings.lineNumbers; applySettings(); break;
      case 'statusbar': settings.statusBar = !settings.statusBar; applySettings(); break;
      case 'margin': settings.showRightMargin = !settings.showRightMargin; applySettings(); break;
      case 'margincolumn': setRightMargin(); break;
      case 'whitespace':
        settings.showWhiteSpace = !settings.showWhiteSpace;
        applySettings();
        setMessage('White space is ' + (settings.showWhiteSpace ? 'shown' : 'not shown'));
        break;
      case 'reference': toggleReference(tab); break;
      case 'preview': togglePreview(tab); break;
      case 'autopreview': settings.autoPreview = !settings.autoPreview; saveSettings(); break;
      case 'openinbrowser': openInBrowser(tab); break;
      case 'nonascii': // the text may have none, hence the messages
        settings.showNonAscii = !settings.showNonAscii;
        applySettings();
        setMessage('Non-ASCII characters are ' + (settings.showNonAscii ? 'marked' : 'not marked'));
        break;
      case 'selembell':
        settings.selectionEmbellishment = !settings.selectionEmbellishment;
        applySettings();
        setMessage(settings.selectionEmbellishment
          ? 'Selection embellishment on — the browser may show its popups, all of them after a restart'
          : 'Selection embellishment off — browser popups suppressed, all of them after a restart');
        break;
      case 'about':
        // asked anew: sked --pick-engine may have changed the choice meanwhile
        Bridge.getConfig().then(function (cfg) {
          if (modalOpen()) return;
          skedDialog({ kind: 'alert', logo: true, message:
                    'Sked' + (appVersion ? ' ' + appVersion : '') +
                    ' — a simple editor with syntax coloring.\n\n' +
                    'C99 + WebUI shell, zero-dependency JS frontend.\n' +
                    'Grammars are data-only JSON files in grammars/.\n' +
                    'Running mode: ' + Bridge.mode() +
                    (cfg && cfg.engine ? '\nBrowser: ' + engineText(cfg.engine) : '') +
                    (configFilePath ? '\nConfig file: ' + configFilePath : '') });
        });
        break;
    }
  }

  // The browser that shows this window, for the About box. From sked itself:
  // some browsers pretend to be Chrome.
  function engineText(engine) {
    return engine.name + ({
      auto: ' (chosen by Sked)',
      chosen: ' (your choice)',
      next: ' (next start: ' + engine.chosen + ')',
      missing: ' (' + engine.chosen + ' is not available)'
    }[engine.how] || '');
  }

  /* ================= global keys, misc ================= */

  function modalOpen() {
    var veil = document.getElementById('dialog-veil');
    // looked for with each key, so not in the whole document with all the text
    for (var el = document.body.lastElementChild; el; el = el.previousElementSibling) if (el.className === 'sked-dialog-veil') return true;
    return !!(veil && veil.style.display !== 'none');
  }

  function initKeys() {
    // letting go of Alt after Alt+V must not take the keyboard to the browser's menu
    window.addEventListener('keyup', function (e) {
      if (e.key !== 'Alt' || !characters.altDown && !characters.panel) return;
      e.preventDefault();
      characters.altDown = false;
    });
    window.addEventListener('keydown', function (e) {
      // Ctrl+Alt combinations are for the [selection] shortcuts first (and
      // typed with AltGr on many keyboards); only a few are built-in.
      var mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      indentPasteUntil = 0;
      if (modalOpen()) {
        // A dialog is waiting: no command may run behind it, and the
        // browser must not act on the combination either. Text editing keys
        // keep working in the dialog's input field.
        if (e.key === 'F3' || e.key === 'F5' ||
            (mod && (/^[^acvxyz]$/i.test(e.key) || e.shiftKey && e.code === 'KeyC'))) e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && document.querySelector('.menu.open')) { e.preventDefault(); closeMenus(); return; }
      if (runSelectionShortcut(e)) { e.preventDefault(); return; }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.getModifierState('AltGraph') &&
          Characters.keyOf(e, function (k) { return k === 'v'; }) === 'v') {
        e.preventDefault();
        characters.altDown = true;
        if (!e.repeat) openCharacters();
        return;
      }
      if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && /^[at]$/i.test(e.key)) {
        e.preventDefault();
        if (!e.repeat) runCommand(e.key.toLowerCase() === 't' ? 'whitespace' : 'nonascii');
        return;
      }
      if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); if (e.shiftKey) cmdNewLast(); else cmdNew(); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); cmdOpen(); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (activeTab) doSave(activeTab, false); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (activeTab) doSave(activeTab, true); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === 't') { e.preventDefault(); reopenClosedTab(); }
      else if (mod && e.key.toLowerCase() === 'w') { e.preventDefault(); if (activeTab) closeTab(activeTab); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 'q') { e.preventDefault(); cmdExit(); }
      else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); if (activeTab) openFind(false); }
      else if (mod && e.key.toLowerCase() === 'h') { e.preventDefault(); if (activeTab) openFind(true); }
      else if (mod && e.key.toLowerCase() === 'g') { e.preventDefault(); gotoLine(); }
      else if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); runCommand('fontbigger'); }
      else if (mod && e.key === '-') { e.preventDefault(); runCommand('fontsmaller'); }
      // ; and : by what is typed, since other keyboards have them elsewhere, or
      // by the place of the key if that types another alphabet
      // (with Alt for block comments, but not where AltGr types them)
      else if ((mod || e.ctrlKey && e.altKey && !e.metaKey && !e.getModifierState('AltGraph')) &&
               (e.key === ';' || e.key === ':' || e.code === 'Semicolon' && /[^\x00-\x7F]/.test(e.key))) {
        e.preventDefault();
        runCommand((e.key === ':' || e.key !== ';' && e.shiftKey ? 'un' : '') + (e.altKey ? 'block' : '') + 'comment');
      }
      // \ or the key that has it on US keyboards: elsewhere it may need AltGr
      else if (mod && (e.key === '\\' || e.key === '|' || e.code === 'Backslash')) {
        e.preventDefault();
        if (!e.repeat) runCommand(e.shiftKey ? 'preview' : 'reference');
      }
      else if (mod && (e.key === '.' || e.code === 'Period' && /[^\x00-\x7F]/.test(e.key))) {
        e.preventDefault();
        if (!e.repeat) runCommand('definition');
      }
      else if (mod && (e.key.toLowerCase() === 'p' || e.code === 'KeyP' && /[^\x00-\x7F]/.test(e.key))) {
        e.preventDefault();
        if (!e.repeat) runCommand(e.shiftKey ? 'printselection' : 'print');
      }
      else if (mod && e.shiftKey && (e.key.toLowerCase() === 'c' || e.code === 'KeyC' && /[^\x00-\x7F]/.test(e.key))) {
        e.preventDefault(); // the browser would open its developer tools
        if (!e.repeat && !/^INPUT$/.test(document.activeElement.tagName)) runCommand('copyindent');
      }
      else if (mod && e.shiftKey && (e.key.toLowerCase() === 'v' || e.code === 'KeyV' && /[^\x00-\x7F]/.test(e.key))) {
        // in the text the browser pastes, see onPaste; in the Find bar as usual
        if (activeTab && document.activeElement === activeTab.textarea) indentPasteUntil = Date.now() + 1000;
        else if (!/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); runCommand('pasteindent'); }
      }
      else if (mod && e.key === 'Tab') {
        e.preventDefault();
        if (tabs.length > 1) {
          var idx = tabs.indexOf(activeTab);
          activateTab(tabs[(idx + (e.shiftKey ? -1 + tabs.length : 1)) % tabs.length]);
        }
      }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); if (activeTab) undo(activeTab); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); if (activeTab) redo(activeTab); }
      else if (mod && e.shiftKey && e.code === 'BracketRight') { e.preventDefault(); if (activeTab) selectToMatching(activeTab); }
      else if (mod && !e.shiftKey && e.code === 'BracketRight') { e.preventDefault(); if (activeTab) jumpToMatching(activeTab); }
      else if (e.key === 'F3') { e.preventDefault(); findNext(e.shiftKey); }
      else if (e.key === 'F5') { e.preventDefault(); if (activeTab) insertDateTime(activeTab); }
      else if (e.key === 'Escape' && findState.visible) { closeFind(); }
    });
  }

  function initFindBar() {
    var bar = document.getElementById('findbar');
    var input = document.getElementById('find-text');
    var on = function (id, fn) { document.getElementById(id).addEventListener('click', fn); };
    var options = { 'find-case': 'findCase', 'find-word': 'findWord', 'find-regexp': 'findRegexp',
                    'find-mark': 'findMarkAll' };
    var showOptions = function () {
      for (var id in options) {
        var b = document.getElementById(id), state = settings[options[id]];
        b.classList.toggle('on', state);
        b.setAttribute('aria-pressed', String(state));
      }
    };
    var toggle = function (id) {
      settings[options[id]] = !settings[options[id]];
      showOptions();
      saveSettings();
      if (id === 'find-mark') { if (activeTab) drawMarks(activeTab); }
      else refreshFind(true);
    };
    Object.keys(options).forEach(function (id) { on(id, function () { toggle(id); }); });
    showOptions();
    on('find-mode', function () { openFind(!bar.classList.contains('replace')); });
    on('find-next', function () { findNext(false); });
    on('find-prev', function () { findNext(true); });
    on('replace-one', replaceOne);
    on('replace-all', replaceAll);
    on('find-close', closeFind);
    // clicking a button leaves the keyboard where it is, in the bar or the text
    bar.addEventListener('mousedown', function (e) {
      if (e.target.closest('button')) e.preventDefault();
    });
    input.addEventListener('input', function () {
      var slow = settings.findRegexp || (activeTab && activeTab.textarea.value.length > 300000);
      clearTimeout(findState.timer);
      findState.typing = true;
      if (slow) findState.timer = setTimeout(refreshFind, 150, true);
      else refreshFind(true);
    });
    var keys = { KeyC: 'find-case', KeyW: 'find-word', KeyR: 'find-regexp', KeyA: 'find-mark' };
    bar.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && keys[e.code]) {
        e.preventDefault();
        toggle(keys[e.code]);
      } else if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        findNext(e.shiftKey);
      } else if (e.key === 'Enter' && e.target.id === 'replace-text') {
        e.preventDefault();
        replaceOne();
      }
    });
  }

  // Files dragged into the page from outside: see dragEntered() in bridge.js
  function filesDraggedIn(e) {
    if (e.relatedTarget || !e.dataTransfer || modalOpen()) return;
    if (Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1) Bridge.dragEntered();
  }

  async function findTabByHandle(handle) {
    for (var i = 0; i < tabs.length; i++) {
      try { if (tabs[i].handle && await tabs[i].handle.isSameEntry(handle)) return tabs[i]; } catch (e) {}
    }
    return null;
  }

  async function openTabOf(f) {
    return f.path ? findTabByPath(f.path) : f.handle ? await findTabByHandle(f.handle) : null;
  }

  // list: what openFileObject() takes, or { name, failed: true }. A file that
  // is open already gets its tab shown.
  async function openDropped(list) {
    list = await agreedFiles(list);
    var opened = 0, failed = [], note = '';
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (f.failed) { failed.push(f.name); continue; }
      var open = await openTabOf(f);
      if (open) activateTab(open);
      else openFileObject(f);
      if (f.path) Bridge.recentTouch(f.path);
      note = open ? 'Switched to ' + open.title : document.getElementById('st-msg').textContent;
      opened++;
    }
    if (opened) setMessage(opened === 1 ? note : 'Opened ' + opened + ' files');
    if (failed.length) tell('Could not open ' + failed.join(', '));
  }

  // The native app has caught a drop
  window.skedDropped = async function (paths) {
    if (modalOpen()) return;
    openDropped(await Promise.all(paths.map(async function (path) {
      return await Bridge.openByPath(path, LARGE_FILE) || { name: Bridge.baseName(path), failed: true }; // a folder, for one
    })));
  };

  function initDragDrop() {
    document.getElementById('theme-link').addEventListener('load', themeLoaded);
    window.addEventListener('dragenter', filesDraggedIn);
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', async function (e) {
      e.preventDefault();
      if (modalOpen() || !e.dataTransfer) return;
      // No paths here. Some browsers give handles, which can at least be saved to.
      // All are asked for first: the lists are gone after the first wait.
      var files = Array.from(e.dataTransfer.files || []);
      var items = Array.from(e.dataTransfer.items || []).filter(function (item) { return item.kind === 'file'; });
      openDropped(await Promise.all(files.map(async function (file, i) {
        var item = items.length === files.length && items[i], asked = null;
        try { asked = item && item.getAsFileSystemHandle && item.getAsFileSystemHandle(); } catch (e) {}
        var handle = null;
        try { handle = await asked; } catch (e) {}
        var f = handle && handle.kind === 'file' && await Bridge.openByHandle(handle, LARGE_FILE);
        if (f) return f;
        try { return await Bridge.readFileObject(file, LARGE_FILE); }
        catch (e) { return { name: file.name, failed: true }; } // a folder, for one
      })));
    });
  }

  function initLayoutResync() {
    // Window resizing changes wrap widths and scrollbar presence; keep the
    // highlight layer, gutter and textarea aligned.
    window.addEventListener('resize', function () {
      tabs.forEach(bringBackFar);
      for (var i = 0; i < tabs.length; i++) {
        syncScrollPad(tabs[i]);
        updateGutter(tabs[i]);
        drawMarks(tabs[i]);
        drawSigns(tabs[i]);
        layoutReference(tabs[i]);
      }
    });
  }

  var exiting = false;
  function initUnloadGuard() {
    if (hasRecoveryStore()) {
      // Unsaved work is mirrored to the recovery store, so closing the
      // window is always safe and Sked never summons the browser's own
      // "Leave site?" dialog. Flush the mirror when the page hides.
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') recoverySyncNow();
      });
      return;
    }
    // Plain static hosting has no recovery store: keep the native guard.
    window.addEventListener('beforeunload', function (e) {
      if (exiting) return;
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].dirty) { e.preventDefault(); e.returnValue = ''; return; }
      }
    });
  }

  /* ================= startup ================= */

  async function startup() {
    loadSettings();
    loadVersion(); // nothing waits for it
    await Bridge.init();
    var cfg = await loadBackendSettings();
    if (cfg && Array.isArray(cfg.selection)) applySelectionConfig(cfg.selection);
    if (cfg && Array.isArray(cfg.characters)) characters.lines = cfg.characters;
    await loadExtensions();
    applySettings();
    applyExtensionConfig(cfg && Array.isArray(cfg.extensions) ? cfg.extensions : []);
    initMenus();
    initTabStrip();
    initKeys();
    initFindBar();
    document.querySelector('#recoverybar button').addEventListener('click', function () {
      recovery.hidden = true;
      renderRecoveryBar();
      focusTab();
    });
    initDragDrop();
    initLayoutResync();
    initZoomGesture();
    initUnloadGuard();
    document.getElementById('newtab').addEventListener('click', function (e) { if (e.shiftKey) cmdNewLast(); else cmdNew(); });
    document.getElementById('welcome').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-cmd]');
      if (b) runCommand(b.dataset.cmd);
    });
    var veil = document.getElementById('dialog-veil');
    if (veil) veil.addEventListener('keydown', function (e) { e.preventDefault(); });

    var files = await Bridge.startupFiles(LARGE_FILE), doubtful = [];
    // Unsaved work comes back first, whether or not files were given on the
    // command line; those open after it and end up in front. A window opened
    // for a tab of another one shows only this tab.
    var rec = { restored: 0, reopened: 0, skipped: 0, kept: 0 };
    var moved = await Bridge.movedClaim();
    if (moved === undefined) rec = await restoreFromRecovery();
    else if (!await takeMovedTab(moved)) { exiting = true; window.close(); }
    var restored = rec.restored, skippedLive = rec.skipped;
    if (skippedLive) restoreLater();
    var notes = '';
    for (var i = 0; i < files.length; i++) {
      var open = findTabByPath(files[i].path);
      if (open) { activateTab(open); continue; } // e.g. just recovered
      if (doubtsAbout(files[i])) { doubtful.push(files[i]); continue; }
      var dec = decodeBytes(files[i].bytes);
      autoPreview(createTab({ title: files[i].name, path: files[i].path, text: dec.text, encoding: dec.encoding,
                              eol: dec.eol, bom: dec.bom, mixedEol: dec.mixedEol, stamp: files[i].stamp }));
      if (openNote(dec)) notes = files[i].name + openNote(dec);
      if (files[i].path) Bridge.recentTouch(files[i].path);
    }
    window.addEventListener('focus', checkDisk);
    updateStatus(); // without a tab this shows the welcome screen
    updateTitle();
    var rc = cfg ? (cfg.recent || []) : await Bridge.recentFiles(); // also tells the user the backend answered
    setMessage('Ready — ' + Bridge.mode() + ' mode, ' + registry.grammars.length + ' grammar(s), ' +
               themeNames.length + ' theme(s), ' +
               (rc === null ? 'recent list unavailable' : rc.length + ' recent file(s)') +
               (configFilePath ? ' — ' + configFilePath : ''));
    if (restored) {
      setMessage('Restored ' + restored + ' unsaved buffer(s) from the previous session — not yet saved');
    } else if (rec.reopened) {
      setMessage('Reopened ' + rec.reopened + ' file(s) of the last session');
    } else if (skippedLive) {
      setMessage('The documents of ' + skippedLive + ' other Sked window(s) stay there');
    }
    if (notes) setMessage(notes);
    if (rec.kept) {
      showAlert(rec.kept + ' damaged recovery file(s) could not be restored.\nThey were kept in your home ' +
                'folder as .sked-recovery-….json.damaged');
    }
    if (doubtful.length) openDropped(doubtful); // not waited for: the window is shown after the startup
    checkDisk(); // files of restored tabs may have changed since
  }

  // bridge.js reports errors through this instead of window.alert
  window.skedAlert = showAlert;
  window.skedConfirm = showConfirm;
  window.skedPrompt = showPrompt;

  // The native app keeps its window out of sight until the page is complete
  // (also after a failed startup): report once everything has been painted.
  function reportReady() {
    var done = false;
    function report() { if (!done) { done = true; Bridge.uiReady(); } }
    requestAnimationFrame(function () { requestAnimationFrame(report); });
    setTimeout(report, 300); // no frames are drawn for a covered window
  }

  startup().finally(reportReady);
})();
