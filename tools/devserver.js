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
let recovery = null; // unsaved-buffer recovery data (mirrors ~/.sked-recovery-<pid>.json)
// [selection] lines: like the native app, the defaults exist only in the
// freshly generated config, so a brand-new dev state starts with them.
let selection = ['0: Convert to lowercase = lowercase', '1: Convert to UPPERCASE = uppercase'];
try {
  const v = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (Array.isArray(v.recent)) recent = v.recent.filter(x => typeof x === 'string').slice(0, 10);
  if (v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings)) settings = v.settings;
  if (Array.isArray(v.recovery)) recovery = v.recovery;
  if (Array.isArray(v.selection)) selection = v.selection.filter(x => typeof x === 'string');
} catch (e) { /* first run or unreadable: start with the selection defaults */ }
function stateSave() {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify({ settings: settings, recent: recent, recovery: recovery, selection: selection })); } catch (e) {}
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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // /api/config -> {"ok":true,"path":...,"settings":{...},"recent":[...]}
  if (url.pathname === '/api/config') {
    sendJson(res, { ok: true, path: '.sked-state.json (dev server)', settings: settings, recent: recent, selection: selection });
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
    selection = ['0: Convert to lowercase = lowercase', '1: Convert to UPPERCASE = uppercase']; // mirrors a fresh native ~/.skedrc
    stateSave();
    sendJson(res, { ok: true, settings: settings, recent: recent });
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

  // /api/read?path=... -> {"ok":true,"data":"<base64>"} (same shape as the
  // native read_file binding). Paths are confined to the repository root.
  if (url.pathname === '/api/read') {
    const p = url.searchParams.get('path') || '';
    if (p) {
      const abs = path.isAbsolute(p) ? path.normalize(p) : path.normalize(path.join(ROOT, p));
      if (abs === ROOT || abs.startsWith(ROOT + path.sep)) {
        try {
          const data = fs.readFileSync(abs);
          sendJson(res, { ok: true, data: data.toString('base64') });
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
  if (!file.startsWith(ROOT)) {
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

server.listen(PORT, '0.0.0.0', () => {
  console.log('Sked dev server: http://localhost:' + PORT + '/');
});
