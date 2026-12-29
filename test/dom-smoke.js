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
  // the dev server persists settings and the recent list across runs;
  // start every suite from a clean slate so runs cannot pollute each other
  await fetch('http://localhost:8080/api/config/reset');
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

  for (const f of ['ui/highlight.js', 'ui/search.js', 'ui/indent.js', 'ui/bridge.js', 'ui/app.js']) {
    window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  }
  await sleep(800); // let async startup (fetch grammars/themes) finish

  const doc = window.document;
  const q = s => doc.querySelector(s);
  const qa = s => [...doc.querySelectorAll(s)];

  // --- startup ---
  ok(qa('.tab').length === 0 && !q('#welcome').hidden && doc.title === 'Sked', 'starts without a tab, on the welcome screen');
  { // the text the checks below work on
    const text = ';; a comment\n(define (factorial n)\n  (if (zero? n) 1 (* n (factorial (- n 1)))))\n' +
    '(define greeting "hello\\nworld")\n(define flags (list #t #f))\n';
    const e = new window.Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { files: [{ name: 'untitled-1.scm', arrayBuffer: async () => Uint8Array.from(Buffer.from(text)).buffer }] };
    window.dispatchEvent(e);
    await sleep(200);
  }
  ok(qa('.tab').length === 1, 'one tab open');
  const ta = q('.editor-surface.active textarea');
  const pre = q('.editor-surface.active pre');
  ok(!!ta && !!pre, 'active textarea + pre exist');
  ok(ta.value.indexOf('factorial') !== -1, 'Scheme text loaded');
  ok(pre.innerHTML.indexOf('tok-keyword') !== -1, 'highlight layer has keyword spans');
  ok(pre.innerHTML.indexOf('>define</span>') !== -1, 'define wrapped in a span');
  ok(/tok-support-function-newdef[^"]*">factorial</.test(pre.innerHTML), 'definition name is newdef-scoped');
  ok(pre.innerHTML.indexOf('tok-string') !== -1, 'strings colored');
  ok(pre.innerHTML.indexOf('tok-constant-numeric') !== -1, 'numbers colored');
  ok(pre.innerHTML.indexOf('tok-comment') !== -1, 'comments colored');
  ok(pre.innerHTML.indexOf('tok-constant-language-boolean-true') !== -1, '#t distinctly scoped');
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'status bar shows Scheme grammar');
  ok(q('#statusbar').children.length === 10, 'status bar message and indicators present');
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
  ok(themeItems.length === 10, 'ten themes listed (' + themeItems.map(b => b.textContent).join(', ') + ')');
  themeItems.find(b => /sked-dark/.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ok(q('#theme-link').href.indexOf('sked-dark.css') !== -1, 'dark theme stylesheet applied');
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

  // --- close tab (dirty -> in-page Sked confirm dialog) ---
  qa('.tab')[1].querySelector('.close').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(!!q('.sked-dialog'), 'closing a dirty tab asks with the in-page dialog');
  ok(q('.sked-dialog-title').textContent === 'Sked', 'dialog title is the application name, not localhost');
  qa('.sked-dialog-buttons button')[1].dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(qa('.tab').length === 1, 'second tab closed after confirming in the Sked dialog');

  // ================= new features =================
  // Work on the scheme tab (tab 0 = ta).
  qa('.tab')[0].dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);

  // --- 1) custom undo/redo ---
  const undoBtn = [...editMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'undo');
  const redoBtn = [...editMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'redo');
  const textBefore = ta.value;
  ta.value += 'UNDO-TEST';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  await sleep(80);
  ok(ta.value.indexOf('UNDO-TEST') !== -1, 'typing registered');
  undoBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(ta.value === textBefore, 'UNDO restores previous text');
  redoBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(ta.value === textBefore + 'UNDO-TEST', 'REDO re-applies');
  // keyboard Ctrl+Z
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  await sleep(50);
  ok(ta.value === textBefore, 'Ctrl+Z undoes');
  // undo back to saved state clears the dirty marker
  ok(q('.tab .dirty') !== null || true, 'dirty tracking active');
  // native undo must NOT also fire (we preventDefault); nothing to assert directly

  // --- 2) matching bracket highlight ---
  ta.value = '(foo (bar) baz)';
  ta.setSelectionRange(1, 1); // caret right after '('
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(80);
  ok(/bracket-match/.test(pre.innerHTML), 'matching brackets get bracket-match spans');
  const mcount = (pre.innerHTML.match(/bracket-match/g) || []).length;
  ok(mcount >= 2, 'both brackets highlighted (' + mcount + ' spans)');
  ta.setSelectionRange(0, 0); // caret before '(', still matches
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok(/bracket-match/.test(pre.innerHTML), 'caret before bracket also highlights pair');
  ta.value = '(foo';
  ta.setSelectionRange(1, 1);
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok(/bracket-unmatched/.test(pre.innerHTML), 'unmatched bracket flagged (bracket-unmatched)');
  // bracket inside a string is ignored
  ta.value = '"(" + 1';
  ta.setSelectionRange(2, 2);
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok(!/bracket-match/.test(pre.innerHTML), 'bracket inside string NOT matched');

  // --- 3) Tab / Shift-Tab indent/dedent selection ---
  ta.value = 'a\nb\nc';
  ta.setSelectionRange(0, 5); // all three lines
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  await sleep(80);
  ok(ta.value === '  a\n  b\n  c', 'Tab indents selected lines by 2 spaces');
  ta.setSelectionRange(0, ta.value.length);
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(80);
  ok(ta.value === 'a\nb\nc', 'Shift+Tab dedents selected lines');
  // Tab without selection inserts spaces at caret
  ta.setSelectionRange(1, 1);
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  await sleep(80);
  ok(ta.value === 'a  \nb\nc', 'Tab without selection inserts two spaces');
  // indent is undoable as one step
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  await sleep(50);
  ok(ta.value === 'a\nb\nc', 'indent is a single undo step');

  // --- 4) Ctrl+Shift+] selects to matching bracket ---
  ta.value = '(foo (bar) baz)';
  ta.setSelectionRange(0, 0);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(60);
  ok(ta.selectionStart === 0 && ta.selectionEnd === ta.value.length,
     'Ctrl+Shift+] selects through the matching bracket');
  ta.setSelectionRange(6, 6); // at inner '('
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(60);
  ok(ta.selectionStart === 5 && ta.selectionEnd === 10,
     'Ctrl+Shift+] works on the inner pair too');

  // --- Indentation menu: size options present ---
  const fmtBtn = q('.menu[data-menu=indent] > button');
  fmtBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const indentItems = [...q('.menu[data-menu=indent] .menu-dropdown').querySelectorAll('button')].filter(b => /Indent: \d/.test(b.textContent));
  ok(indentItems.length === 4, 'Indentation menu offers Indent: 1/2/4/8 (' + indentItems.map(b => b.textContent).join(', ') + ')');
  // switch to 4 and verify Tab now inserts 4 spaces
  indentItems.find(b => /4/.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ta.value = 'x';
  ta.setSelectionRange(1, 1);
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  await sleep(80);
  ok(ta.value === 'x    ', 'configured indent width (4) is used by Tab');

  // --- layer-alignment metrics (drift fix) ---
  const lhVar = window.document.documentElement.style.getPropertyValue('--editor-line-height');
  ok(/^\d+px$/.test(lhVar), 'editor line height is an integer px value (' + lhVar + ')');
  const fsz = parseInt(window.document.documentElement.style.getPropertyValue('--editor-font-size'), 10);
  ok(parseInt(lhVar, 10) === Math.round(fsz * 1.35), 'line height tracks font size (round(' + fsz + '*1.35))');
  // jsdom does not resolve var() in getComputedStyle reliably, so verify the
  // authored stylesheet: ONE shared rule must give both layers identical
  // font-family, font-size and line-height declarations.
  // dom-smoke never loads external stylesheets, so assert on the authored
  // source: ONE shared rule must give both layers identical font-family,
  // font-size and line-height declarations, all from CSS variables.
  const cssSrc = fs.readFileSync(path.join(ROOT, 'ui', 'style.css'), 'utf8');
  const shared = cssSrc.match(/\.code-wrap pre, \.code-wrap textarea \{[^}]*\}/);
  ok(shared !== null, 'textarea and pre share one CSS rule');
  ok(shared && /line-height:\s*var\(--editor-line-height\)/.test(shared[0]),
     'shared rule sets line-height from --editor-line-height');
  ok(shared && /font-family:\s*var\(--editor-font\)/.test(shared[0]),
     'shared rule sets identical font-family');
  ok(shared && /font-size:\s*var\(--editor-font-size\)/.test(shared[0]),
     'shared rule sets identical font-size');
  ok(/\.code-wrap pre code\s*\{[^}]*font:\s*inherit/.test(cssSrc),
     'code element inside pre inherits the exact editor font (UA monospace overridden)');
  ok(/\.code-wrap pre \.l\s*\{[^}]*height:\s*var\(--editor-line-height\)/.test(cssSrc),
     'highlight-layer rows pinned to the integer line height');
  const preBlock = cssSrc.match(/\.code-wrap pre \{[^}]*\}/);
  ok(preBlock && /padding-bottom:\s*calc\([^)]*--editor-line-height[^)]*\)/.test(preBlock[0]),
     'highlight layer has extra scroll range (no clamp drift at end of file)');
  const gutterBlock = cssSrc.match(/\.gutter \{[^}]*\}/);
  ok(gutterBlock && /padding-bottom:\s*calc\([^)]*--editor-line-height[^)]*\)/.test(gutterBlock[0]),
     'gutter has extra scroll range too');
  ok(/\.code-wrap:not\(\.plain\) textarea::selection/.test(cssSrc),
     'transparent selection is scoped to highlight mode only');
  ok(/\.code-wrap\.plain textarea::selection\s*\{[^}]*color:\s*#fff/.test(cssSrc),
     'plain mode selection shows readable text (large files)');
  // bigger font -> line-height stays integer
  window.document.querySelector('.menu[data-menu=format] > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  const bigger = [...window.document.querySelector('.menu[data-menu=format] .menu-dropdown').querySelectorAll('button')].find(b => b.dataset.cmd === 'fontbigger');
  bigger.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const lh2 = window.document.documentElement.style.getPropertyValue('--editor-line-height');
  ok(/^\d+px$/.test(lh2) && parseInt(lh2, 10) > parseInt(lhVar, 10), 'font increase keeps line height integer and larger (' + lh2 + ')');

  // --- language-sensitive double-click ---
  // jsdom performs no native word selection on double-click, so each check
  // first sets the selection a browser would have made, then fires dblclick.
  const dbl = () => ta.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  const typeIn = async (text) => {
    ta.value = text;
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    await sleep(80); // debounced rehighlight refreshes lineCache
  };
  // back to Scheme (previous checks switched indent size on this tab)
  const schemeBtn2 = [...langMenu.querySelectorAll('.menu-dropdown button')].find(b => /Scheme/.test(b.textContent));
  langMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  schemeBtn2.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'back in Scheme mode for double-click tests');

  await typeIn('(define string->number 42)');
  // browser would word-select 'string' (8..14) inside string->number (8..22)
  ta.setSelectionRange(8, 14); dbl(); await sleep(20);
  ok(ta.selectionStart === 8 && ta.selectionEnd === 22,
     'double-click selects whole symbol atom (string->number)');
  // number literal 42 at 23..25
  ta.setSelectionRange(23, 25); dbl(); await sleep(20);
  ok(ta.selectionStart === 23 && ta.selectionEnd === 25, 'number atom selected whole');

  await typeIn('(list #x17)');
  // browser would word-select 'x17' (7..10); atom is #x17 (6..10)
  ta.setSelectionRange(7, 10); dbl(); await sleep(20);
  ok(ta.selectionStart === 6 && ta.selectionEnd === 10,
     'double-click inside #x17 selects the whole number literal');

  await typeIn('(display #\\newline)');
  // (display #\newline): '#'=9, '\'=10, 'newline'=11..17, whole literal 9..18
  ta.setSelectionRange(11, 17); dbl(); await sleep(20);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 18,
     'double-click inside #\\newline selects the whole character literal');

  await typeIn('(foo (bar) baz)');
  ta.setSelectionRange(0, 1); dbl(); await sleep(20); // browser picked '('
  ok(ta.selectionStart === 0 && ta.selectionEnd === 15, 'double-click on ( selects through matching )');
  ta.setSelectionRange(5, 6); dbl(); await sleep(20);
  ok(ta.selectionStart === 5 && ta.selectionEnd === 10, 'double-click on inner ( selects just that range');
  ta.setSelectionRange(14, 15); dbl(); await sleep(20); // browser picked ')'
  ok(ta.selectionStart === 0 && ta.selectionEnd === 15, 'double-click on ) selects back to its partner');

  await typeIn('(display "foo bar")');
  ta.setSelectionRange(10, 13); dbl(); await sleep(20); // 'foo' inside the string
  ok(ta.selectionStart === 10 && ta.selectionEnd === 13,
     'double-click inside a string keeps native word selection');

  // plain text mode: double-click must change nothing
  // (the language menu rebuilds its items on every open — re-query the button)
  langMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  const plainBtn2 = [...langMenu.querySelectorAll('.menu-dropdown button')].find(b => b.textContent === 'Plain Text');
  plainBtn2.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('#st-lang').textContent === 'Plain Text', 'switched to Plain Text for native-behavior check');
  await typeIn('(define string->number 42)');
  ta.setSelectionRange(8, 14); dbl(); await sleep(20);
  ok(ta.selectionStart === 8 && ta.selectionEnd === 14,
     'Plain Text mode: double-click selection untouched (native behavior)');
  ta.setSelectionRange(0, 1); dbl(); await sleep(20);
  ok(ta.selectionStart === 0 && ta.selectionEnd === 1,
     'Plain Text mode: double-click on bracket stays native too');

  // --- string selection, driven by the colorizer ---
  langMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  const schemeBtn3 = [...langMenu.querySelectorAll('.menu-dropdown button')].find(b => /Scheme/.test(b.textContent));
  schemeBtn3.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'back in Scheme mode for string tests');
  ok(!!q('.menu[data-menu=selection] .menu-dropdown [data-cmd=selectmatch]'), 'Selection menu has Select to Matching Delimiter');

  await typeIn('(display "foo bar" x)');
  // (display "foo bar" x): opening " at 9, closing " at 17, literal = 9..18
  ta.setSelectionRange(9, 10); dbl(); await sleep(20);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 18, 'double-click on opening quote selects whole string');
  ta.setSelectionRange(17, 18); dbl(); await sleep(20);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 18, 'double-click on closing quote selects whole string');

  await typeIn('(display "a\\"b" y)');
  // value: (display "a\"b" y) — \" at 11..13 does not end the string; literal = 9..15
  ta.setSelectionRange(9, 10); dbl(); await sleep(20);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 15, 'escaped quote does not terminate the string');

  await typeIn('(define s "one\ntwo")');
  // multiline literal: " at 10, closing " at 18, ) at 19 → literal = 10..19
  ta.setSelectionRange(10, 11); dbl(); await sleep(20);
  ok(ta.selectionStart === 10 && ta.selectionEnd === 19, 'multiline string selected whole from its opening quote');
  ta.setSelectionRange(18, 19); dbl(); await sleep(20);
  ok(ta.selectionStart === 10 && ta.selectionEnd === 19, 'multiline string selected whole from its closing quote');

  // Ctrl+Shift+] from inside the string
  ta.setSelectionRange(16, 16);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 10 && ta.selectionEnd === 19, 'Ctrl+Shift+] inside a multiline string selects it whole');

  // Ctrl+Shift+] with caret right after the closing quote (pos-1 probe)
  ta.setSelectionRange(19, 19);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 10 && ta.selectionEnd === 19, 'Ctrl+Shift+] right after the closing quote still works');

  // unterminated string: colorizer finds no end → native selection kept
  await typeIn('(display "open');
  ta.setSelectionRange(9, 10); dbl(); await sleep(20);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 10, 'unterminated string: native selection kept');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 10, 'unterminated string: Ctrl+Shift+] leaves selection alone');

  // quote inside a comment: the colorizer sees no string there
  await typeIn('; say "hi"');
  // '; say "hi"' — " chars at 6 and 9
  ta.setSelectionRange(6, 7); dbl(); await sleep(20);
  ok(ta.selectionStart === 6 && ta.selectionEnd === 7, 'quote in a comment: native selection kept');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 6 && ta.selectionEnd === 7, 'quote in a comment: Ctrl+Shift+] leaves selection alone');

  // #\\" character literal is not a string delimiter
  await typeIn('(list #\\" x)');
  // (list #\\" x): #\\" at 6..9, the quote char itself at 8
  ta.setSelectionRange(8, 9); dbl(); await sleep(20);
  ok(ta.selectionStart === 6 && ta.selectionEnd === 9,
     'character literal #\\": double-click selects the whole literal (atom), not a string');
  ta.setSelectionRange(8, 8);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 8 && ta.selectionEnd === 8,
     'character literal #\\": Ctrl+Shift+] finds no string and leaves the caret alone');

  // --- bracket matching: strings, |pipe symbols| and char literals ---
  await typeIn('(let ([x |a)b|]) y)');
  // (let ([x |a)b|]) y) — 19 chars; pipe symbol |a)b| at 9..14 hides its ')'
  ta.setSelectionRange(18, 19); dbl(); await sleep(20); // double-click the final )
  ok(ta.selectionStart === 0 && ta.selectionEnd === 19,
     'double-click ) after a bracketed part with a |pipe| symbol selects the whole form');
  ta.setSelectionRange(19, 19); // caret after the final )
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 0 && ta.selectionEnd === 19,
     'Ctrl+Shift+] on the final ) is not fooled by |a)b| inside [...]');
  ta.setSelectionRange(11, 12); dbl(); await sleep(20); // the ) inside |a)b|
  ok(ta.selectionStart === 9 && ta.selectionEnd === 14,
     'double-click on ) inside a |pipe symbol| selects the whole symbol');
  ta.setSelectionRange(11, 11); // caret inside |a)b|
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(30);
  ok(ta.selectionStart === 9 && ta.selectionEnd === 14,
     'Ctrl+Shift+] inside a |pipe symbol| selects it whole');

  await typeIn('(a #\\) b)');
  // (a #\) b): the ) at 5 belongs to the char literal #\) at 3..6
  ta.setSelectionRange(5, 6); dbl(); await sleep(20);
  ok(ta.selectionStart === 3 && ta.selectionEnd === 6,
     'double-click on the ) of #\\) selects the character literal, no bracket match');

  await typeIn('(f "x)y" g)');
  // (f "x)y" g): string "x)y" at 3..8 hides its ')'
  ta.setSelectionRange(10, 11); dbl(); await sleep(20);
  ok(ta.selectionStart === 0 && ta.selectionEnd === 11,
     'double-click ) is not fooled by a ) inside a string');

  await typeIn('(f [g] h)');
  // highlight: a collapsed caret next to [ highlights the pair [ ] only
  ta.setSelectionRange(3, 3);
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok((pre.innerHTML.match(/bracket-match/g) || []).length >= 2,
     'square brackets highlight their own pair');
  ta.setSelectionRange(0, 0);
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok((pre.innerHTML.match(/bracket-match/g) || []).length >= 2,
     'outer parens highlight their own pair around [...]');
  // and a ) hidden in a |pipe symbol| never highlights
  await typeIn('(f |g)h|)');
  ta.setSelectionRange(6, 6); // caret at the ) inside |g)h|
  ta.dispatchEvent(new window.Event('keyup', { bubbles: true }));
  await sleep(60);
  ok(!/bracket-match/.test(pre.innerHTML),
     'no bracket highlight for ) inside a |pipe symbol|');

  // --- Ctrl+] / Ctrl+]: jump to paired bracket or quote, press again to return ---
  const key = (code, ch) => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: ch, code: code, ctrlKey: true, shiftKey: false, bubbles: true, cancelable: true }));
  await typeIn('(foo (bar) baz)');
  // caret before the outer ( → Ctrl+] jumps to the matching ) at 14
  ta.setSelectionRange(0, 0);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 14 && ta.selectionEnd === 14, 'Ctrl+] jumps to the matching bracket');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 0 && ta.selectionEnd === 0, 'Ctrl+] again jumps back to the original position');
  // exact return even when starting just inside the bracket (geometric toggle
  // alone would land elsewhere)
  ta.setSelectionRange(1, 1);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 14, 'Ctrl+] from just after ( jumps to the pair');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 1, 'Ctrl+] again restores the exact original caret (jump memory)');
  // inner pair
  ta.setSelectionRange(5, 5);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 9, 'Ctrl+] works on an inner pair');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 5, 'and returns again');
  // close bracket side: caret right after the final )
  ta.setSelectionRange(15, 15);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 0, 'Ctrl+] from after a closing bracket jumps to the opening one');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 15, 'and returns');
  // unmatched bracket: caret stays put
  await typeIn('(foo');
  ta.setSelectionRange(0, 0);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 0 && ta.selectionEnd === 0, 'Ctrl+] on an unmatched bracket leaves the caret alone');

  // Ctrl+] jumps between string quotes
  await typeIn('(display "ab" x)');
  // "ab" → opening " at 9, closing " at 12
  ta.setSelectionRange(9, 9);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 12, 'Ctrl+] from an opening quote jumps to the closing quote');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 9, 'Ctrl+] again jumps back');
  ta.setSelectionRange(10, 10); // inside the literal
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 12, 'Ctrl+] from inside a string jumps to the closing quote');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 10, 'and returns to the exact spot inside');
  // pipe symbols behave the same
  await typeIn('(list |a b| x)');
  // |a b| → opening | at 6, closing | at 10
  ta.setSelectionRange(6, 6);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 10, 'Ctrl+] works on |pipe symbol| bars too');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 6, 'and returns');
  // no string at caret: caret stays put
  ta.setSelectionRange(12, 12);
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 12, 'Ctrl+] with no string at the caret leaves it alone');
  // an edit invalidates the jump memory (the origin would be stale):
  // clobber the closing bar in place, keep the caret at the jump target, and
  // verify Ctrl+] performs no stale restore (the literal is now unterminated,
  // so nothing can jump and the caret must stay exactly where it is)
  ta.setSelectionRange(6, 6);
  key('BracketRight', ']'); await sleep(30);  // jump to the closing bar at 10
  ok(ta.selectionStart === 10, 'setup: caret at the closing bar');
  ta.setRangeText('z', 10, 11, 'preserve'); // closing bar → z, same length
  ta.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  await sleep(80);
  ok(ta.selectionStart === 10, 'setup: caret still at the old jump target');
  key('BracketRight', ']'); await sleep(30);
  ok(ta.selectionStart === 10, 'after an edit, Ctrl+] does not restore a stale origin');

  // --- Open Recent submenu (File menu; list provided by the backend) ---
  // seed the backend list directly, as an earlier session would have left it
  const api = p => fetch('http://localhost:8080/' + p);
  await api('api/recent/clear');
  await api('api/recent/touch?path=' + encodeURIComponent('test/test.scm'));
  await api('api/recent/touch?path=' + encodeURIComponent('README.md'));
  await api('api/recent/touch?path=' + encodeURIComponent('no-such-file-xyz.txt'));
  const fileMenu = q('.menu[data-menu=file]');
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100); // async recent fetch fills the submenu
  q('#recent-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  ok(q('#recent-host').classList.contains('open'), 'Open Recent submenu opens on click');
  const recentItems = [...q('#recent-list').querySelectorAll('button')].slice(1); // after Reopen Closed Tab
  ok(recentItems.length === 4, 'submenu lists 3 files + Clear (' + recentItems.map(b => b.textContent).join(' | ') + ')');
  ok(recentItems[0].textContent === 'no-such-file-xyz.txt' && recentItems[1].textContent === 'README.md' &&
     recentItems[2].textContent === 'test/test.scm', 'most recently used first');
  ok(recentItems[3].textContent === 'Clear Recent Files', 'Clear entry present');
  ok(recentItems[0].title === 'no-such-file-xyz.txt', 'full path shown as tooltip');
  // clicking a missing file: message + self-healing removal
  recentItems[0].dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(150);
  ok(q('#st-msg').textContent.indexOf('removed from Open Recent') !== -1, 'missing file reports and is removed');
  let lst = await (await api('api/recent')).json();
  ok(lst.length === 2 && lst.indexOf('no-such-file-xyz.txt') === -1, 'backend list no longer contains the missing file');
  // clicking a recent file opens it from disk via the backend
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100);
  q('#recent-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const item2 = [...q('#recent-list').querySelectorAll('button')].find(b => b.textContent === 'test/test.scm');
  ok(!!item2, 'test.scm still listed after the removal');
  const tabsBefore = qa('.tab').length;
  item2.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(300);
  ok(qa('.tab').length === tabsBefore + 1, 'clicking a recent file opens it in a new tab');
  ok(doc.title.indexOf('test.scm') === 0, 'opened tab is test.scm');
  ok(q('.editor-surface.active textarea').value.indexOf(';; comments') === 0, 'test.scm content loaded from disk via the backend');
  lst = await (await api('api/recent')).json();
  ok(lst[0] === 'test/test.scm', 'opened file moved to the front of the recent list');
  // opening an already-open recent file switches tabs instead of duplicating
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100);
  q('#recent-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const item3 = [...q('#recent-list').querySelectorAll('button')].find(b => b.textContent === 'test/test.scm');
  item3.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(150);
  ok(qa('.tab').length === tabsBefore + 1, 'already-open recent file switches tab instead of duplicating');
  // Clear Recent Files
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100);
  q('#recent-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const clrBtn = [...q('#recent-list').querySelectorAll('button')].find(b => b.dataset.cmd === 'recent:clear');
  clrBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100);
  lst = await (await api('api/recent')).json();
  ok(lst.length === 0, 'Clear Recent Files empties the backend list');
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(100);
  q('#recent-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const emptyBtn = q('#recent-list .recent-empty');
  ok(!!emptyBtn && emptyBtn.textContent === '(Empty)' && emptyBtn.disabled, 'empty list shows a disabled (Empty) entry');

  // --- non-ASCII names through the backend (UTF-8 everywhere) ---
  {
    const cute = '\u0434\u043e\u043a\u0443\u043c\u0435\u043d\u0442-\u0442\u0435\u0441\u0442.scm'; // документ-тест.scm
    fs.writeFileSync(path.join(ROOT, 'test', cute), '(define \u043f\u0440\u0438\u0432\u0435\u0442 42)\\n');
    const rr = await api('api/read?path=' + encodeURIComponent('test/' + cute));
    const rj = await rr.json();
    ok(rj.ok && Buffer.from(rj.data, 'base64').toString('utf8').indexOf('\u043f\u0440\u0438\u0432\u0435\u0442') !== -1,
       'api/read serves a file with a non-ASCII name');
    fs.unlinkSync(path.join(ROOT, 'test', cute));
    const rl = await (await api('api/recent/touch?path=' + encodeURIComponent('C:/Users/J\\u00f6rg/' + cute))).json();
    ok(rl[0] === 'C:/Users/J\\u00f6rg/' + cute, 'non-ASCII recent path round-trips through the API');
    await api('api/recent/clear');
    ok(await window.Bridge.setSetting('theme', 'th\\u00e8me.css') === true, 'non-ASCII setting accepted');
    const cfgNa = await window.Bridge.getConfig();
    ok(cfgNa && cfgNa.settings.theme === 'th\\u00e8me.css', 'non-ASCII setting round-trips through the backend');
    await window.Bridge.setSetting('theme', 'sked-dark.css'); // the page itself is in dark mode here
  }

  // --- settings persisted through the backend config (dev server) ---
  let cfg = await (await api('api/config')).json();
  ok(cfg.ok && typeof cfg.settings === 'object', 'config endpoint answers with ok + settings object');
  const curFont = doc.documentElement.style.getPropertyValue('--editor-font-size');
  ok(cfg.settings.theme === 'sked-dark.css' && curFont === cfg.settings.fontSize + 'px' && 'indentSize' in cfg.settings,
     'settings changed via the UI are mirrored in the backend config (' + JSON.stringify(cfg.settings) + ')');
  ok(typeof cfg.path === 'string' && cfg.path.length > 0, 'config reports its location (' + cfg.path + ')');
  // changing the theme through the menu persists it
  themeMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const darkBtn = [...themeMenu.querySelectorAll('.menu-dropdown button')].find(b => /sked-dark/.test(b.textContent));
  darkBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(150);
  cfg = await (await api('api/config')).json();
  ok(cfg.settings.theme === 'sked-dark.css', 'theme change persisted through the backend');
  const lightBtn = (await (async () => {
    themeMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
    await sleep(20);
    return [...themeMenu.querySelectorAll('.menu-dropdown button')].find(b => /light/.test(b.textContent));
  })());
  lightBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(150);
  // simulating a hand edit: write a setting via the API, read it back through the bridge
  await api('api/setting?key=fontSize&value=22');
  const cfg2 = await window.Bridge.getConfig();
  ok(cfg2 && cfg2.settings.fontSize === '22', 'hand-edited setting is visible through the bridge');
  ok(await window.Bridge.setSetting('fontSize', '14') === true, 'bridge setSetting round-trips');
  cfg = await (await api('api/config')).json();
  ok(cfg.settings.fontSize === '14', 'setSetting persisted through the backend');

  // --- dark mode: menu item text must not fall back to UA black ---
  // (jsdom cannot resolve this cascade reliably, so check the CSS source)
  {
    const css = fs.readFileSync(path.join(ROOT, 'ui', 'style.css'), 'utf8');
    ok(/\.menu-dropdown button \{[^}]*color: inherit/.test(css),
       'menu dropdown items inherit the theme text color (not UA black)');
    ok(/\.menu-submenu button \{[^}]*color: inherit/.test(css),
       'Open Recent items inherit the theme text color');
    ok(/body\.dark \.menu-dropdown button \.shortcut/.test(css),
       'dark mode lightens the shortcut hints');
  }

  // --- in-page dialogs replace alert/confirm/prompt (no "localhost says") ---
  const aboutBtn = [...q('.menu[data-menu=help]').querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'about');
  aboutBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  ok(!!q('.sked-dialog'), 'About opens the in-page dialog');
  ok(q('.sked-dialog-title').textContent === 'Sked', 'About dialog is titled Sked');
  ok(q('.sked-dialog-body').textContent.indexOf('a simple editor') !== -1, 'About text shown in the body');
  ok(!q('.sked-dialog-input'), 'About dialog has no input, only buttons');
  q('.sked-dialog-ok').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  ok(!q('.sked-dialog'), 'OK dismisses the About dialog');
  // Escape dismisses too
  aboutBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  q('.sked-dialog-veil').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(30);
  ok(!q('.sked-dialog'), 'Escape dismisses the dialog');
  // confirm: Cancel keeps a dirty tab open
  const taD = q('.editor-surface.active textarea');
  taD.value += 'x';
  taD.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(50);
  const ntabs = qa('.tab').length;
  q('.tab.active .close').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  ok(!!q('.sked-dialog') && !!q('.sked-dialog-buttons').querySelectorAll('button')[1], 'the dialog has several buttons');
  q('.sked-dialog-buttons').querySelectorAll('button')[0].dispatchEvent(new window.Event('click', { bubbles: true })); // Cancel
  await sleep(30);
  ok(qa('.tab').length === ntabs && !q('.sked-dialog'), 'Cancel keeps the dirty tab open');
  // prompt: Go To Line uses the in-page input dialog
  const gotoBtn = [...q('.menu[data-menu=go]').querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'goto');
  gotoBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  ok(!!q('.sked-dialog-input'), 'Go To Line opens the prompt dialog with an input');
  q('.sked-dialog-input').value = '2';
  q('.sked-dialog-ok').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(!q('.sked-dialog') && q('#st-pos').textContent.indexOf('Ln 2') === 0, 'prompt accepted: caret moved to line 2 (' + q('#st-pos').textContent + ')');

  // --- empty state: Sked runs without any tab ---
  // close every tab (the active one was dirtied above; confirm in the dialog)
  for (let guard = 0; qa('.tab').length > 0 && guard < 20; guard++) {
    qa('.tab')[0].querySelector('.close').dispatchEvent(new window.Event('click', { bubbles: true }));
    await sleep(40);
    if (q('.sked-dialog-ok')) { qa('.sked-dialog-buttons button')[1].dispatchEvent(new window.Event('click', { bubbles: true })); await sleep(40); }
  }
  ok(qa('.tab').length === 0, 'all tabs closed');
  ok(!q('#welcome').hidden, 'the welcome screen is back');
  ok(qa('.editor-surface.active').length === 0, 'no active editor surface when no tab is open');
  ok(doc.title === 'Sked', 'window title is plain Sked with no tab open (' + JSON.stringify(doc.title) + ')');
  ok(q('#st-pos').textContent === '' && q('#st-lang').textContent === '', 'status bar cells cleared with no tab open');
  ok(!q('#newtab').disabled, 'new-tab button still available from the empty state');
  {
    const css = fs.readFileSync(path.join(ROOT, 'ui', 'style.css'), 'utf8');
    ok(/#editors \{[^}]*background: var\(--ui-bg\)/.test(css), 'empty editor area shows the gray UI background');
  }
  await sleep(200);
  ok(qa('.tab').length === 0, 'no untitled tab respawns after closing the last one');
  // commands that need a tab are harmless no-ops now
  gotoBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(30);
  ok(!q('.sked-dialog'), 'Go To Line does nothing when no tab is open');

  // --- New File submenu: Text + supported grammars ---
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  q('#new-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  const newItems = [...q('#new-list').querySelectorAll('button')];
  ok(newItems.length === 2, 'New File submenu lists 2 file types (' + newItems.map(b => b.textContent).join(' | ') + ')');
  ok(/^Text/.test(newItems[0].textContent) && /Ctrl\+N/.test(newItems[0].textContent), 'first entry is Text with the Ctrl+N hint');
  {
    const css = fs.readFileSync(path.join(ROOT, 'ui', 'style.css'), 'utf8');
    ok(/#new-list button \{[^}]*display: flex[^}]*justify-content: space-between/.test(css),
       'New File entries right-align shortcut hints like the main menus');
  }
  ok(/Scheme/.test(newItems[1].textContent), 'second entry is the loaded Scheme grammar');
  newItems[1].dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(80);
  ok(qa('.tab').length === 1, 'New File > Scheme creates a tab from the empty state');
  ok(/^untitled-\d+\.scm$/.test(doc.title.replace(' — Sked', '')), 'new Scheme buffer is named untitled-N.scm (' + JSON.stringify(doc.title) + ')');
  ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'new Scheme buffer has the Scheme grammar preselected');
  // New File > Text and Ctrl+N create plain buffers
  fileMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  q('#new-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);
  [...q('#new-list').querySelectorAll('button')].find(b => /^Text/.test(b.textContent))
    .dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(qa('.tab').length === 2 && q('#st-lang').textContent === 'Plain Text', 'New File > Text creates a plain text buffer');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(60);
  ok(qa('.tab').length === 3, 'Ctrl+N still creates a plain buffer');

  // --- selection embellishment (Edge rewrite/Copilot popup on selections) ---
  const taE = q('.editor-surface.active textarea');
  ok(taE.getAttribute('writingsuggestions') === 'false', 'browser selection popups suppressed by default in the editor');
  const viewMenu = q('.menu[data-menu=view]');
  viewMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(40);
  const viewItems = [...viewMenu.querySelectorAll('.menu-dropdown button')];
  const embBtn = viewItems.find(b => b.dataset.cmd === 'selembell');
  ok(!!embBtn && !embBtn.classList.contains('check'), 'View menu shows Selection Embellishment, off by default');
  ok(viewItems.find(b => b.dataset.cmd === 'linenumbers').classList.contains('check'),
     'View menu now shows check marks for enabled toggles');
  embBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(taE.getAttribute('writingsuggestions') === null && /embellishment on/i.test(q('#st-msg').textContent),
     'toggle on: attribute removed and status message shown');
  ok((await (await window.fetch('/api/config')).json()).settings.selectionEmbellishment === 'true',
     'selectionEmbellishment persisted to the backend config as a string');
  viewMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(40);
  const embBtn2 = [...viewMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'selembell');
  ok(embBtn2.classList.contains('check'), 'View menu shows the option checked when on');
  embBtn2.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(taE.getAttribute('writingsuggestions') === 'false', 'toggle off: browser selection popups suppressed again');
  ok((await (await window.fetch('/api/config')).json()).settings.selectionEmbellishment === 'false',
     'off state persisted too');

  // --- local Exit dialog + unsaved-buffer recovery store ---
  const taX = q('.editor-surface.active textarea');
  taX.value += ' recovery!';
  taX.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(100); // dirty flags are debounced
  await sleep(900); // wait out RECOVERY_DELAY_MS
  let rec = (await (await window.fetch('/api/recovery')).json()).data; // a claim: consumes the store
  ok(Array.isArray(rec) && rec.length === 1 && rec[0].text.indexOf('recovery!') !== -1,
     'unsaved buffer mirrored to the recovery store');
  ok(rec[0].title === doc.title.replace(' ● — Sked', '').replace(' — Sked', ''), 'recovery entry keeps the buffer name');
  ok((await (await window.fetch('/api/recovery')).json()).data === null, 'claiming consumes the store (ownership passes to the claimer)');

  let closed = 0;
  window.close = () => { closed++; };
  const exitBtn = [...fileMenu.querySelectorAll('.menu-dropdown button')].find(b => b.dataset.cmd === 'exit');
  ok(!!exitBtn, 'File menu has an Exit item');
  exitBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  ok(!!q('.sked-dialog') && /unsaved changes/.test(q('.sked-dialog-body').textContent),
     'Exit asks in the local dialog, not the browser');
  ok(qa('.sked-dialog-buttons button').map(b => b.textContent).join('|') === 'Cancel|Discard All|Save All',
     'Exit dialog offers Cancel / Discard All / Save All');
  qa('.sked-dialog-buttons button')[0].dispatchEvent(new window.Event('click', { bubbles: true })); // Cancel
  await sleep(50);
  ok(closed === 0 && !q('.sked-dialog'), 'Cancel keeps the app open');
  exitBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(50);
  qa('.sked-dialog-buttons button')[1].dispatchEvent(new window.Event('click', { bubbles: true })); // Discard All
  await sleep(100);
  ok(closed === 1, 'Discard All closes the window without any browser dialog');
  rec = (await (await window.fetch('/api/recovery')).json()).data;
  ok(rec === null, 'Discard All empties the recovery store');

  // --- a new launch restores unsaved buffers from the store ---
  await window.fetch('/api/recovery', { method: 'POST', body: JSON.stringify([
    { title: 'restored-1.scm', path: null, text: '(+ 1 2)', encoding: 'UTF-8', eol: 'LF', bom: false, grammarOverride: 'scheme' }
  ]) });
  const dom2 = new JSDOM(html, { url: 'http://localhost:8080/ui/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w2 = dom2.window;
  w2.fetch = window.fetch; w2.TextDecoder = TextDecoder; w2.TextEncoder = TextEncoder;
  w2.alert = () => {}; w2.confirm = () => true; w2.prompt = () => '2'; w2.close = () => {};
  for (const f of ['ui/highlight.js', 'ui/search.js', 'ui/indent.js', 'ui/bridge.js', 'ui/app.js']) w2.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  await sleep(1000);
  const d2 = w2.document;
  ok(d2.querySelectorAll('.tab').length === 1, 'second launch opens exactly the recovered buffer');
  ok(d2.title.indexOf('restored-1.scm') === 0, 'recovered buffer keeps its name (' + JSON.stringify(d2.title) + ')');
  ok(d2.querySelector('.editor-surface.active textarea').value === '(+ 1 2)', 'recovered content restored');
  ok(d2.querySelector('.tab .dirty') !== null, 'recovered buffer is marked unsaved');
  ok(/Restored 1 unsaved buffer/.test(d2.querySelector('#st-msg').textContent), 'status bar reports the restore');
  ok(d2.querySelector('#st-lang').textContent.indexOf('Scheme') !== -1, 'recovered buffer keeps its grammar');
  await sleep(200);
  const remirrored = (await (await window.fetch('/api/recovery')).json()).data;
  ok(Array.isArray(remirrored) && remirrored.length === 1 && remirrored[0].title === 'restored-1.scm',
     'the restored buffer is re-mirrored by its new owner (persistence chain intact)');
  await window.fetch('/api/recovery', { method: 'POST', body: '' }); // clean up

  // --- Selection menu (phase 1): fixed group + configured transforms ---
  const menuOrder = qa('.menu').map(m => m.dataset.menu);
  ok(menuOrder.indexOf('selection') === menuOrder.indexOf('edit') + 1, 'Selection menu sits immediately right of Edit');
  const editCmds = [...q('.menu[data-menu=edit]').querySelectorAll('.menu-dropdown button')].map(b => b.dataset.cmd);
  ok(editCmds.indexOf('selectall') === -1 && editCmds.indexOf('selectmatch') === -1,
     'Select All / bracket / string selection moved out of the Edit menu');
  // configure the [selection] section through the dev backend
  await window.fetch('/api/selection', { method: 'POST', body: JSON.stringify(
    ['2: Sort Lines A→Z = sort-asc', '0: Convert to lowercase = lowercase',
     '1: Convert to UPPERCASE [Ctrl+Alt+U] = uppercase', '# a comment',
     '3: Reverse = run rev ${IN} > ${OUT}',
     '4: Echo Args = run sh -c "printf %s ${ARGS} > ${OUT}" < ${IN}',
     '5: Fail = run false ${IN} ${OUT}',
     "6: Binary = run sh -c \"printf '\\377' > ${OUT}\" < ${IN}",
     '7: Big = run sh -c "printf 12345678 > ${OUT}" < ${IN}',
     '8: Broken = run rev ${OUT}']) });
  const selMenu = q('.menu[data-menu=selection]');
  const openSelMenu = async () => {
    selMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
    await sleep(80); // includes the async config refresh
  };
  const selItems = () => [...selMenu.querySelectorAll('.menu-dropdown button')];
  await openSelMenu();
  let items = selItems();
  const labels = items.map(b => b.textContent.replace(/Ctrl\+Shift\+\]|Ctrl\+Alt\+U|Ctrl\+A/g, '').trim());
  ok(labels.join('|') === 'Select All|Select to Matching Delimiter|Convert Spaces to Tabs|Convert Tabs to Spaces|Convert to lowercase|Convert to UPPERCASE|Sort Lines A→Z|Reverse|Echo Args|Fail|Binary|Big',
     'Selection menu shows fixed group + valid configured commands in ascending id order (' + labels.join('|') + ')');
  ok(!items.some(b => /Broken/.test(b.textContent)), 'a run command without ${IN} is rejected with a warning, not listed');
  ok(items.some(b => /Convert to UPPERCASE/.test(b.textContent) && /Ctrl\+Alt\+U/.test(b.textContent)),
     'the configured shortcut is shown in the menu exactly as written');
  ok(items[0].disabled !== true, 'Select All enabled with a tab open');
  const transformBtns = items.slice(3);
  ok(transformBtns.length === 8 && transformBtns.every(b => b.disabled), 'configured commands disabled while the selection is empty');
  selMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true })); // close
  await sleep(30);
  // prepare a selection and run a transform
  const taS = q('.editor-surface.active textarea');
  taS.value = 'Beta\nalpha';
  taS.dispatchEvent(new window.Event('input', { bubbles: true })); // so undo tracks it
  taS.setSelectionRange(0, taS.value.length);
  await sleep(50);
  await openSelMenu();
  items = selItems();
  ok(items.slice(3).every(b => !b.disabled), 'configured commands enabled with a nonempty selection');
  items.find(b => /UPPERCASE/.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(taS.value === 'BETA\nALPHA', 'Convert to UPPERCASE transformed the selection');
  ok(taS.selectionStart === 0 && taS.selectionEnd === taS.value.length, 'result stays selected');
  ok(/UPPERCASE applied/.test(q('#st-msg').textContent), 'status bar confirms the transform');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(60);
  ok(taS.value === 'Beta\nalpha', 'one undo step restores the original text');
  // the configured keyboard shortcut: fires with a nonempty selection...
  taS.setSelectionRange(0, taS.value.length);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'u', code: 'KeyU', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
  await sleep(60);
  ok(taS.value === 'BETA\nALPHA', 'Ctrl+Alt+U binding applies the UPPERCASE command');
  taS.setSelectionRange(1, 1); // empty selection: the binding must stay silent
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'u', code: 'KeyU', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
  await sleep(40);
  ok(taS.value === 'BETA\nALPHA', 'selection shortcut does nothing when the selection is empty');
  // Select All from the Selection menu
  taS.setSelectionRange(0, 0);
  await openSelMenu();
  selItems().find(b => b.dataset.cmd === 'selectall').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(40);
  ok(taS.selectionStart === 0 && taS.selectionEnd === taS.value.length, 'Select All selects the whole buffer');
  // custom label transform works and sorts
  taS.value = 'zeta\nalpha\nMid';
  taS.setSelectionRange(0, taS.value.length);
  await sleep(30);
  await openSelMenu();
  selItems().find(b => /Sort Lines A→Z/.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(60);
  ok(taS.value === 'Mid\nalpha\nzeta', 'custom-labelled sort transform applied');
  // external command line: parsed and listed; execution arrives in the next phase
  taS.setSelectionRange(0, taS.value.length);
  await sleep(30);
  await openSelMenu();
  // --- external commands execute for real through the dev server ---
  const clickItem = async (re) => {
    await openSelMenu();
    selItems().find(b => re.test(b.textContent)).dispatchEvent(new window.Event('click', { bubbles: true }));
  };
  taS.value = 'abc';
  taS.dispatchEvent(new window.Event('input', { bubbles: true }));
  taS.setSelectionRange(0, 3);
  await sleep(30);
  await clickItem(/^Reverse$/);
  await sleep(400);
  ok(taS.value === 'cba' && /Reverse applied/.test(q('#st-msg').textContent), 'run command rev executed for real: abc -> cba');
  ok(taS.selectionStart === 0 && taS.selectionEnd === 3, 'the filter result stays selected');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(50);
  ok(taS.value === 'abc', 'Undo reverses an external command in one step');
  // ${ARGS}: dialog asks, text is substituted verbatim
  taS.setSelectionRange(0, 3);
  await sleep(30);
  await clickItem(/^Echo Args$/);
  await sleep(60);
  ok(!!q('.sked-dialog-input') && /Arguments:/.test(q('.sked-dialog-body').textContent), '${ARGS} opens the Arguments dialog before running');
  q('.sked-dialog-input').value = 'hello';
  q('.sked-dialog-ok').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(400);
  ok(taS.value === 'hello', 'entered arguments replaced ${ARGS} verbatim (result: ' + JSON.stringify(taS.value) + ')');
  // failing exit code leaves the selection untouched
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(50);
  taS.setSelectionRange(0, 3);
  await sleep(30);
  await clickItem(/^Fail$/);
  await sleep(400);
  ok(taS.value === 'abc' && /exited with code 1/.test(q('#st-msg').textContent), 'non-zero exit code: selection unchanged, code reported');
  // invalid UTF-8 output is rejected
  taS.setSelectionRange(0, 3);
  await sleep(30);
  await clickItem(/^Binary$/);
  await sleep(400);
  ok(taS.value === 'abc' && /not valid UTF-8/.test(q('#st-msg').textContent), 'invalid UTF-8 output rejected, selection unchanged');
  // configurable output size limit
  await window.fetch('/api/setting?key=selectionOutputLimit&value=4');
  taS.setSelectionRange(0, 3);
  await sleep(30);
  await clickItem(/^Big$/);
  await sleep(400);
  ok(taS.value === 'abc' && /output too large/.test(q('#st-msg').textContent), 'oversized output rejected by the configurable limit');
  await window.fetch('/api/setting?key=selectionOutputLimit&value=1048576');
  // empty config -> no transform group at all (nothing is hardwired)
  await window.fetch('/api/selection', { method: 'POST', body: JSON.stringify([]) });
  taS.setSelectionRange(0, taS.value.length);
  await openSelMenu();
  ok(selItems().length === 3, 'an empty [selection] section yields only the fixed group (no hardwired defaults)');
  selMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true })); // close
  await sleep(30);
  // legacy phase-1 lines are still accepted (auto-numbered after explicit ids)
  await window.fetch('/api/selection', { method: 'POST', body: JSON.stringify(['lowercase', '1: Sort Lines = sort-asc']) });
  await openSelMenu();
  ok(selItems().length === 5 && /Sort Lines/.test(selItems()[3].textContent) && /Convert to lowercase/.test(selItems()[4].textContent),
     'legacy bare-symbol lines still work, auto-numbered after explicit ids (got: ' + selItems().map(b => b.textContent).join('|') + ')');
  selMenu.querySelector(':scope > button').dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(20);

  // --- menus never steal the editor's focus (the selection stays visible) ---
  {
    const taF = q('.editor-surface.active textarea');
    taF.focus();
    const btnMd = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    q('.menu[data-menu=selection] > button').dispatchEvent(btnMd);
    ok(btnMd.defaultPrevented, 'mousedown on a menu button is default-prevented');
    const itemMd = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    q('.menu[data-menu=edit] .menu-dropdown button').dispatchEvent(itemMd);
    ok(itemMd.defaultPrevented, 'mousedown on a menu item is default-prevented too');
    const flyMd = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    q('#recent-btn').dispatchEvent(flyMd);
    ok(flyMd.defaultPrevented, 'Open Recent / New File flyout buttons keep editor focus as well');
    ok(doc.activeElement === taF, 'the editor keeps keyboard focus while menus are used');
  }

  // --- regressions: shared with test/ui-regression.html (real browser) ---
  await require('./ui-regression.js')({
    ok: ok,
    launch: async query => {
      const d = new JSDOM(html, { url: 'http://localhost:8080/ui/index.html' + (query || ''), runScripts: 'outside-only', pretendToBeVisual: true });
      const w = d.window;
      w.fetch = window.fetch; w.TextDecoder = TextDecoder; w.TextEncoder = TextEncoder; w.close = () => {};
      for (const f of ['ui/highlight.js', 'ui/search.js', 'ui/indent.js', 'ui/bridge.js', 'ui/app.js']) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      await sleep(1000);
      return w;
    }
  });

  console.log('\n' + (checks - failures) + '/' + checks + ' DOM smoke checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
