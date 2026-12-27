/* preview-test.js — Node tests for the parts of ui/preview.js without a DOM
 * Usage: node test/preview-test.js
 * Exits non-zero on failure. */
'use strict';
const path = require('path');
const root = path.join(__dirname, '..');
const P = require(path.join(root, 'ui', 'preview.js'));
const { Registry } = require(path.join(root, 'ui', 'highlight.js'));
const fs = require('fs');

let checks = 0, failures = 0;
function eq(desc, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': got ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)));
}

// ---- Markdown ----
const registry = new Registry();
registry.loadJson(JSON.parse(fs.readFileSync(path.join(root, 'grammars', 'python.json'), 'utf8')));
const md = P.createRenderer(require(path.join(root, 'vendor', 'markdown-it', 'markdown-it.min.js')),
  (code, lang) => { const g = registry.byName(lang); return g ? g.renderHtml(code) : ''; });
const lined = s => md.render(s).trim().replace(/\n/g, '');
const html = s => lined(s).replace(/ data-sked-line="\d+"/g, '');
eq('lines', lined('# a\n\nb\nc\n\n- d\n- e'), '<h1 id="a" data-sked-line="0">a</h1><p data-sked-line="2">bc</p><ul data-sked-line="5"><li data-sked-line="5">d</li><li data-sked-line="6">e</li></ul>');
eq('task list', html('- [ ] a\n- [x] b\n- [y] c'), '<ul><li class="task"><input type="checkbox" disabled> a</li><li class="task"><input type="checkbox" disabled checked> b</li><li>[y] c</li></ul>');
eq('alert', html('> [!NOTE]\n> a *b*'), '<div class="alert note"><p class="alert-title">Note</p><p>a <em>b</em></p></div>');
eq('no alert', html('> [!OTHER]\n> a'), '<blockquote><p>[!OTHER]a</p></blockquote>');
eq('nor inside of something', html('- > [!TIP]\n  > a'), '<ul><li><blockquote><p>[!TIP]a</p></blockquote></li></ul>');
eq('an alert before a paragraph', html('> [!TIP]\n>\n> a'), '<div class="alert tip"><p class="alert-title">Tip</p><p>a</p></div>');
eq('strikethrough', html('~a *b*~ ~~c~~ ~ d ~ e~f'), '<p><s>a <em>b</em></s> <s>c</s> ~ d ~ e~f</p>');
eq('table', /<th style="text-align:right">a<\/th>.*<td style="text-align:right">1<\/td>/.test(html('| a |\n|--:|\n| 1 |')), true);
eq('links', html('www.a.org, https://b.org/x. readme.md a@b.org'),
  '<p><a href="http://www.a.org">www.a.org</a>, <a href="https://b.org/x">https://b.org/x</a>. readme.md <a href="mailto:a@b.org">a@b.org</a></p>');
eq('no javascript:', html('[a](javascript:b)'), '<p>[a](javascript:b)</p>');
eq('names of headings', (md.render('# A `b` c, d!\n# Ünï 2\n# A b c d').match(/id="[^"]*"/g)), ['id="a-b-c-d"', 'id="ünï-2"', 'id="a-b-c-d-1"']);
eq('footnotes', html('a[^x] b[^1] c[^x] [^none]\n\n[^1]: one\n[^x]: ex\n\n    more\n\n[^z]: unused\n\nend'),
  '<p>a<sup><a href="#fn-1" id="fnref-1">1</a></sup> b<sup><a href="#fn-2" id="fnref-2">2</a></sup> c<sup><a href="#fn-1" id="fnref-1-1">1</a></sup> [^none]</p><p>end</p>' +
  '<section class="footnotes"><ol><li id="fn-1"><p>ex</p><p>more <a href="#fnref-1">\u21A9\uFE0E</a></p></li><li id="fn-2"><p>one <a href="#fnref-2">\u21A9\uFE0E</a></p></li></ol></section>');
eq('code in the colors of its language', html('```python\ndef a\n```'), '<pre class="fenced"><code>' + registry.byName('python').renderHtml('def a\n').replace('\n', '') + '</code></pre>');
eq('or plain', html('```nolanguage x\n<a>\n```\n\n    b'), '<pre class="fenced"><code>&lt;a&gt;</code></pre><pre><code>b</code></pre>');
eq('front matter', lined('---\na: 1\n---\nb'), '<pre class="front" data-sked-line="0"><code>a: 1</code></pre><p data-sked-line="3">b</p>');
eq('only at the start', html('a\n\n---\nb: 1\n\n---'), '<p>a</p><hr><p>b: 1</p><hr>');
eq('tags GitHub does not allow', html('<b>x</b> <script>y</script> <TITLE >'), '<p><b>x</b> &lt;script>y&lt;/script> &lt;TITLE ></p>');

// ---- HTML ----
eq('lines of tags', P.markLines('<p>a\n<b title="x\n>y"><br/>\n<!-- <i>\n--><script>\n"<u>"</script><i>').replace(/data-sked-line/g, 'L'),
  '<p L="0">a\n<b L="1" title="x\n>y"><br L="2"/>\n<!-- <i>\n--><script L="4">\n"<u>"</script><i L="5">');
eq('tags in attributes are none', P.markLines('<a title="a <script> b">\n<b>').replace(/data-sked-line/g, 'L'), '<a L="0" title="a <script> b">\n<b L="1">');
eq('no tags', P.markLines('a < b <3 </p> <!DOCTYPE html>'), 'a < b <3 </p> <!DOCTYPE html>');
{
  const t = Date.now();
  P.markLines('<a "'.repeat(20000));
  P.markLines('<script>'.repeat(20000));
  P.markLines('<a "x>"'.repeat(20000));
  P.markLines('<p>\n'.repeat(100000));
  eq('broken HTML takes no longer', Date.now() - t < 3000, true);
}

// ---- files ----
const at = (address, file) => { const r = P.resolve(address, file ? P.fileUrl(file) : ''); return r && (r.remote || r.path); };
const win = 'C:\\a b\\x#1\\page.md';
eq('next to the file', at('i/p%20q.png', win), 'C:\\a b\\x#1\\i\\p q.png');
eq('above it', at('../é.svg?v=1#x', win), 'C:\\a b\\é.svg');
eq('from the root', at('/i.png', win), 'C:\\i.png');
eq('with a full address', at('file:///D:/i.png', win), 'D:\\i.png');
eq('on Linux', [at('i.png', '/home/é/a.md'), at('/i.png', '/home/a.md')], ['/home/é/i.png', '/i.png']);
eq('without a root', at('b/i.png', 'a/x.md'), 'a/b/i.png');
eq('on a server', at('i.png', '\\\\srv\\share\\a.md'), '\\\\srv\\share\\i.png');
eq('but no other computer', ['file://evil/x/i.png', '\\\\evil\\x\\i.png', '/%5C%5Cevil/x/i.png', '%2F%2Fevil/i.png'].map(a => at(a, win)), [null, null, null, null]);
eq('only pictures, styles and fonts', ['a.exe', 'a', 'a.html', 'con.png', 'x/', 'data:image/png,x', 'javascript:x'].map(a => at(a, win)), [null, null, null, null, null, null, null]);
eq('the internet', [at('https://a.org/x', win), at('//a.org/x', ''), at('x.png', '')], ['https://a.org/x', 'https://a.org/x', null]);
eq('elements out of order do not count', P.rising([[1, 5], [2, 900], [3, 20], [3, 25], [4, 30], [6, 10], [7, 40]]), [[1, 5], [3, 20], [4, 30], [7, 40]]);
{
  const course = [[0, 0], [10, 0.5], [20, 0.6], [40, 1]];
  eq('from a line to its place', [0, 5, 10, 30, 40, 50].map(x => P.between(course, x, 0)), [0, 0.25, 0.5, 0.8, 1, 1]);
  eq('and back', [0, 0.25, 0.5, 0.8, 1].map(x => Math.round(P.between(course, x, 1))), [0, 5, 10, 30, 40]);
}
P.mapCss('@import "a.css"; b{c:url( \'d.png\' )} e{f:url(g.png) url(#h) url(gone)} @import url(i.css) print;', async u => u === 'gone' ? null : 'U:' + u).then(css => {
  eq('addresses in styles', css, '@import url("U:a.css"); b{c:url("U:d.png")} e{f:url("U:g.png") url(#h) url(gone)} @import url("U:i.css") print;');
  console.log('\n' + (checks - failures) + '/' + checks + ' preview checks passed');
  process.exit(failures ? 1 : 0);
});
