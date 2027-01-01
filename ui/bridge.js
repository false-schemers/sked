/*
 * bridge.js — environment abstraction for file I/O and extension discovery.
 *
 * Three run modes, tried in order:
 *  1. WebUI  (window.webui present): native C bindings in main.c
 *       read_file / write_file / list_dir / open_dialog / save_dialog / startup_files
 *       recent_files / recent_touch / recent_remove / recent_clear
 *       get_config / set_setting / ui_ready / drag_entered / read_clipboard
 *  2. Dev server (/api/list responds): server.js, a dependency-free Node
 *     static server that mimics the bridge for browser development.
 *  3. Plain static hosting: the server's lists of grammars/ and themes/
 *     (if it shows any), and browser file picker / download for open & save.
 *
 * The editor core never needs to know which mode it runs in.
 */
(function (global) {
  'use strict';

  // Report errors with the in-page Sked dialog (titled "Sked") once the
  // app is up; window.alert (titled "localhost:PORT says") only as fallback.
  function alertBox(msg) {
    if (typeof global.skedAlert === 'function') global.skedAlert(msg);
    else alert(msg);
  }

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
  async function callNative(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    // The WebUI client opens its WebSocket asynchronously just after the
    // page loads; calls made before the handshake completes are rejected
    // with "WebSocket is not connected". Wait (bounded) for the connection
    // instead of failing startup.
    for (var attempt = 0; ; attempt++) {
      try {
        if (window.webui && typeof window.webui.call === 'function') {
          return await window.webui.call.apply(window.webui, [name].concat(args));
        }
        if (typeof window[name] === 'function') {
          return await window[name].apply(window, args);
        }
        throw new Error('webui function not available: ' + name);
      } catch (e) {
        var msg = String((e && e.message) || e);
        if (attempt < 250 && /not connected/i.test(msg)) {
          await new Promise(function (r) { setTimeout(r, 20); });
          continue;
        }
        throw e;
      }
    }
  }

  async function init() {
    mode = detect();
    if (mode === 'unknown') {
      // Native (WebUI) mode: /webui.js defines window.webui from a
      // DOMContentLoaded listener, but our own startup() runs while the
      // document is still being parsed — so at this moment window.webui
      // may simply not exist YET. Wait for DOMContentLoaded (with a short
      // timeout in case it already fired) before deciding we are not native.
      if (document.readyState !== 'complete') {
        await new Promise(function (resolve) {
          var done = false;
          function fin() { if (!done) { done = true; resolve(); } }
          document.addEventListener('DOMContentLoaded', fin, { once: true });
          setTimeout(fin, 500);
        });
        mode = detect();
      }
    }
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
      try {
        var res = await callNative('list_dir', dir);
        var parsed = JSON.parse(res);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) { return []; }
    }
    if (mode === 'devserver') {
      var r = await fetch(rootUrl('api/list?dir=' + encodeURIComponent(dir)));
      if (!r.ok) return [];
      return await r.json();
    }
    // static: the links on the page that many web servers show for a folder
    try {
      var lr = await fetch(rootUrl(dir + '/'));
      if (!lr.ok) return [];
      var links = new DOMParser().parseFromString(await lr.text(), 'text/html').querySelectorAll('a[href]');
      return Array.from(links, function (a) {
        return decodeURIComponent(a.getAttribute('href').replace(/[?#].*$/, '').replace(/^.*\//, ''));
      }).filter(function (name, i, all) { return name && all.indexOf(name) === i; });
    } catch (e) { return []; }
  }

  // Linux without zenity and kdialog: the backend has no file dialog to
  // offer, so the path is typed into one of Sked's own dialogs.
  var NO_DIALOG = '?no-dialog';

  async function askSavePath(suggested) {
    var path = await global.skedPrompt('Save as (full path):', suggested, 'Save', 'Save As');
    if (!path) return null;
    var there = JSON.parse(await callNative('read_file', path));
    if (there.ok && !await global.skedConfirm('"' + path + '" already exists.\nReplace it?', 'Replace', 'Save As')) return null;
    return path;
  }

  /* ---------- open ---------- */

  // The functions that open a file take the size up to which they read all of
  // it (most, in bytes; left out = any size). Of a larger one they return only
  // the start, and size is more than bytes.length then: readRest() gets it all.
  var HEAD_SIZE = 65536; // that much of it, as in main.c

  // What can be read at all. A reply of WebUI has at most 64,000,000 characters,
  // four for three bytes; otherwise it is how long a string can be.
  function maxFile() { return (mode === 'webui' ? 45 : 500) * 1024 * 1024; }

  async function readPath(path, most) {
    var obj = null, limit = Math.min(most || Infinity, maxFile());
    if (mode === 'webui') {
      obj = JSON.parse(await callNative('read_file', path, String(limit)));
    } else if (mode === 'devserver') {
      var r = await fetch(rootUrl('api/read?path=' + encodeURIComponent(path) + (most ? '&most=' + most : '')));
      if (r.ok) obj = await r.json();
    }
    if (!obj || !obj.ok) return null;
    var f = { name: baseName(path), path: path, bytes: b64ToBytes(obj.data), stamp: obj.stamp };
    f.size = obj.size === undefined ? f.bytes.length : obj.size; // (an older sked.exe reads all)
    return f.size > f.bytes.length && !most ? null : f;
  }

  // The same for a File of the browser
  async function readFileObject(file, most) {
    var part = !!most && file.size > most;
    return { name: file.name, path: null, bytes: new Uint8Array(await (part ? file.slice(0, HEAD_SIZE) : file).arrayBuffer()),
             size: part ? file.size : undefined, file: file };
  }

  // The whole file for one of which only the start has been read; null if that fails.
  async function readRest(f) {
    try {
      return f.path ? await readPath(f.path) : f.handle ? await readHandle(f.handle) : await readFileObject(f.file);
    } catch (e) { return null; }
  }

  // Returns { name, path (nullable), bytes: Uint8Array } or null if cancelled.
  async function openFile(most) {
    if (mode === 'webui') {
      try {
        var path = await callNative('open_dialog', document.title || '');
        if (path === NO_DIALOG) path = await global.skedPrompt('Path of the file to open:', '', 'Open', 'Open');
        if (!path) return null;
        var f = await openByPath(path, most);
        if (!f) alertBox('Could not read file:\n' + path);
        return f;
      } catch (e) {
        alertBox('Could not open the file dialog:\n' + ((e && e.message) || e));
        return null;
      }
    }
    // Browser: File System Access API when available, else <input type=file>.
    if (window.showOpenFilePicker) {
      try {
        var handles = await window.showOpenFilePicker({ multiple: false });
        return await readHandle(handles[0], most);
      } catch (e) { return null; } // user cancelled
    }
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.onchange = async function () {
        var file = input.files[0];
        if (!file) return resolve(null);
        resolve(await readFileObject(file, most));
      };
      input.oncancel = function () { resolve(null); };
      input.click();
    });
  }

  /* ---------- save ---------- */

  // Files opened by the browser have no path but a handle, to read them again
  // and to write them; before the first time the browser asks the user.
  function handleStamp(file) { return file.size + '-' + file.lastModified; }

  async function readHandle(handle, most) {
    var file = await handle.getFile();
    return Object.assign(await readFileObject(file, most), { handle: handle, stamp: handleStamp(file) });
  }

  async function writeHandle(handle, bytes) {
    var w = await handle.createWritable();
    await w.write(bytes);
    await w.close();
    var stamp = null;
    try { stamp = handleStamp(await handle.getFile()); } catch (e) { /* it is written */ }
    return { path: null, name: handle.name, handle: handle, stamp: stamp };
  }

  // Returns { path (nullable), name } or null if cancelled.
  async function saveFile(suggestedName, bytes, existingPath, existingHandle) {
    if (existingHandle && !existingPath) {
      try { return await writeHandle(existingHandle, bytes); }
      catch (e) { /* not allowed, for one: ask for a name */ }
    }
    if (mode === 'webui') {
      try {
        var path = existingPath;
        if (!path) {
          path = await callNative('save_dialog', suggestedName || 'untitled.txt', document.title || '');
          if (path === NO_DIALOG) path = await askSavePath(suggestedName || 'untitled.txt');
          if (!path) return null;
        }
        var res = await callNative('write_file', path, bytesToB64(bytes));
        var obj = null;
        try { obj = JSON.parse(res); } catch (e) {}
        if (!obj || !obj.ok) { alertBox('Could not save file:\n' + path); return null; }
        return { path: path, name: baseName(path), stamp: obj.stamp };
      } catch (e) {
        alertBox('Could not save:\n' + ((e && e.message) || e));
        return null;
      }
    }
    // Browser: File System Access API when available (real "Save"),
    // else fall back to a download (Notepad-style "Save As" always downloads).
    if (window.showSaveFilePicker) {
      try {
        var handle = await window.showSaveFilePicker({ suggestedName: suggestedName || 'untitled.txt' });
        return await writeHandle(handle, bytes);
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

  /* ---------- unsaved-buffer recovery store ----------
     json: JSON text describing unsaved buffers; empty string clears.
     Each native instance owns ~/.sked-recovery-<pid>.json and claims only
     orphaned files at startup (dead owner), so multiple Sked windows never
     duplicate each other's buffers. The dev server keeps one store in its
     state file; plain static hosting has no store at all. */

  async function recoveryStore(json) {
    if (mode === 'webui') {
      try { return JSON.parse(await callNative('recovery_store', json || '')).ok; } catch (e) { return false; }
    }
    if (mode === 'devserver') {
      try { return (await fetch(rootUrl('api/recovery'), { method: 'POST', body: json || '' })).ok; } catch (e) {}
    }
    return false;
  }

  // Claim orphaned recovery data at startup. Returns { tabs: [...],
  // skipped: N } — skipped counts buffers owned by other LIVE instances,
  // which are left untouched — or null when there is no store.
  async function recoveryClaim() {
    if (mode === 'webui') {
      try {
        var res = await callNative('recovery_claim');
        if (!res) return null;
        var parsed = (typeof res === 'string') ? JSON.parse(res) : res;
        if (!parsed || !Array.isArray(parsed.tabs)) return null;
        return { tabs: parsed.tabs, skipped: parsed.skipped || 0, kept: parsed.kept || 0 };
      } catch (e) { return null; }
    }
    if (mode === 'devserver') {
      try {
        var r = await fetch(rootUrl('api/recovery'));
        if (!r.ok) return null;
        var obj = await r.json();
        return { tabs: (obj && Array.isArray(obj.data)) ? obj.data : [], skipped: 0 };
      } catch (e) { return null; }
    }
    return null;
  }

  /* ---------- moving a tab to a new window ----------
     The tab travels as JSON text. In the app the backend starts another Sked
     (see "moving a tab" in main.c); in a browser it is a second window of the
     page, and localStorage takes the place of the file. */

  var MOVED_KEY = 'sked.moved';
  var MOVE_TIMEOUT_MS = 30000;

  // Resolves to true once the new window has the tab, or to false if that
  // failed: then the tab still belongs to this window.
  async function moveOut(json) {
    var win = null, state = 'waiting';
    try {
      if (mode === 'webui') {
        if (!JSON.parse(await callNative('move_out', json)).ok) return false;
      } else {
        localStorage.setItem(MOVED_KEY, json);
        win = window.open(location.pathname + '?moved', '_blank', 'width=900,height=650');
        if (!win) { localStorage.removeItem(MOVED_KEY); return false; }
      }
    } catch (e) { return false; }
    var start = Date.now();
    while (state === 'waiting') {
      await new Promise(function (r) { setTimeout(r, 50); });
      var late = Date.now() - start > MOVE_TIMEOUT_MS;
      if (mode === 'webui') {
        try { state = await callNative('move_state', late ? '1' : ''); } catch (e) { if (late) return false; }
      } else if (localStorage.getItem(MOVED_KEY) === null) {
        state = 'moved';
      } else if (late || win.closed) {
        localStorage.removeItem(MOVED_KEY);
        state = 'failed';
      }
    }
    return state === 'moved';
  }

  // At startup: undefined if this is no window for a moved tab, otherwise what
  // moveOut() got, or null if the old window has given up already.
  async function movedClaim() {
    try {
      var json = '';
      if (mode === 'webui') json = await callNative('moved_claim');
      else if (location.search === '?moved') json = localStorage.getItem(MOVED_KEY) || 'null';
      if (!json) return undefined;
      return JSON.parse(json);
    } catch (e) { return undefined; }
  }

  // The tab is safe here: take it over. False if the old window kept it.
  async function movedDone() {
    if (mode === 'webui') {
      try { return await callNative('moved_done') === 'true'; } catch (e) { return false; }
    }
    var there = localStorage.getItem(MOVED_KEY) !== null;
    localStorage.removeItem(MOVED_KEY);
    return there;
  }

  /* ---------- external selection commands (run <command>) ----------
     The command line arrives fully substituted except ${IN}/${OUT}, which
     the backend replaces with temporary-file paths. Returns the parsed
     backend reply { ok, code, data(base64)|null } or null when external
     commands are unavailable (plain static hosting). */

  async function runFilter(cmdline, input, limit, timeout) {
    if (mode === 'webui') {
      try {
        var res = await callNative('run_filter', cmdline, input, String(limit || 0), String(timeout || 0));
        var obj = null;
        try { obj = JSON.parse(res); } catch (e) {}
        return obj;
      } catch (e) { return null; }
    }
    if (mode === 'devserver') {
      try {
        var r = await fetch(rootUrl('api/run_filter'), {
          method: 'POST',
          body: JSON.stringify({ cmd: cmdline, input: input, limit: limit || 0, timeout: timeout || 0 })
        });
        if (!r.ok) return null;
        return await r.json();
      } catch (e) { return null; }
    }
    return null;
  }

  /* ---------- startup files (argv passed through main.c) ---------- */

  // Tell the native app that the page is complete and can be seen.
  async function uiReady() {
    if (mode !== 'webui') return;
    try { await callNative('ui_ready', document.title); } catch (e) { /* it shows the window by itself */ }
  }

  // Files are being dragged over the page: on Windows the native app catches
  // them and calls skedDropped() with their paths. Otherwise nothing happens,
  // and the page gets the drop.
  async function dragEntered() {
    if (mode !== 'webui') return;
    try { await callNative('drag_entered', document.title); } catch (e) {}
  }

  async function startupFiles(most) {
    if (mode !== 'webui') return [];
    try {
      var res = await callNative('startup_files');
      var paths = JSON.parse(res);
      var out = [];
      for (var i = 0; i < paths.length; i++) {
        var f = await openByPath(paths[i], most);
        if (f) out.push(f);
      }
      return out;
    } catch (e) { return []; }
  }

  /* ---------- recent files (MRU list, persisted by the backend) ---------- */

  // All four calls resolve to the updated list of paths (most recent first,
  // max 10) — or to NULL when the backend did not answer at all (binding
  // missing from an old sked.exe, server gone, plain static hosting...),
  // so callers can tell "no support" from "empty list". In native mode the
  // C side keeps the list in sked-recent.txt next to the executable; with
  // the dev server the server keeps it.
  async function recentCall(name, path) {
    try {
      if (mode === 'webui') {
        var res = path === undefined ? await callNative(name) : await callNative(name, path);
        var a = JSON.parse(res);
        return Array.isArray(a) ? a : null;
      }
      if (mode === 'devserver') {
        var url = 'api/recent' +
          (name === 'recent_touch' ? '/touch?path=' + encodeURIComponent(path)
           : name === 'recent_remove' ? '/remove?path=' + encodeURIComponent(path)
           : name === 'recent_clear' ? '/clear' : '');
        var r = await fetch(rootUrl(url));
        if (!r.ok) return null;
        var a2 = await r.json();
        return Array.isArray(a2) ? a2 : null;
      }
    } catch (e) {}
    return null;
  }

  function recentFiles() { return recentCall('recent_files'); }
  function recentTouch(path) { return path ? recentCall('recent_touch', path) : Promise.resolve(null); }
  function recentRemove(path) { return path ? recentCall('recent_remove', path) : Promise.resolve(null); }
  function recentClear() { return recentCall('recent_clear'); }

  // The whole backend config: { ok, path, settings: {key: value, ...},
  // recent: [path, ...] } — or null when there is no config backend
  // (plain static hosting, or an sked.exe built before get_config existed).
  async function getConfig() {
    try {
      if (mode === 'webui') {
        var res = await callNative('get_config');
        var obj = JSON.parse(res);
        return obj && obj.ok ? obj : null;
      }
      if (mode === 'devserver') {
        var r = await fetch(rootUrl('api/config'));
        if (!r.ok) return null;
        var obj2 = await r.json();
        return obj2 && obj2.ok ? obj2 : null;
      }
    } catch (e) {}
    return null;
  }

  // Persist one setting (key, value-as-string) in the backend config.
  // Resolves true when it was stored, false otherwise (the caller then
  // still has localStorage as a fallback). One after the other: sent at the
  // same time, an old value could arrive after a newer one and win. What was
  // sent last is not sent again, so there is no queue to wait for.
  var settingsSent = Promise.resolve(true), lastSent = {};

  function setSetting(key, value) {
    value = String(value);
    if (lastSent[key] === value) return settingsSent.then(function () { return true; });
    lastSent[key] = value;
    settingsSent = settingsSent.then(function () { return sendSetting(key, value); }).then(function (good) {
      if (!good && lastSent[key] === value) delete lastSent[key]; // try again next time
      return good;
    });
    return settingsSent;
  }

  async function sendSetting(key, value) {
    try {
      if (mode === 'webui') {
        var res = await callNative('set_setting', String(key), String(value));
        var obj = JSON.parse(res);
        return !!(obj && obj.ok);
      }
      if (mode === 'devserver') {
        var r = await fetch(rootUrl('api/setting?key=' + encodeURIComponent(key) +
                                    '&value=' + encodeURIComponent(String(value))));
        if (!r.ok) return false;
        var obj2 = await r.json();
        return !!(obj2 && obj2.ok);
      }
    } catch (e) {}
    return false;
  }

  // Open a file by its stored path (Open Recent). Returns
  // { name, path, bytes } or null when the file cannot be read.
  async function openByHandle(handle, most) {
    try { return await readHandle(handle, most); } catch (e) { return null; }
  }

  async function openByPath(path, most) {
    try { return await readPath(path, most); } catch (e) { return null; }
  }

  // Tells whether a file changed since it was read or written: its stamp is
  // another one then. '' = there is no such file, null = cannot be found out.
  async function fileStamp(path, handle) {
    if (!path) {
      try { return handleStamp(await handle.getFile()); }
      catch (e) { return e && e.name === 'NotFoundError' ? '' : null; }
    }
    try {
      var stamp = null;
      if (mode === 'webui') {
        stamp = await callNative('file_stamp', path);
      } else if (mode === 'devserver') {
        var r = await fetch(rootUrl('api/stamp?path=' + encodeURIComponent(path)));
        if (r.ok) stamp = (await r.json()).stamp;
      }
      return typeof stamp === 'string' && stamp !== '?' ? stamp : null;
    } catch (e) { return null; }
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

  // The file manager opens the folder of a file. Resolves to 'ok', 'gone' (there
  // is no such file any more) or 'failed'. Only the app can do this.
  async function showInFolder(path) {
    if (mode !== 'webui') return 'failed';
    try { return await callNative('show_in_folder', path) || 'failed'; } catch (e) { return 'failed'; }
  }

  // The text in the clipboard, '' if there is none; or null if the backend
  // cannot tell. (The browser can, but asks the user for permission.)
  async function readClipboard() {
    if (mode !== 'webui') return null;
    try {
      var res = JSON.parse(await callNative('read_clipboard'));
      return res.ok ? res.text.replace(/\r\n?/g, '\n') : null;
    } catch (e) { return null; }
  }

  // The default browser shows a file. Resolves like showInFolder().
  async function openInBrowser(path) {
    if (mode !== 'webui') return 'failed';
    try { return await callNative('open_in_browser', path) || 'failed'; } catch (e) { return 'failed'; }
  }

  global.Bridge = {
    init: init,
    mode: function () { return mode; },
    isNative: isNative,
    listDir: listDir,
    openFile: openFile,
    saveFile: saveFile,
    fileStamp: fileStamp,
    showInFolder: showInFolder,
    openInBrowser: openInBrowser,
    readClipboard: readClipboard,
    startupFiles: startupFiles,
    uiReady: uiReady,
    dragEntered: dragEntered,
    recentFiles: recentFiles,
    recentTouch: recentTouch,
    recentRemove: recentRemove,
    recentClear: recentClear,
    getConfig: getConfig,
    setSetting: setSetting,
    recoveryStore: recoveryStore,
    recoveryClaim: recoveryClaim,
    moveOut: moveOut,
    movedClaim: movedClaim,
    movedDone: movedDone,
    runFilter: runFilter,
    openByPath: openByPath,
    openByHandle: openByHandle,
    readFileObject: readFileObject,
    readRest: readRest,
    maxFile: maxFile,
    baseName: baseName,
    b64ToBytes: b64ToBytes,
    bytesToB64: bytesToB64
  };
})(window);
