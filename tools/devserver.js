/*
 * server.js — dependency-free static server for browser-based development.
 *
 *   node tools/devserver.js [port]        (default 8080)
 *
 * Serves the editor (Sked) and implements the small API that bridge.js
 * expects (the same operations main.c provides natively under WebUI):
 *   /api/list?dir=...        -> file names, for grammar/theme discovery
 *   /api/recent[/touch|remove|clear]  -> the Open Recent MRU list, which the
 *                               server persists in .sked-recent.json (the
 *                               native app keeps sked-recent.txt instead)
 *   /api/read?path=...       -> file content by path (Open Recent clicks)
 *   /api/stamp?path=...      -> size and time of a file, "" if there is none
 * No npm packages required.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, "..");
const PORT = parseInt(process.argv[2] || '8080', 10);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.scm': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

// ---- config state: settings + Open Recent list, persisted across runs ----
// (the native app keeps both in ~/.skedrc; the dev server is not the
// native app, so it uses this small JSON file in the repository root)
const STATE_FILE = path.join(ROOT, '.sked-state.json');
let recent = [];
let settings = {};
let extensions = []; // [extensions] lines: none in a fresh ~/.skedrc
let recovery = null; // unsaved-buffer recovery data (mirrors ~/.sked-recovery-<pid>.json)
// [selection] lines: like the native app, the defaults exist only in the
// freshly generated config, so a brand-new dev state starts with them.
let characters = require('../ui/characters.js').DEFAULTS; // as in a fresh ~/.skedrc, too
let selection = ['0: Convert to lowercase = lowercase', '1: Convert to UPPERCASE = uppercase'];
try {
  const v = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (Array.isArray(v.recent)) recent = v.recent.filter(x => typeof x === 'string').slice(0, 10);
  if (v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings)) settings = v.settings;
  if (Array.isArray(v.recovery)) recovery = v.recovery;
  if (Array.isArray(v.extensions)) extensions = v.extensions.filter(x => typeof x === 'string');
  if (Array.isArray(v.characters)) characters = v.characters.filter(x => typeof x === 'string');
  if (Array.isArray(v.selection)) selection = v.selection.filter(x => typeof x === 'string');
} catch (e) { /* first run or unreadable: start with the selection defaults */ }
function stateSave() {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify({ settings: settings, recent: recent, recovery: recovery, extensions: extensions, selection: selection, characters: characters })); } catch (e) {}
}
function readBody(req, cb) {
  let body = '';
  req.on('data', d => { body += d; if (body.length > 32 * 1024 * 1024) req.destroy(); });
  req.on('end', () => cb(body));
}
function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function recentTouch(p) {
  recent = recent.filter(x => !samePath(x, p));
  recent.unshift(p);
  recent = recent.slice(0, 10);
  stateSave();
}
function sendJson(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const os = require('os');
const child_process = require('child_process');

// The API can run commands and hands out unsaved text, so it answers only
// the editor's own page: the server listens on this machine only, and
// requests that another web site makes the browser send are refused (the
// Host check also stops DNS rebinding).
function isOwnRequest(req) {
  const host = String(req.headers.host || '');
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return false;
  const origin = req.headers.origin;
  if (origin && origin.toLowerCase() !== 'http://' + host.toLowerCase()) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

// ${IN}/${OUT} -> paths; one with a space is quoted unless the placeholder
// already stands inside quotes (as main.c does)
function substPaths(cmd, inP, outP) {
  let quote = '';
  return cmd.replace(/\$\{(IN|OUT)\}|\\.|["']/g, (m, name) => {
    if (name) {
      const p = name === 'IN' ? inP : outP;
      return !quote && /[^\w.\/\\:~+-]/.test(p) ? '"' + p + '"' : p;
    }
    const isQuote = m === '"' || (m === "'" && process.platform !== 'win32');
    if (process.platform === 'win32' && m.length === 2 && m[1] === '"') quote = quote ? '' : '"';
    if (isQuote && (!quote || quote === m)) quote = quote ? '' : m;
    return m;
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
    decodeURIComponent(url.pathname);
  } catch (e) { // malformed request: must not take the server down
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('bad request');
    return;
  }
  if (url.pathname.indexOf('/api/') === 0 && !isOwnRequest(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
    return;
  }

  // /api/config -> {"ok":true,"path":...,"settings":{...},"recent":[...]}
  if (url.pathname === '/api/config') {
    sendJson(res, { ok: true, path: '.sked-state.json (dev server)', settings: settings, recent: recent, extensions: extensions, selection: selection, characters: characters });
    return;
  }

  // /api/characters: the same as /api/selection for [characters]
  if (url.pathname === '/api/characters' && req.method === 'POST') {
    readBody(req, body => {
      try { characters = JSON.parse(body).filter(x => typeof x === 'string'); } catch (e) { characters = []; }
      stateSave();
      sendJson(res, { ok: true, characters: characters });
    });
    return;
  }

  // /api/extensions: the same for [extensions]
  if (url.pathname === '/api/extensions' && req.method === 'POST') {
    readBody(req, body => {
      try { extensions = JSON.parse(body).filter(x => typeof x === 'string'); } catch (e) { extensions = []; }
      stateSave();
      sendJson(res, { ok: true, extensions: extensions });
    });
    return;
  }

  // /api/selection: POST a JSON array of raw [selection] lines (replaces
  // the section; the dev-server equivalent of hand-editing ~/.skedrc).
  if (url.pathname === '/api/selection' && req.method === 'POST') {
    readBody(req, body => {
      try {
        const v = JSON.parse(body);
        selection = Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, 64) : [];
      } catch (e) { selection = []; }
      stateSave();
      sendJson(res, { ok: true, selection: selection });
    });
    return;
  }

  // /api/config/reset -> forget all settings and recent entries (tests)
  if (url.pathname === '/api/config/reset') {
    settings = {};
    recent = [];
    recovery = null;
    extensions = [];
    characters = require('../ui/characters.js').DEFAULTS;
    selection = ['0: Convert to lowercase = lowercase', '1: Convert to UPPERCASE = uppercase']; // mirrors a fresh native ~/.skedrc
    stateSave();
    sendJson(res, { ok: true, settings: settings, recent: recent });
    return;
  }

  // /api/run_filter: POST {cmd, input, limit, timeout} — the dev-server analog of
  // the native run_filter binding. ${IN}/${OUT} become temp-file paths, the
  // command runs through the shell with the repository root (sked's own
  // directory) as cwd; the output file comes back base64-encoded.
  if (url.pathname === '/api/run_filter' && req.method === 'POST') {
    readBody(req, body => {
      let cmd = '', input = '', limit = 0, timeout = 0;
      try { const v = JSON.parse(body); cmd = String(v.cmd || ''); input = String(v.input || ''); limit = Number(v.limit) || 0; timeout = Number(v.timeout) || 0; } catch (e) {}
      if (!cmd || cmd.indexOf('${IN}') === -1 || cmd.indexOf('${OUT}') === -1) {
        sendJson(res, { ok: false, error: 'the command must contain ${IN} and ${OUT}' });
        return;
      }
      const tag = process.pid + '-' + Math.random().toString(36).slice(2, 8);
      const inP = path.join(os.tmpdir(), 'sked-in-' + tag + '.txt');
      const outP = path.join(os.tmpdir(), 'sked-out-' + tag + '.txt');
      try { fs.writeFileSync(inP, input, 'utf8'); }
      catch (e) { sendJson(res, { ok: false, error: 'cannot create the temporary input file' }); return; }
      const final = substPaths(cmd, inP, outP);
      let timedOut = false, timer = null;
      const child = child_process.exec(final, { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 }, (err) => {
        clearTimeout(timer);
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        let result;
        try {
          if (timedOut) {
            result = { ok: false, error: 'stopped after ' + timeout + ' seconds (selectionTimeout)' };
          } else if (fs.existsSync(outP)) {
            const st = fs.statSync(outP);
            if (limit > 0 && st.size > limit) {
              result = { ok: false, error: 'output too large', size: st.size };
            } else {
              result = { ok: true, code: code, data: fs.readFileSync(outP).toString('base64') };
            }
          } else {
            result = { ok: true, code: code, data: null };
          }
        } catch (e) {
          result = { ok: false, error: String(e && e.message || e) };
        }
        try { fs.unlinkSync(inP); } catch (e) {}
        try { fs.unlinkSync(outP); } catch (e) {}
        sendJson(res, result);
      });
      child.stdin.end(); // nothing to wait for
      if (timeout > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          // on Windows killing the shell would leave its children running
          if (process.platform === 'win32') child_process.execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => {});
          else child.kill('SIGKILL');
        }, timeout * 1000);
      }
    });
    return;
  }

  // /api/recovery: GET claims -> {"ok":true,"data":[...]|null} and CLEARS
  // the store (ownership model: each page instance claims orphaned data at
  // startup); POST raw JSON body stores the unsaved buffers (empty body
  // clears it).
  if (url.pathname === '/api/recovery') {
    if (req.method === 'POST') {
      readBody(req, body => {
        body = body.trim();
        if (!body || body === 'null') { recovery = null; }
        else {
          try { const v = JSON.parse(body); recovery = Array.isArray(v) ? v : null; }
          catch (e) { recovery = null; }
        }
        stateSave();
        sendJson(res, { ok: true });
      });
    } else {
      const data = recovery;
      recovery = null; // claim: the requester owns the buffers now
      stateSave();
      sendJson(res, { ok: true, data: data });
    }
    return;
  }

  // /api/setting?key=...&value=... -> {"ok":true} (persists immediately)
  if (url.pathname === '/api/setting') {
    const key = url.searchParams.get('key') || '';
    const value = url.searchParams.get('value');
    if (key && key.length < 128 && value !== null && value.length < 4096) {
      settings[key] = value;
      stateSave();
      sendJson(res, { ok: true });
    } else {
      sendJson(res, { ok: false });
    }
    return;
  }

  // /api/recent -> ["path", ...] (most recent first, max 10)
  // /api/recent/touch?path=... | /api/recent/remove?path=... | /api/recent/clear
  if (url.pathname === '/api/recent' || url.pathname.indexOf('/api/recent/') === 0) {
    if (url.pathname === '/api/recent') { sendJson(res, recent); return; }
    const p = url.searchParams.get('path') || '';
    if (url.pathname === '/api/recent/touch' && p && p.length < 4096) { recentTouch(p); sendJson(res, recent); return; }
    if (url.pathname === '/api/recent/remove' && p) { recent = recent.filter(x => !samePath(x, p)); stateSave(); sendJson(res, recent); return; }
    if (url.pathname === '/api/recent/clear') { recent = []; stateSave(); sendJson(res, recent); return; }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end('[]');
    return;
  }

  // /api/read?path=...[&most=N] -> {"ok":true,"stamp":"...","size":N,
  // "data":"<base64>"} (same as the native read_file binding), /api/stamp?path=... ->
  // {"stamp":"..."}. Paths are confined to the repository root.
  if (url.pathname === '/api/read' || url.pathname === '/api/stamp') {
    const stampOf = p => { const st = fs.statSync(p); return st.size + '-' + st.mtimeMs; };
    const p = url.searchParams.get('path') || '';
    if (p) {
      const abs = path.isAbsolute(p) ? path.normalize(p) : path.normalize(path.join(ROOT, p));
      if (abs === ROOT || abs.startsWith(ROOT + path.sep)) {
        if (url.pathname === '/api/stamp') {
          let stamp = '?';
          try { stamp = stampOf(abs); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') stamp = ''; }
          sendJson(res, { stamp: stamp });
          return;
        }
        try {
          const stamp = stampOf(abs);
          const most = Number(url.searchParams.get('most')) || Infinity, size = fs.statSync(abs).size;
          let data;
          if (size > most) { // only the start of it
            data = Buffer.alloc(Math.min(size, 65536));
            const fd = fs.openSync(abs, 'r');
            try { data = data.subarray(0, fs.readSync(fd, data, 0, data.length, 0)); } finally { fs.closeSync(fd); }
          } else data = fs.readFileSync(abs);
          sendJson(res, { ok: true, stamp: stamp, size: size > most ? size : data.length, data: data.toString('base64') });
          return;
        } catch (e) { /* fall through to ok:false */ }
      }
    }
    sendJson(res, { ok: false });
    return;
  }

  // /api/list?dir=grammars  -> ["scheme.json", ...]
  if (url.pathname === '/api/list') {
    const dir = url.searchParams.get('dir') || '.';
    // only allow simple relative dir names (no traversal)
    if (!/^[\w.-]+$/.test(dir) || dir === '..') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('[]');
      return;
    }
    fs.readdir(path.join(ROOT, dir), (err, files) => {
      if (err) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('[]');
        return;
      }
      const out = files.filter(f => {
        try { return fs.statSync(path.join(ROOT, dir, f)).isFile(); }
        catch (e) { return false; }
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }

  // static files
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(ROOT, pathname));
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Sked dev server: http://localhost:' + PORT + '/');
});
