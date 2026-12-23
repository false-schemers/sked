'use strict';
/* dom-smoke.js — OPTIONAL dev tooling: DOM-level end-to-end test using jsdom
 * (npm install jsdom somewhere; not required to build or run the editor).
 * Start the dev server first (node server.js 8080), then: node test/dom-smoke.js */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = require('path').join(__dirname, '..');
let failures = 0, checks = 0;
function ok(cond, desc) {
  checks++;
  console.log((cond ? 'ok   ' : 'FAIL ') + desc);
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let html = fs.readFileSync(path.join(ROOT, 'ui', 'index.html'), 'utf8');
  html = html.replace(/<script src="[^"]*"><\/script>/g, ''); // we eval scripts manually
  const dom = new JSDOM(html, {
    url: 'http://localhost:8080/ui/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const { window } = dom;
  // Polyfill what jsdom lacks; use Node's real fetch against the dev server.
  window.fetch = (u, o) => fetch(new URL(u, 'http://localhost:8080/'), o);
  window.TextDecoder = TextDecoder;
  window.TextEncoder = TextEncoder;
  window.alert = m => console.log('[alert]', m);
  window.confirm = m => true;
  window.prompt = m => '2';

  for (const f of ['ui/highlight.js', 'ui/bridge.js', 'ui/app.js']) {
    window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  }
  await sleep(800); // let async startup (fetch grammars/themes) finish

  const doc = window.document;
  const q = s => doc.querySelector(s);
  const qa = s => [...doc.querySelectorAll(s)];

  // --- startup ---
  ok(qa('.tab').length === 1, 'one tab open at startup');
  const ta = q('.editor-surface.active textarea');
  const pre = q('.editor-surface.active pre');
  ok(!!ta && !!pre, 'active textarea + pre exist');
  ok(ta.value.indexOf('factorial') !== -1, 'demo Scheme text loaded');
  ok(pre.innerHTML.indexOf('tok-keyword') !== -1, 'highlight layer has keyword spans');
  ok(pre.innerHTML.indexOf('>define</span>') !== -1, 'define wrapped in a span');
  ok(/tok-support-function-newdef[^"]*">factorial</.test(pre.innerHTML), 'definition name is newdef-scoped');
  ok(pre.innerHTML.indexOf('tok-string') !== -1, 'strings colored');
  ok(pre.innerHTML.indexOf('tok-constant-numeric') !== -1, 'numbers colored');
  ok(pre.innerHTML.indexOf('tok-comment') !== -1, 'comments colored');
  ok(pre.innerHTML.indexOf('tok-constant-language-boolean-true') !== -1, '#t distinctly scoped');
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'status bar shows Scheme grammar');
  ok(q('#statusbar').children.length === 6, 'status bar cells present');
  ok(q('#st-pos').textContent === 'Ln 1, Col 1', 'Ln/Col starts at 1,1');
  ok(doc.title.indexOf('untitled-1') === 0, 'document title set');

  // --- gutter ---
  const gutter = q('.editor-surface.active .gutter');
  const lineCount = ta.value.split('\n').length;
  ok(gutter.textContent.trim().split('\n').length === lineCount, 'gutter line count matches (' + lineCount + ')');

  // --- typing triggers rehighlight + dirty ---
  ta.value += '(define fresh-var 123)\n';
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(120);
  ok(pre.innerHTML.indexOf('newdef') !== -1 && /tok-support-function-newdef[^"]*">fresh-var</.test(pre.innerHTML), 'live rehighlight picks up new definition');
  ok(q('.tab .dirty') !== null, 'dirty marker appears on tab');
  ok(doc.title.indexOf('●') !== -1, 'dirty marker in title');
  ok(q('#st-len').textContent.indexOf(String(ta.value.length)) !== -1, 'char count updated');

  // --- new tab / switch / close ---
  q('#newtab').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(qa('.tab').length === 2, 'new tab created via + button');
  ok(qa('.editor-surface.active').length === 1, 'exactly one active editor surface');
  const ta2 = q('.editor-surface.active textarea');
  ok(ta2 !== ta, 'new tab has its own textarea');
  ta2.value = 'plain text tab';
  ta2.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(100);
  ok(q('#st-lang').textContent === 'Plain Text', 'untitled .txt-like buffer = Plain Text');
  // switch back to first tab
  qa('.tab')[0].dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('.editor-surface.active textarea') === ta, 'switching tabs restores first textarea (undo preserved per tab)');
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'language status follows active tab');

  // --- language menu ---
  const langMenu = q('.menu[data-menu=language]');
  langMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const langItems = [...langMenu.querySelectorAll('.menu-dropdown button')];
  ok(langItems.length >= 3, 'language menu lists auto/plain/grammars (' + langItems.map(b => b.textContent).join(', ') + ')');
  ok(langItems.some(b => b.textContent.indexOf('Scheme') !== -1), 'Scheme listed in language menu');
  // switch to plain text via menu
  const plainBtn = langItems.find(b => b.textContent === 'Plain Text');
  plainBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('#st-lang').textContent === 'Plain Text', 'switching language to Plain Text works');
  ok(q('.editor-surface.active .code-wrap').classList.contains('plain'), 'plain mode engages');
  // switch back to scheme
  langMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const schemeBtn = [...langMenu.querySelectorAll('.menu-dropdown button')].find(b => b.textContent.indexOf('Scheme') !== -1);
  schemeBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'switching back to Scheme works');
  ok(!q('.editor-surface.active .code-wrap').classList.contains('plain'), 'highlight mode re-engages');

  // --- theme menu ---
  const themeMenu = q('.menu[data-menu=theme]');
  themeMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const themeItems = [...themeMenu.querySelectorAll('.menu-dropdown button')];
  ok(themeItems.length === 2, 'two themes listed (' + themeItems.map(b => b.textContent).join(', ') + ')');
  themeItems.find(b => /dark/.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ok(q('#theme-link').href.indexOf('scheme-dark.css') !== -1, 'dark theme stylesheet applied');
  ok(doc.body.classList.contains('dark'), 'dark chrome class applied');

  // --- find & replace ---
  // active tab is tab 1 (scheme). Open replace via Ctrl+H simulation: use menu command path instead.
  const editMenu = q('.menu[data-menu=edit]');
  const replaceBtn = [...editMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'replace');
  replaceBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ok(q('#findbar').classList.contains('visible'), 'find/replace bar opens');
  ok(q('#replace-all').style.display !== 'none', 'replace controls visible');
  q('#find-text').value = 'fresh-var';
  q('#replace-text').value = 'renamed-var';
  q('#replace-all').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(120);
  ok(ta.value.indexOf('renamed-var') !== -1 && ta.value.indexOf('fresh-var') === -1, 'replace all rewrote text');
  ok(/tok-support-function-newdef[^"]*">renamed-var</.test(pre.innerHTML), 'rehighlight after replace');

  // --- F5 time/date + goto ---
  const dtBtn = [...editMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'datetime');
  const beforeLen = ta.value.length;
  ta.setSelectionRange(0, 0);
  dtBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(ta.value.length > beforeLen, 'time/date inserted');

  // --- word wrap toggle ---
  const fmtMenu = q('.menu[data-menu=format]');
  const wrapBtn = [...fmtMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'wrap');
  wrapBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ok(q('.editor-surface.active .code-wrap').classList.contains('wrap'), 'word wrap toggles on');

  // --- close tab ---
  qa('.tab')[1].querySelector('.close').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(qa('.tab').length === 1, 'second tab closed (confirm dialog auto-accepted)');

  console.log('\n' + (checks - failures) + '/' + checks + ' DOM smoke checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
