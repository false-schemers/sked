/*
 * preview.js — how a Markdown or HTML text looks (View > Preview Pane).
 *
 *  - render(text): Markdown to HTML, by markdown-it (vendor/markdown-it) and
 *    what GitHub adds to it: task lists, alerts, footnotes, ~single tildes~,
 *    links to headings, front matter. Elements get data-sked-line, the line of
 *    the text (from 0) they come from.
 *  - markLines(html): the same attribute for the tags of an HTML text.
 *  - Page: a frame that shows such HTML. No script runs in it, no form is sent
 *    and no link leaves it, whatever the text says: the frame is sandboxed, and
 *    a Content-Security-Policy lets it load nothing by itself. Images and
 *    styles next to the file are read by the app and handed over as blobs;
 *    those on the internet only if the user asked for them.
 *
 * The first two have no DOM and work in Node, too: test/preview-test.js.
 */
(function (global) {
  'use strict';

  var LINE = 'data-sked-line';

  function escapeHtml(s) {
    return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }

  /* ================= Markdown ================= */

  // GitHub shows these tags as text
  var NOT_ALLOWED = /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[\s\/>]|$))/gi;

  // markdownit: the library. codeHtml(code, language) returns colored HTML, or
  // '' if it does not know the language.
  function createRenderer(markdownit, codeHtml) {
    var md = markdownit({ html: true, linkify: true });
    // "readme.md" and "a.b" are no links, www.a.b is
    md.linkify.set({ fuzzyLink: false });
    md.linkify.add('www.', {
      validate: function (text, pos, self) {
        var m = /^[^\s<>]+/.exec(text.slice(pos));
        // the rest as after "http:"
        return m ? Math.max(0, self.testSchemaAt('http://www.' + m[0], 'http:', 5) - 6) : 0;
      },
      normalize: function (match) { match.url = 'http://' + match.url; }
    });
    md.block.ruler.before('reference', 'footnote_def', footnoteDefinition, { alt: ['paragraph', 'reference'] });
    md.inline.ruler.before('strikethrough', 'single_tilde', singleTilde);
    md.inline.ruler.before('link', 'footnote_ref', footnoteReference);
    md.core.ruler.push('sked', function (state) {
      footnotesToEnd(state);
      taskLists(state);
      alerts(state);
      headingIds(state);
      state.tokens.forEach(function (t) {
        if (t.map && t.nesting !== -1 && t.type !== 'inline') t.attrSet(LINE, String(t.map[0]));
      });
    });
    var rules = md.renderer.rules;
    rules.html_block = rules.html_inline = function (tokens, i) { return tokens[i].content.replace(NOT_ALLOWED, '&lt;'); };
    rules.fence = rules.code_block = function (tokens, i, options, env, self) {
      var t = tokens[i], lang = t.type === 'fence' ? md.utils.unescapeAll(t.info).trim().split(/\s+/)[0] : '';
      if (t.type === 'fence') t.attrJoin('class', 'fenced');
      return '<pre' + self.renderAttrs(t) + '><code>' +
             (lang && codeHtml && codeHtml(t.content, lang) || escapeHtml(t.content)) + '</code></pre>\n';
    };
    rules.footnote_ref = function (tokens, i) {
      var m = tokens[i].meta;
      return '<sup><a href="#fn-' + m.number + '" id="fnref-' + m.number + (m.again ? '-' + m.again : '') + '">' + m.number + '</a></sup>';
    };
    rules.footnotes_open = function () { return '<section class="footnotes"><ol>\n'; };
    rules.footnotes_close = function () { return '</ol></section>\n'; };
    rules.footnote_open = function (tokens, i) { return '<li id="fn-' + tokens[i].meta.number + '">'; };
    rules.footnote_close = function () { return '</li>\n'; };
    rules.footnote_back = function (tokens, i) { return ' <a href="#fnref-' + tokens[i].meta.number + '">\u21A9\uFE0E</a>'; };
    return {
      render: function (text) {
        // front matter becomes empty lines, so that the others keep their numbers
        var front = /^---[ \t]*\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(text), html = '';
        if (front && front.index === 0) {
          text = front[0].replace(/[^\n]+/g, '') + text.slice(front[0].length);
          if (front[1].trim()) html = '<pre class="front" ' + LINE + '="0"><code>' + escapeHtml(front[1]) + '</code></pre>\n';
        }
        return html + md.render(text, {});
      }
    };
  }

  // [^name]: text, also over several blocks if these are indented
  function footnoteDefinition(state, startLine, endLine, silent) {
    var start = state.bMarks[startLine] + state.tShift[startLine], max = state.eMarks[startLine];
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    var m = /^\[\^([^\]\s]+)\]:/.exec(state.src.slice(start, max));
    if (!m) return false;
    if (silent) return true;
    var name = m[1].toUpperCase(), defined = state.env.footnotes || (state.env.footnotes = Object.create(null));
    var open = state.push('footnote_open', '', 1);
    open.meta = { name: name };
    if (!defined[name]) defined[name] = { open: open, number: 0, uses: 0 };

    // the text after the colon is like an indented line
    var pos = start + m[0].length, text = pos;
    while (text < max && /[ \t]/.test(state.src.charAt(text))) text++;
    var old = [state.bMarks[startLine], state.tShift[startLine], state.sCount[startLine], state.parentType];
    state.bMarks[startLine] = pos;
    state.tShift[startLine] = text - pos;
    state.blkIndent += 4;
    state.sCount[startLine] = state.blkIndent;
    state.parentType = 'footnote';
    state.md.block.tokenize(state, startLine, endLine, true);
    state.blkIndent -= 4;
    state.bMarks[startLine] = old[0];
    state.tShift[startLine] = old[1];
    state.sCount[startLine] = old[2];
    state.parentType = old[3];
    if (state.line === startLine) state.line++; // nothing but the name
    state.push('footnote_close', '', -1);
    return true;
  }

  function footnoteReference(state, silent) {
    if (state.src.charCodeAt(state.pos) !== 0x5B || !state.env.footnotes) return false;
    var m = /^\[\^([^\]\s]+)\]/.exec(state.src.slice(state.pos, state.posMax));
    var note = m && state.env.footnotes[m[1].toUpperCase()];
    if (!note) return false;
    if (!silent) {
      var order = state.env.footnoteOrder || (state.env.footnoteOrder = []);
      if (!note.number) note.number = order.push(note);
      state.push('footnote_ref', '', 0).meta = { number: note.number, again: note.uses++ };
    }
    state.pos += m[0].length;
    return true;
  }

  // Notes come last, in the order they are referred to; others not at all.
  function footnotesToEnd(state) {
    if (!state.env.footnotes) return;
    var rest = [], bodies = new Map(), stack = [];
    state.tokens.forEach(function (t) {
      if (t.type === 'footnote_open') { bodies.set(t, []); stack.push(t); }
      else if (t.type === 'footnote_close') stack.pop();
      else (stack.length ? bodies.get(stack[stack.length - 1]) : rest).push(t);
    });
    var order = state.env.footnoteOrder || [];
    var make = function (type, nesting, number) {
      var t = new state.Token(type, '', nesting);
      t.meta = { number: number };
      return t;
    };
    if (order.length) {
      rest.push(make('footnotes_open', 1));
      order.forEach(function (note) {
        var body = bodies.get(note.open), back = make('footnote_back', 0, note.number), last = body[body.length - 1];
        rest.push(make('footnote_open', 1, note.number));
        if (last && last.type === 'paragraph_close') body[body.length - 2].children.push(back);
        else body.push(back);
        body.forEach(function (t) { rest.push(t); });
        rest.push(make('footnote_close', -1));
      });
      rest.push(make('footnotes_close', -1));
    }
    state.tokens = rest;
  }

  function singleTilde(state, silent) {
    var src = state.src, start = state.pos;
    if (silent || src.charAt(start) !== '~' || src.charAt(start + 1) === '~' || src.charAt(start - 1) === '~') return false;
    if (!state.scanDelims(start, true).can_open) return false;
    for (var end = src.indexOf('~', start + 1); end !== -1 && end < state.posMax; end = src.indexOf('~', end + 1)) {
      var run = state.scanDelims(end, true);
      if (run.length > 1) { end += run.length - 1; continue; }
      if (!run.can_close) continue;
      var max = state.posMax;
      state.push('s_open', 's', 1).markup = '~';
      state.pos = start + 1;
      state.posMax = end;
      state.md.inline.tokenize(state);
      state.push('s_close', 's', -1).markup = '~';
      state.pos = end + 1;
      state.posMax = max;
      return true;
    }
    return false;
  }

  function taskLists(state) {
    var tokens = state.tokens;
    for (var i = 2; i < tokens.length; i++) {
      var t = tokens[i], first = t.type === 'inline' && t.children[0];
      if (!first || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
      var m = first.type === 'text' && /^\[([ xX])\]\s/.exec(first.content);
      if (!m) continue;
      first.content = first.content.slice(m[0].length);
      var box = new state.Token('html_inline', '', 0);
      box.content = '<input type="checkbox" disabled' + (m[1] === ' ' ? '' : ' checked') + '> ';
      t.children.unshift(box);
      tokens[i - 2].attrJoin('class', 'task');
    }
  }

  function alerts(state) {
    var tokens = state.tokens;
    for (var i = 0; i + 2 < tokens.length; i++) {
      if (tokens[i].type !== 'blockquote_open' || tokens[i].level !== 0 || tokens[i + 2].type !== 'inline') continue;
      var text = tokens[i + 2], m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i.exec(text.content);
      if (!m) continue;
      var kind = m[1].toLowerCase(), end = i + 1;
      while (tokens[end].type !== 'blockquote_close' || tokens[end].level !== 0) end++;
      tokens[i].tag = tokens[end].tag = 'div';
      tokens[i].attrJoin('class', 'alert ' + kind);
      var title = new state.Token('html_block', '', 0);
      title.content = '<p class="alert-title">' + m[1].charAt(0).toUpperCase() + kind.slice(1) + '</p>\n';
      var br = text.children.findIndex(function (t) { return t.type === 'softbreak' || t.type === 'hardbreak'; });
      text.children = br === -1 ? [] : text.children.slice(br + 1);
      if (br === -1) tokens.splice(i + 1, 3, title); // the paragraph has nothing else
      else tokens.splice(i + 1, 0, title);
    }
  }

  // Names as on GitHub, for links like #some-heading
  function headingIds(state) {
    var used = Object.create(null);
    state.tokens.forEach(function (t, i) {
      if (t.type !== 'heading_open') return;
      var name = state.tokens[i + 1].children.map(function (c) {
        return c.type === 'text' || c.type === 'code_inline' ? c.content : '';
      }).join('').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
      var id = name;
      for (var n = 1; used[id]; n++) id = name + '-' + n;
      used[id] = true;
      t.attrSet('id', id);
    });
  }

  /* ================= HTML ================= */

  // Every start tag gets the number of its line.
  function markLines(html) {
    var start = /<!--|<([a-z][^\s\/>]*)/gi, part = /["'>]/g, m, out = '', done = 0, line = 0, counted = 0, broken = 0;

    // Where the tag ends that has its name before `pos`, or -1
    function tagEnd(pos) {
      part.lastIndex = pos;
      for (var p = part.exec(html); p; p = part.exec(html)) {
        if (p[0] === '>') return part.lastIndex;
        var quote = html.indexOf(p[0], part.lastIndex);
        if (quote === -1) return -1;
        part.lastIndex = quote + 1;
      }
      return -1;
    }

    while ((m = start.exec(html))) {
      if (!m[1]) {
        var close = html.indexOf('-->', m.index + 4);
        if (close === -1) break;
        start.lastIndex = close + 3;
        continue;
      }
      var named = start.lastIndex, end = tagEnd(named);
      if (end === -1) { // each such tag has been read to the end of the text
        if (++broken > 50) break;
        continue;
      }
      for (var n = html.indexOf('\n', counted); n !== -1 && n < m.index; n = html.indexOf('\n', n + 1)) { line++; counted = n + 1; }
      out += html.slice(done, named) + ' ' + LINE + '="' + line + '"';
      done = named;
      start.lastIndex = end;
      if (/^(?:script|style|textarea|title|xmp)$/i.test(m[1])) { // no tags in these
        var last = new RegExp('</' + m[1] + '[\\s/>]', 'gi');
        last.lastIndex = end;
        var found = last.exec(html);
        if (!found) break;
        start.lastIndex = found.index;
      }
    }
    return out + html.slice(done);
  }

  /* ================= files next to the text ================= */

  var KINDS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
                avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', css: 'text/css',
                woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' };

  // A path without a root (the browser version has such) stands below this.
  var NO_ROOT = 'file:///:sked:/';

  function encodePath(p) {
    return p.split('/').map(function (s) { return encodeURIComponent(s).replace(/^([A-Za-z])%3A$/, '$1:'); }).join('/');
  }

  function fileUrl(path) {
    if (/^[A-Za-z]:[\\\/]/.test(path)) return 'file:///' + encodePath(path.replace(/\\/g, '/'));
    if (/^\\\\/.test(path)) return 'file:' + encodePath(path.replace(/\\/g, '/'));
    return path.charAt(0) === '/' ? 'file://' + encodePath(path) : NO_ROOT + encodePath(path);
  }

  // What an address in the text means: { remote: url }, { path: a file of a
  // kind a page can show, type } or null for anything else, such as data:.
  function resolve(address, base) {
    address = address.trim();
    var url;
    try { url = new URL(/^\/\//.test(address) ? 'https:' + address : address, base || undefined); } catch (e) { return null; }
    if (/^https?:$/.test(url.protocol)) return { remote: url.href };
    if (url.protocol !== 'file:' || !/^file:/.test(base || '')) return null;
    // another computer would be told who the user is
    if (url.host !== new URL(base).host) return null;
    var windows = url.host || /^file:\/\/\/[A-Za-z]:/.test(base), name = url.pathname;
    if (/%00/.test(name) || windows && /%(?:5c|2f)/i.test(name)) return null;
    try { name = decodeURIComponent(name); } catch (e) { return null; }
    var type = KINDS[(/\.(\w+)$/.exec(name) || ['', ''])[1].toLowerCase()];
    if (!type || windows && /\/(?:con|prn|aux|nul|com\d|lpt\d)[^\/]*$/i.test(name)) return null;
    if (url.host) name = '//' + url.host + name;
    else if (windows) {
      if (!/^\/[A-Za-z]:\//.test(name)) return null;
      name = name.slice(1);
    } else if (url.href.indexOf(NO_ROOT) === 0) name = name.slice(NO_ROOT.length - 7);
    return { path: windows ? name.replace(/\//g, '\\') : name, type: type };
  }

  // The addresses in a style sheet, each replaced by what the function returns.
  var CSS_URL = /(@import\s+)?url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|(@import\s+)(?:"([^"]*)"|'([^']*)')/gi;

  async function mapCss(css, change) {
    var found = [], out = '', done = 0, m;
    CSS_URL.lastIndex = 0;
    while ((m = CSS_URL.exec(css))) {
      found.push({ at: m.index, end: CSS_URL.lastIndex, imports: m[1] || m[5] || '',
                   url: [m[2], m[3], m[4], m[6], m[7]].find(function (s) { return s !== undefined; }) || '' });
    }
    var urls = await Promise.all(found.map(function (f) { return f.url && f.url.charAt(0) !== '#' ? change(f.url) : null; }));
    found.forEach(function (f, i) {
      if (urls[i] === null) return;
      out += css.slice(done, f.at) + f.imports + 'url("' + urls[i].replace(/["\\\n]/g, encodeURIComponent) + '")';
      done = f.end;
    });
    return out + css.slice(done);
  }

  /* ================= scrolling with the text ================= */

  // The longest part of these [line, y] in which both grow.
  function rising(points) {
    points = points.slice().sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
    var ends = [], before = []; // ends[k]: the lowest end of a series of k + 1
    points.forEach(function (p, i) {
      var lo = 0, hi = ends.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (points[ends[mid]][1] < p[1]) lo = mid + 1; else hi = mid; }
      before[i] = lo ? ends[lo - 1] : -1;
      ends[lo] = i;
    });
    var out = [];
    for (var i = ends.length ? ends[ends.length - 1] : -1; i !== -1; i = before[i]) out.push(points[i]);
    return out.reverse();
  }

  // Points sorted by both: the other coordinate where coordinate k is x
  function between(points, x, k) {
    var lo = 0, hi = points.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (points[mid][k] <= x) lo = mid; else hi = mid; }
    var a = points[lo], b = points[hi], part = b[k] > a[k] ? Math.max(0, Math.min(1, (x - a[k]) / (b[k] - a[k]))) : 0;
    return a[1 - k] + part * (b[1 - k] - a[1 - k]);
  }

  /* ================= the frame ================= */

  var MARKDOWN_CSS =
    'html{background:#fff;color:#1f2328;color-scheme:light}' +
    'html.dark{background:#1e1e1e;color:#d4d4d4;color-scheme:dark}' +
    'body{font:16px/1.5 system-ui,"Segoe UI",sans-serif;max-width:900px;margin:0 auto;padding:24px 40px 60px;overflow-wrap:break-word}' +
    'body>:first-child{margin-top:0}' +
    'h1,h2,h3,h4,h5,h6{line-height:1.25;margin:24px 0 16px}h1{font-size:2em}h2{font-size:1.5em}h3{font-size:1.25em}' +
    'h4{font-size:1em}h5{font-size:.875em}h6{font-size:.85em;opacity:.7}' +
    'h1,h2{padding-bottom:.3em;border-bottom:1px solid var(--line)}' +
    'html{--line:#d1d9e0;--soft:#f3f5f7;--link:#0969da}html.dark{--line:#3d444d;--soft:#2a2d31;--link:#6cb0ff}' +
    'a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}' +
    'p,ul,ol,dl,table,pre,blockquote,.alert,details{margin:0 0 16px}ul,ol{padding-left:2em}li ul,li ol{margin-bottom:0}li+li{margin-top:.25em}li>p{margin-top:16px}' +
    'code,kbd,samp,pre{font-family:Consolas,"DejaVu Sans Mono",Menlo,monospace;font-size:.875em}' +
    'code,kbd{background:var(--soft);border-radius:5px;padding:.2em .4em}kbd{border:1px solid var(--line)}' +
    'pre{background:var(--soft);border-radius:6px;padding:14px 16px;overflow:auto;line-height:1.45;tab-size:8}pre code{background:none;padding:0;font-size:1em}' +
    'pre.front{opacity:.7}' +
    'blockquote{padding:0 1em;border-left:4px solid var(--line);opacity:.8}blockquote>:last-child,.alert>:last-child{margin-bottom:0}' +
    'table{border-collapse:collapse;display:block;width:max-content;max-width:100%;overflow:auto}th,td{border:1px solid var(--line);padding:6px 13px}' +
    'tbody tr:nth-child(2n){background:var(--soft)}' +
    'hr{height:3px;border:0;background:var(--line);margin:24px 0}img{max-width:100%}' +
    'li.task{list-style:none}li.task input{margin:0 .3em .2em -1.5em;vertical-align:middle}' +
    '.alert{--c:#0969da;padding:8px 16px;border-left:4px solid var(--c)}.alert-title{color:var(--c);font-weight:600;margin:0 0 8px}' +
    '.alert.tip{--c:#1a7f37}.alert.important{--c:#8250df}.alert.warning{--c:#9a6700}.alert.caution{--c:#cf222e}' +
    'html.dark .alert{--c:#4493f8}html.dark .alert.tip{--c:#3fb950}html.dark .alert.important{--c:#ab7df8}html.dark .alert.warning{--c:#d29922}html.dark .alert.caution{--c:#f85149}' +
    '.footnotes{border-top:1px solid var(--line);margin-top:32px;padding-top:16px;font-size:.875em}';

  /* box: the element the frame fills. host: what the page needs of the app:
       read(path) -> bytes or null, css() -> the colors of code,
       key(event), wheel(event), pressed(), clicked(): nothing is selected,
       scrolled(): by the user, menu(event), go(line), link(address),
       remote(found): whether something on the internet was left out */
  function Page(box, host) {
    this.box = box;
    this.host = host;
    this.frame = null;
    this.blobs = [];     // of the page in the frame
    this.files = {};     // path -> what has been read, until the next reload
    this.urls = {};      // path -> its blob
    this.cost = 0;       // time the last page took, without waiting for files, in ms
    this.own = 0;        // where Sked has scrolled the frame to
    this.at = { line: 0, y: 0 }; // this line of the text stands y pixels below the top
    this.shown = 0;
  }

  // html: with line numbers. options: { markdown, dark, zoom, base: address of
  // the file or '', remote: also what is on the internet, reload: read all
  // files again, reveal: a line that has to be in view }
  Page.prototype.show = async function (html, options) {
    var page = this, turn = ++this.shown, host = this.host, blobs = [], left = false, start = performance.now();
    if (options.reload) this.forget();
    var files = this.files, urls = this.urls;
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var base = options.base, own = doc.querySelector('base[href]');
    if (own) try { base = new URL(own.getAttribute('href'), base || undefined).href; } catch (e) {}
    doc.querySelectorAll('base, meta[http-equiv], script, link[rel~=preload], link[rel~=prefetch]').forEach(function (el) { el.remove(); });

    function blob(data, type) { return URL.createObjectURL(new Blob([data], { type: type })); }
    // What the frame can load instead of this address: null if it stays as it
    // is, '' if there is no such file.
    function load(address, from, chain) {
      var what = resolve(address, from);
      if (!what) return Promise.resolve(null);
      if (what.remote) {
        if (!options.remote) left = true;
        return Promise.resolve(what.remote);
      }
      if (!files[what.path]) {
        files[what.path] = Promise.resolve(host.read(what.path)).then(function (bytes) {
          if (!bytes) delete files[what.path]; // it may be there next time
          return bytes;
        });
      }
      return files[what.path].then(async function (bytes) {
        if (!bytes || files !== page.files) return '';
        if (what.type !== 'text/css') return urls[what.path] || (urls[what.path] = blob(bytes, what.type));
        // style sheets can import each other
        if (chain.length > 5 || chain.indexOf(what.path) !== -1) return '';
        var url = blob(await style(new TextDecoder().decode(bytes), fileUrl(what.path), chain.concat(what.path)), what.type);
        blobs.push(url);
        return url;
      });
    }
    function style(css, from, chain) {
      return mapCss(css, function (address) { return load(address, from, chain); });
    }

    // the same for a picture that has been read already, else null
    function known(address) {
      var what = resolve(address, base);
      return what && what.path && urls[what.path] || null;
    }

    // styles first: without them the page would jump about
    var parsed = performance.now() - start;
    await Promise.all([].concat(
      Array.from(doc.querySelectorAll('link[rel~=stylesheet][href]')).map(async function (el) {
        var url = await load(el.getAttribute('href'), base, []);
        if (url !== null) el.setAttribute('href', url);
      }),
      Array.from(doc.querySelectorAll('style')).map(async function (el) { el.textContent = await style(el.textContent, base, []); }),
      Array.from(doc.querySelectorAll('[style]')).map(async function (el) {
        var css = el.getAttribute('style');
        if (/url\(/i.test(css)) el.setAttribute('style', await style(css, base, []));
      })
    ));
    if (turn !== this.shown) { blobs.forEach(URL.revokeObjectURL); return; }
    start = performance.now();

    // images when the page is there already
    var images = [];
    doc.querySelectorAll('img[src], input[type=image][src], video[poster], image, feImage').forEach(function (el) {
      ['src', 'poster', 'href', 'xlink:href'].forEach(function (name) {
        var address = el.getAttribute(name), what = address && resolve(address, base);
        if (!what || el.localName === 'video' && name === 'src') return;
        if (what.remote) { el.setAttribute(name, what.remote); if (!options.remote) left = true; }
        else if (known(address)) el.setAttribute(name, known(address));
        else images.push({ name: name, address: address, mark: images.length, el: el });
      });
    });
    doc.querySelectorAll('img[srcset], source[srcset]').forEach(function (el) {
      var set = el.getAttribute('srcset').split(/,\s+/).map(function (s) { return s.trim().split(/\s+/); });
      if (set.some(function (s) { var what = resolve(s[0], base); return what && what.remote; })) {
        if (!options.remote) left = true;
      } else if (set.every(function (s) { return known(s[0]); })) {
        el.setAttribute('srcset', set.map(function (s) { return [known(s[0])].concat(s.slice(1)).join(' '); }).join(', '));
      } else images.push({ name: 'srcset', set: set, mark: images.length, el: el });
    });
    images.forEach(function (image) {
      image.el.setAttribute('data-sked-image', ((image.el.getAttribute('data-sked-image') || '') + ' ' + image.mark).trim());
      image.el.removeAttribute(image.name);
    });

    var head = doc.head, first = head.firstChild;
    var add = function (name, attributes, text) {
      var el = doc.createElement(name);
      for (var a in attributes) el.setAttribute(a, attributes[a]);
      if (text) el.textContent = text;
      head.insertBefore(el, first);
    };
    var net = options.remote ? ' https: http:' : '';
    add('meta', { 'http-equiv': 'Content-Security-Policy', content:
      "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:" + net +
      "; style-src 'unsafe-inline' data: blob:" + net + '; font-src data: blob:' + net });
    add('meta', { name: 'referrer', content: 'no-referrer' });
    if (options.markdown) {
      add('style', {}, MARKDOWN_CSS + '\n' + (host.css() || ''));
      doc.documentElement.classList.toggle('dark', !!options.dark);
    }

    var old = this.frame, frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin'); // no scripts, forms, windows, navigation of the app
    frame.title = 'Preview';
    if (old) frame.style.visibility = 'hidden';
    this.box.appendChild(frame);
    this.frame = frame;
    var live = frame.contentDocument;
    live.open();
    live.write((doc.doctype ? '<!DOCTYPE html>' : '') + doc.documentElement.outerHTML);
    live.close();
    this.zoom(options.zoom);
    this.listen();
    this.settled = false;
    this.scrolled = null;
    this.place();
    if (options.reveal != null) this.reveal(options.reveal);
    this.cost = parsed + performance.now() - start;
    var before = this.blobs;
    this.blobs = blobs;
    host.remote(left);

    images.forEach(async function (image) {
      var el = live.querySelector('[data-sked-image~="' + image.mark + '"]'), value;
      if (!el) return;
      if (image.set) {
        value = (await Promise.all(image.set.map(async function (s) {
          var url = await load(s[0], base, []);
          return url === null ? s.join(' ') : url && [url].concat(s.slice(1)).join(' ');
        }))).filter(Boolean).join(', ');
      } else value = await load(image.address, base, []);
      if (turn === page.shown) el.setAttribute(image.name, value || 'about:blank');
    });

    // The new page takes the place of the old one when its images are there,
    // so that nothing flickers, but does not wait long for them.
    if (old) {
      var pending = Array.from(live.images).filter(function (i) { return !i.complete && i.loading !== 'lazy'; });
      await Promise.race([
        Promise.all(pending.map(function (i) { return new Promise(function (done) { i.onload = i.onerror = done; }); })),
        new Promise(function (done) { setTimeout(done, 300); })
      ]);
      if (turn === this.shown) {
        var focused = this.box.contains(document.activeElement) && document.activeElement.localName === 'iframe';
        frame.style.visibility = '';
        if (focused) this.focus();
        this.box.querySelectorAll('iframe').forEach(function (f) { if (f !== frame) f.remove(); });
      }
    }
    before.forEach(URL.revokeObjectURL);
  };

  Page.prototype.forget = function () {
    Object.values(this.urls).forEach(URL.revokeObjectURL);
    this.files = {};
    this.urls = {};
  };

  // Is text selected in it?
  Page.prototype.selected = function () { return !!this.frame && !!String(this.frame.contentDocument.getSelection()); };

  Page.prototype.listen = function () {
    var page = this, host = this.host, frame = this.frame, doc = frame.contentDocument;
    var on = function (name, fn, options) { doc.addEventListener(name, fn, options); };
    on('click', function (e) {
      if (!String(doc.getSelection())) host.clicked();
      var a = e.target.closest && e.target.closest('a, area');
      var address = a && (a.getAttribute('href') || a.getAttribute('xlink:href'));
      if (a) e.preventDefault();
      if (!address) return;
      if (address.charAt(0) !== '#') { host.link(address); return; }
      var name = address.slice(1), to = null;
      try { name = decodeURIComponent(name); } catch (err) {}
      to = doc.getElementById(name) || doc.getElementsByName(name)[0] || doc.getElementById(name.toLowerCase());
      page.settled = true;
      if (to) page.scrollTo(to, 0);
      else if (!name || name === 'top') frame.contentWindow.scrollTo(0, 0);
    });
    on('auxclick', function (e) { if (e.target.closest && e.target.closest('a, area')) e.preventDefault(); });
    on('submit', function (e) { e.preventDefault(); });
    on('dblclick', function (e) {
      var line = page.lineOf(e.target);
      if (line === null || e.target.closest('a, input, button, select, textarea, summary')) return;
      var el = e.target.closest('[' + LINE + ']');
      if (el.localName === 'pre') { // which line of the code?
        var selected = doc.getSelection(), code = el.querySelector('code');
        if (code && selected.rangeCount && code.contains(selected.getRangeAt(0).startContainer)) {
          var range = doc.createRange();
          range.setStart(code, 0);
          range.setEnd(selected.getRangeAt(0).startContainer, selected.getRangeAt(0).startOffset);
          line += range.toString().split('\n').length - 1 + (el.classList.contains('fenced') || el.classList.contains('front') ? 1 : 0);
        }
      }
      host.go(line);
    });
    on('keydown', host.key);
    on('wheel', function (e) { page.settled = true; host.wheel(e); }, { passive: false });
    on('pointerdown', function () { page.settled = true; host.pressed(); });
    on('keydown', function (e) { if (!/^(Control|Shift|Alt|Meta)$/.test(e.key)) page.settled = true; });
    on('contextmenu', host.menu);
    on('dragover', function (e) { e.preventDefault(); });
    on('dragenter', host.dragenter);
    on('drop', host.drop);
    on('scroll', function () {
      var win = frame.contentWindow;
      if (!frame.offsetParent) return;
      page.scrolled = [win.scrollX, win.scrollY];
      if (page.frame !== frame || Math.abs(win.scrollY - page.own) < 1.5) return; // not by the user
      page.own = NaN; // null would count as 0
      page.settled = true;
      host.scrolled();
    });
    // images take their place later; the text stays where it was
    on('load', function () { page.place(); }, true);
  };

  Page.prototype.marked = function () {
    return Array.from(this.frame.contentDocument.querySelectorAll('body [' + LINE + ']')).filter(function (el) {
      return el.getClientRects().length > 0;
    });
  };

  // The line of the text an element comes from, or null
  Page.prototype.lineOf = function (target) {
    var el = target.closest && target.closest('[' + LINE + ']');
    return el ? Number(el.getAttribute(LINE)) : null;
  };

  // What shows this line of the text, or null
  Page.prototype.elementAt = function (at) {
    var best = null, line = -1;
    this.marked().forEach(function (el) {
      var n = Number(el.getAttribute(LINE));
      if (n <= at && n > line) { best = el; line = n; }
    });
    return best;
  };

  // Bring this line into view if it is not there.
  Page.prototype.reveal = function (line) {
    var el = this.elementAt(line), height = this.frame.clientHeight;
    if (!el) return;
    var box = el.getBoundingClientRect();
    if (box.bottom > 0 && box.top < height - 20) return;
    this.at = { line: line, y: Math.round(height / 4) };
    this.place();
  };

  // Scroll so that this.at holds, unless the user has scrolled.
  Page.prototype.place = function () {
    if (this.settled || !this.frame) return;
    var at = this.at, best = this.elementAt(at.line);
    if (at.line === 0) this.frame.contentWindow.scrollTo({ top: at.scroll || 0, behavior: 'instant' });
    else if (best) this.scrollTo(best, at.y);
    this.own = this.frame.contentWindow.scrollY;
  };

  // Bring an element to this height. (scrollIntoView() would scroll the app
  // around the frame, too.) Browsers do not agree on what a zoomed page
  // measures, hence the repetition.
  Page.prototype.scrollTo = function (el, y) {
    for (var i = 0; i < 6; i++) {
      var off = el.getBoundingClientRect().top - y;
      if (Math.abs(off) < 1) return;
      this.frame.contentWindow.scrollBy({ top: off, behavior: 'instant' });
    }
  };

  // Lines of the text and how far down the page they are, from [0, 0] to
  // [lines, 1]. Elements can be anywhere on a page, beside each other or
  // out of order: the longest series that goes down in both is taken.
  Page.prototype.course = function (lines) {
    var root = this.frame.contentDocument.documentElement, box = root.getBoundingClientRect();
    var key = [lines, box.width, box.height].join(), c = this.courseKnown;
    if (c && c.frame === this.frame && c.key === key) return c.points;
    var points = [], height = box.height, seen = -1;
    this.marked().forEach(function (el) {
      var line = Number(el.getAttribute(LINE)), r = el.getBoundingClientRect();
      height = Math.max(height, r.bottom - box.top);
      if (line !== seen && line > 0 && line < lines) points.push([line, r.top - box.top]);
      seen = line;
    });
    points = rising(points).map(function (p) { return [p[0], Math.min(1, p[1] / height)]; });
    points.unshift([0, 0]);
    points.push([lines, 1]);
    this.courseKnown = { frame: this.frame, key: key, points: points };
    return points;
  };

  function room(frame) {
    var doc = frame.contentDocument.scrollingElement || frame.contentDocument.documentElement;
    return doc.scrollHeight - doc.clientHeight;
  }

  // The view and the page are compared by parts: see textPosition() in app.js.
  Page.prototype.showLine = function (line, lines) {
    if (!this.frame || room(this.frame) <= 0) return;
    this.frame.contentWindow.scrollTo({ top: between(this.course(lines), line, 0) * room(this.frame), behavior: 'instant' });
    this.own = this.frame.contentWindow.scrollY;
    this.settled = true;
  };

  Page.prototype.lineShown = function (lines) {
    if (!this.frame || room(this.frame) <= 0) return null;
    return between(this.course(lines), this.frame.contentWindow.scrollY / room(this.frame), 1);
  };

  // Note what is in view, for a new version of the page.
  Page.prototype.remember = function () {
    if (!this.settled || !this.frame) return; // this.at still holds
    var el = this.marked().find(function (e) { return e.getBoundingClientRect().top >= 0; });
    if (el) this.at = { line: Number(el.getAttribute(LINE)), y: el.getBoundingClientRect().top,
                         scroll: this.frame.contentWindow.scrollY };
  };

  Page.prototype.zoom = function (factor) {
    if (this.frame) this.frame.contentDocument.documentElement.style.zoom = factor === 1 ? '' : factor;
    if (this.frame) this.own = this.frame.contentWindow.scrollY;
  };

  // The tab is in front again: the frame forgets its position while it is hidden.
  Page.prototype.back = function () {
    if (this.frame && this.scrolled) this.frame.contentWindow.scrollTo({ left: this.scrolled[0], top: this.scrolled[1], behavior: 'instant' });
    if (this.frame) this.own = this.frame.contentWindow.scrollY;
  };

  Page.prototype.focus = function () { if (this.frame) this.frame.contentWindow.focus(); };

  Page.prototype.close = function () {
    this.shown++;
    this.blobs.forEach(URL.revokeObjectURL);
    this.forget();
    if (this.frame) this.frame.remove();
    this.frame = null;
  };

  var api = { createRenderer: createRenderer, markLines: markLines, resolve: resolve, fileUrl: fileUrl, mapCss: mapCss, rising: rising, between: between, Page: Page };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Preview = api;
})(typeof window !== 'undefined' ? window : this);
