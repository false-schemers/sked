/*
 * server.js — dependency-free static server for browser-based development.
 *
 *   node tools/devserver.js [port]        (default 8080)
 *
 * Serves the editor (Sked) and implements the small /api/list endpoint that
 * bridge.js uses to discover grammars/ and themes/ (the same discovery
 * main.c does natively under WebUI). No npm packages required.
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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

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
