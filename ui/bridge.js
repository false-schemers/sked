/*
 * bridge.js — environment abstraction for file I/O and extension discovery.
 *
 * Three run modes, tried in order:
 *  1. WebUI  (window.webui present): native C bindings in main.c
 *       read_file / write_file / list_dir / open_dialog / save_dialog / startup_files
 *  2. Dev server (/api/list responds): server.js, a dependency-free Node
 *     static server that mimics the bridge for browser development.
 *  3. Plain static hosting: grammars/index.json + themes/index.json
 *     manifests, and browser file picker / download for open & save.
 *
 * The editor core never needs to know which mode it runs in.
 */
(function (global) {
  'use strict';

  var mode = 'unknown';

  // The UI page lives in ui/, but grammars/, themes/ and the dev-server API
  // live at the repository root (window.SKED_ROOT, set in index.html).
  function rootUrl(p) { return (window.SKED_ROOT || '') + p; }
  global.rootUrl = rootUrl;

  function detect() {
    // WebUI injects webui.js when the page is shown from main.c.
    if (typeof window.webui !== 'undefined') return 'webui';
    return 'unknown';
  }

  // Call a C function bound with webui_bind(). Depending on the WebUI
  // version, bound functions are exposed either as globals (v2.x/v3
  // examples: my_function(args).then(...)) or via webui.call(name, ...).
  // Support both.
  function callNative(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (window.webui && typeof window.webui.call === 'function') {
      return window.webui.call.apply(window.webui, [name].concat(args));
    }
    if (typeof window[name] === 'function') {
      return window[name].apply(window, args);
    }
    return Promise.reject('webui function not available: ' + name);
  }

  async function init() {
    mode = detect();
    if (mode === 'unknown') {
      try {
        var r = await fetch(rootUrl('api/list?dir=grammars'), { method: 'GET' });
        if (r.ok) { await r.json(); mode = 'devserver'; }
        else mode = 'static';
      } catch (e) { mode = 'static'; }
    }
    return mode;
  }

  function isNative() { return mode === 'webui'; }

  /* ---------- listing extensions (grammars/ and themes/ folders) ---------- */

  async function listDir(dir) {
    if (mode === 'webui') {
      var res = await callNative('list_dir', dir);
      try { return JSON.parse(res); } catch (e) { return []; }
    }
    if (mode === 'devserver') {
      var r = await fetch(rootUrl('api/list?dir=' + encodeURIComponent(dir)));
      if (!r.ok) return [];
      return await r.json();
    }
    // static: read the manifest file dir/index.json
    try {
      var mr = await fetch(rootUrl(dir + '/index.json'));
      if (!mr.ok) return [];
      return await mr.json();
    } catch (e) { return []; }
  }

  /* ---------- open ---------- */

  // Returns { name, path (nullable), bytes: Uint8Array } or null if cancelled.
  async function openFile() {
    if (mode === 'webui') {
      var path = await callNative('open_dialog');
      if (!path) return null;
      var data = await callNative('read_file', path);
      var obj = null;
      try { obj = JSON.parse(data); } catch (e) {}
      if (!obj || !obj.ok) { alert('Could not read file:\n' + path); return null; }
      return { name: baseName(path), path: path, bytes: b64ToBytes(obj.data) };
    }
    // Browser: File System Access API when available, else <input type=file>.
    if (window.showOpenFilePicker) {
      try {
        var handles = await window.showOpenFilePicker({ multiple: false });
        var handle = handles[0];
        var file = await handle.getFile();
        var buf = await file.arrayBuffer();
        return { name: file.name, path: null, bytes: new Uint8Array(buf), handle: handle };
      } catch (e) { return null; } // user cancelled
    }
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.onchange = async function () {
        var file = input.files[0];
        if (!file) return resolve(null);
        var buf = await file.arrayBuffer();
        resolve({ name: file.name, path: null, bytes: new Uint8Array(buf), handle: null });
      };
      input.oncancel = function () { resolve(null); };
      input.click();
    });
  }

  /* ---------- save ---------- */

  // Returns { path (nullable), name } or null if cancelled.
  async function saveFile(suggestedName, bytes, existingPath, existingHandle) {
    if (mode === 'webui') {
      var path = existingPath;
      if (!path) {
        path = await callNative('save_dialog', suggestedName || 'untitled.txt');
        if (!path) return null;
      }
      var res = await callNative('write_file', path, bytesToB64(bytes));
      var obj = null;
      try { obj = JSON.parse(res); } catch (e) {}
      if (!obj || !obj.ok) { alert('Could not save file:\n' + path); return null; }
      return { path: path, name: baseName(path) };
    }
    // Browser: File System Access API when available (real "Save"),
    // else fall back to a download (Notepad-style "Save As" always downloads).
    if (existingHandle) {
      try {
        var w = await existingHandle.createWritable();
        await w.write(bytes);
        await w.close();
        return { path: null, name: existingHandle.name, handle: existingHandle };
      } catch (e) { /* fall through to save-as */ }
    }
    if (window.showSaveFilePicker) {
      try {
        var handle = await window.showSaveFilePicker({ suggestedName: suggestedName || 'untitled.txt' });
        var w2 = await handle.createWritable();
        await w2.write(bytes);
        await w2.close();
        return { path: null, name: handle.name, handle: handle };
      } catch (e) { return null; }
    }
    // Download fallback
    var blob = new Blob([bytes], { type: 'application/octet-stream' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = suggestedName || 'untitled.txt';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    return { path: null, name: suggestedName || 'untitled.txt', handle: null };
  }

  /* ---------- startup files (argv passed through main.c) ---------- */

  async function startupFiles() {
    if (mode !== 'webui') return [];
    try {
      var res = await callNative('startup_files');
      var paths = JSON.parse(res);
      var out = [];
      for (var i = 0; i < paths.length; i++) {
        var data = await callNative('read_file', paths[i]);
        var obj = null;
        try { obj = JSON.parse(data); } catch (e) {}
        if (obj && obj.ok) out.push({ name: baseName(paths[i]), path: paths[i], bytes: b64ToBytes(obj.data) });
      }
      return out;
    } catch (e) { return []; }
  }

  /* ---------- helpers ---------- */

  function baseName(p) {
    var parts = String(p).split(/[\\\/]/);
    return parts[parts.length - 1] || p;
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToB64(bytes) {
    var bin = '';
    var CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  global.Bridge = {
    init: init,
    mode: function () { return mode; },
    isNative: isNative,
    listDir: listDir,
    openFile: openFile,
    saveFile: saveFile,
    startupFiles: startupFiles,
    baseName: baseName,
    b64ToBytes: b64ToBytes,
    bytesToB64: bytesToB64
  };
})(window);
