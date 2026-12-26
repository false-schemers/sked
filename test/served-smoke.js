'use strict';
/* served-smoke.js — TRUE end-to-end test of the served app (dev tooling).
 *
 * Unlike dom-smoke.js (which evaluates files from disk), this loads the page
 * over HTTP exactly the way a browser does — at the URL form WebUI really
 * uses, including the infamous /ui%2Findex.html (WebUI 2.4.x url-encodes
 * the slash, so relative URLs must survive that) — fetches every
 * subresource, runs all scripts, applies stylesheets, and asserts the app
 * actually comes up: styled, tabbed, highlighted.
 *
 * Needs jsdom (npm install jsdom somewhere reachable) and a running server:
 *   node test/served-smoke.js                 # tests http://localhost:9090 (native ./sked)
 *   node test/served-smoke.js http://localhost:8080   # tests the dev server
 */
const { JSDOM, ResourceLoader } = require('jsdom');

// Serve an empty stub for /webui.js: the real WebUI bridge misbehaves under
// jsdom (in a real browser it connects over WebSocket, which jsdom lacks).
class NoWebUILoader extends ResourceLoader {
  fetch(url, options) {
    if (/\/webui\.js$/.test(url)) return Promise.resolve(Buffer.from('/* stubbed by served-smoke */'));
    return super.fetch(url, options);
  }
}

const BASE = (process.argv[2] || 'http://localhost:9090').replace(/\/$/, '');
// Both URL forms a browser may be given. The encoded one is what native
// WebUI 2.4.x actually opens; the plain one is what the dev server serves.
const PAGE_URLS = [BASE + '/ui%2Findex.html', BASE + '/ui/index.html'];

let failures = 0, checks = 0;
function ok(cond, desc) {
  checks++;
  console.log((cond ? 'ok   ' : 'FAIL ') + desc);
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function testUrl(pageUrl) {
  console.log('\n=== loading ' + pageUrl + ' like a browser ===');
  const dom = await JSDOM.fromURL(pageUrl, {
    resources: new NoWebUILoader(),
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = (u, o) => fetch(new URL(u, window.document.baseURI || pageUrl), o);
      window.TextDecoder = TextDecoder;
      window.TextEncoder = TextEncoder;
      window.alert = m => console.log('[alert]', m);
      window.confirm = () => true;
      // Let webui.js's bridge connect for real: in native mode the app now
      // talks to the C bindings over this WebSocket. Only neutralize
      // window.close so the app under test is not shut down when the jsdom
      // window goes away.
      window.close = function () {};
    }
  });
  const { window } = dom;
  const doc = window.document;
  // wait (up to 8s) until scripts ran AND both stylesheets arrived
  for (let waited = 0; waited < 8000; waited += 200) {
    if (doc.querySelector('#welcome:not([hidden])') && doc.styleSheets.length >= 2) break;
    await sleep(200);
  }
  await sleep(300);

  const q = s => doc.querySelector(s);
  const qa = s => [...doc.querySelectorAll(s)];

  ok(!!q('#welcome:not([hidden])') && doc.title === 'Sked' && !q('.tab'), 'app.js ran and shows the welcome screen');
  { // the text the checks below work on
    const text = ';; a comment\n(define (factorial n)\n  (if (zero? n) 1 (* n (factorial (- n 1)))))\n' +
    '(define greeting "hello\\nworld")\n(define flags (list #t #f))\n';
    const e = new window.Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { files: [{ name: 'untitled-1.scm', arrayBuffer: async () => Uint8Array.from(Buffer.from(text)).buffer }] };
    window.dispatchEvent(e);
    await sleep(200);
  }
  ok(qa('.tab').length === 1, 'a dropped file opens in a tab');
  ok(!!q('.editor-surface.active textarea'), 'editor textarea exists');

  // THE regression that started this test: did the stylesheet load and apply?
  ok(doc.styleSheets.length > 0, 'stylesheet was fetched (styleSheets: ' + doc.styleSheets.length + ')');
  const dropdown = q('.menu[data-menu=file] .menu-dropdown');
  ok(dropdown && window.getComputedStyle(dropdown).display === 'none',
     'style.css is APPLIED (closed menu dropdown is display:none)');

  // grammars/ and themes/ discovered through the bridge
  const stLang = q('#st-lang').textContent;
  ok(stLang.indexOf('Scheme') !== -1, 'Scheme grammar discovered (' + JSON.stringify(stLang) + ')');
  const pre = q('.editor-surface.active pre');
  ok(/tok-keyword/.test(pre.innerHTML), 'its text is syntax-highlighted');
  ok(!!q('.gutter') && q('.gutter').textContent.indexOf('1') === 0, 'line-number gutter populated');
}

(async () => {
  for (const url of PAGE_URLS) {
    try {
      await testUrl(url);
    } catch (e) {
      failures++;
      console.log('FAIL could not load ' + url + ': ' + e.message);
    }
  }
  // dev-server mode only: the recent-files API answers (the native app uses
  // WebUI bindings instead, and its static server has no /api at all)
  const isDev = await fetch(BASE + '/api/list?dir=grammars').then(r => r.ok).catch(() => false);
  if (isDev) {
    const j = await fetch(BASE + '/api/recent').then(r => r.json()).catch(() => null);
    ok(Array.isArray(j), 'GET /api/recent returns a JSON array');
    await fetch(BASE + '/api/recent/touch?path=' + encodeURIComponent('test/served-smoke-probe.txt'));
    const j2 = await fetch(BASE + '/api/recent').then(r => r.json()).catch(() => null);
    ok(Array.isArray(j2) && j2[0] === 'test/served-smoke-probe.txt', 'recent touch round-trips through the API');
    await fetch(BASE + '/api/recent/remove?path=' + encodeURIComponent('test/served-smoke-probe.txt'));
    const j3 = await fetch(BASE + '/api/recent').then(r => r.json()).catch(() => null);
    ok(Array.isArray(j3) && j3.indexOf('test/served-smoke-probe.txt') === -1, 'recent remove round-trips through the API');
  }
  console.log('\n' + (checks - failures) + '/' + checks + ' served-app checks passed');
  process.exit(failures ? 1 : 0);
})();
