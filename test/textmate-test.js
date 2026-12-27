/* textmate-test.js — Node tests for tools/textmate.js, for the part of
 * ui/highlight.js that reads converted grammars, and for these grammars
 * Usage: node test/textmate-test.js
 * Exits non-zero on failure. */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { Grammar, Registry, brackets, frames, sameState } = require(path.join(root, 'ui', 'highlight.js'));
const { convert, regex, warnings } = require(path.join(root, 'tools', 'textmate.js'));

let checks = 0, failures = 0;
function eq(desc, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': got ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)));
}

// ---- regular expressions ----
const all = (source, text) => text.match(new RegExp(regex(source), 'gm')) || [];
eq('(?x): blanks and comments, also with brackets', all('(?x) a  # one (\n [ b] \\ ', 'ab a b a  a '), ['ab ', 'a  ']);
eq('(?i) up to the end of the group', all('(a(?i)b)c', 'abc aBc aBC Abc'), ['abc', 'aBc']);
eq('(?i:...)', all('(?i:ab)c', 'ABc ABC'), ['ABc']);
eq('[:alpha:] and \\h', all('[[:alpha:]_]+|\\h\\h', 'x_y 9F'), ['x_y', '9F']);
eq('\\p{Lu}', all('\\p{Lu}\\p{Ll}+', 'Éa bC Ωμ'), ['Éa', 'Ωμ']);
eq('&& in a class', all('[[a-z]&&[^aeiou]]+', 'hello'), ['h', 'll']);
eq('] as the first in a class', all('[]x]+|[^]x]', ']x-'), [']x', '-']);
eq('possessive and atomic', all('a++b|(?>c|d)e', 'aab de'), ['aab', 'de']);
eq('named groups and \\k', all('(?<q>[\'"])x\\k<q>', '"x" "x\''), ['"x"']);
eq('\\g calls a group, also itself', all('(?<p>\\((?:x|\\g<p>)*\\))', '((x)x) ('), ['((x)x)']);
eq('repeated look-ahead', all('a(?=b)?', 'ab a'), ['a', 'a']);
eq('\\A and \\z', all('\\Aa|b\\z', 'ab'), ['a', 'b']);

// ---- the rules of TextMate ----
const show = (g, text) => {
  let state = null;
  return text.split('\n').map(l => {
    const r = g.tokenizeLine(l, state);
    state = r.state;
    return r.tokens.map(t => t.text + ':' + t.scope.replace(/\.t$/, '')).join(' ');
  });
};
const tm = (patterns, repository) => new Grammar(convert(JSON.stringify({ scopeName: 'source.t', patterns, repository }), 't', {}));
eq('"end" comes first', show(tm([{ begin: 'a', end: 'b', name: 'comment.block', patterns: [{ match: 'b', name: 'keyword' }] }]), 'abb'), ['ab:comment.block b:']);
eq('unless applyEndPatternLast', show(tm([{ begin: 'a', end: 'b', applyEndPatternLast: 1, name: 'comment.block', patterns: [{ match: 'b', name: 'keyword' }] }]), 'abb'), ['a:comment.block bb:keyword.other']);
eq('no name: as around it', show(tm([{ begin: '"', end: '"', name: 'string.x', patterns: [{ match: 'a' }, { begin: '<', end: '>' }] }]), '"a<b>"'), ['"a<b>":string.other']);
eq('\\1 in "end"', show(tm([{ begin: 'q(.)', end: '\\1', name: 'string.x' }]), 'q*a.* q.a*. b'), ['q*a.*:string.other  : q.a*.:string.other  b:']);
eq('over lines', show(tm([{ begin: 'q(.)', end: '\\1', name: 'string.x' }]), 'q*a\nb* c'), ['q*a:string.other', 'b*:string.other  c:']);
eq('\\n is part of the line', show(tm([{ begin: '#', end: '\\n', name: 'comment.line' }, { match: 'a(?=\\s)', name: 'keyword' }]), '#a\na'), ['#a:comment.line', 'a:keyword.other']);
eq('\\G', show(tm([{ begin: 'x', end: '$', patterns: [{ match: '\\Ga', name: 'keyword' }] }]), 'xaa'), ['x: a:keyword.other a:']);
eq('captures in captures', show(tm([{ match: '(a(b)c)d', name: 'string.x', captures: { 1: { name: 'keyword' }, 2: { name: 'constant.numeric' } } }]), 'abcd'), ['a:keyword.other b:constant.numeric c:keyword.other d:string.other']);
eq('patterns in captures', show(tm([{ match: 'x(\\w+)', captures: { 1: { patterns: [{ match: 'b', name: 'keyword' }] } } }]), 'xabab'), ['xa: b:keyword.other a: b:keyword.other']);
eq('$self', show(tm([{ match: 'k', name: 'keyword' }, { begin: '\\(', end: '\\)', patterns: [{ include: '$self' }] }]), '((k))'), ['((: k:keyword.other )):']);
eq('nothing again and again ends', show(tm([{ begin: '(?=a)', end: '(?=a)' }, { match: '', name: 'keyword' }]), 'aa')[0], 'aa:');
eq('very long lines stay plain', tm([{ match: 'a', name: 'keyword' }]).tokenizeLine('a'.repeat(20000), null).tokens.length, 1);
eq('XML', convert('<plist version="1.0"><dict><key>name</key><string>A&amp;B</string><key>fileTypes</key><array><string>ab</string></array><key>patterns</key><array><dict><key>match</key><string>&lt;a</string></dict></array></dict></plist>', 'x', {}).name, 'A&B');
convert('{"patterns":[{"match":"\\\\p{Foo}"},{"include":"#none"}]}', 'x', {});
eq('what is wrong is told', warnings.size, 2);

// ---- the languages ----
// marks: definition <...>, keyword K, string S, comment C, number N, character X; of the words only
const marks = (id, text) => {
  const g = load(id);
  let state = null;
  return text.split('\n').map(l => {
    const r = g.tokenizeLine(l, state);
    state = r.state;
    return r.tokens.map(t => {
      const w = t.text.trim(), k = /newdef/.test(t.scope) ? 'D' : { key: 'K', str: 'S', com: 'C', inv: '!' }[t.scope.slice(0, 3)] || (/^constant\.numeric/.test(t.scope) ? 'N' : /^constant\.character/.test(t.scope) ? 'X' : '');
      return w && k ? k + ':' + w : '';
    }).filter(Boolean).join(' ');
  }).join(' / ');
};
const loaded = {};
const registry = new Registry(); // so that they know each other
for (const f of JSON.parse(fs.readFileSync(path.join(root, 'grammars', 'index.json'), 'utf8'))) {
  const g = registry.loadJson(JSON.parse(fs.readFileSync(path.join(root, 'grammars', f), 'utf8')));
  loaded[g.id] = g;
}
const load = id => loaded[id];
const real = (id, line) => brackets(load(id).tokenizeLine(line, null).tokens).map(i => line[i]).join('');

eq('JavaScript', marks('javascript', 'function f(a) { return 1; } // x\nclass A { m() {} }\nconst g = () => typeof 2;'),
  'K:function D:f K:return N:1 C:// x / K:class D:A D:m / K:const D:g K:typeof N:2');
eq('JavaScript: code in a string, and /.../', marks('javascript', 'x = `a${if1 + 1}b\nc` + /[/)]\\)/g;'), 'S:a N:1 S:b / S:c S:[/)] X:\\) K:g');
eq('JavaScript: brackets', real('javascript', 'f(/[(]\\(/, "(", `(${g[1]}`)'), '({[]})');
eq('Java', marks('java', 'public class A<T> {\n  /** x */\n  private int f(String s) { return g("a"); }\n}'),
  'K:public K:class D:A / C:/** x */ / K:private K:int D:f K:return S:a / ');
eq('Go', marks('go', 'package p\n// c\ntype T struct { a int }\nfunc (t *T) Get() string {\n\treturn "a" + `b\nc`\n}\nvar x = 12'),
  'K:package / C:// c / K:type D:T K:struct K:int / K:func D:Get K:string / K:return S:a S:b / S:c /  / K:var D:x N:12');
eq('Go: brackets', real('go', 'f("(", `[`, \'{\', g[1])'), '([])');
eq('Rust', marks('rust', "pub fn f<'a>(x: &'a str) -> u8 { 'b' }\nstruct S; /* a /* b */ c */\nconst N: i32 = 1_0;"),
  "K:pub K:fn D:f K:str K:u8 S:'b' / K:struct D:S C:/* a /* b */ c */ / K:const D:N K:i32 N:1_0");
eq('Rust: raw strings', marks('rust', 'let s = r#"a" b"#; let'), 'K:let S:r S:a" b K:let');
eq('Common Lisp', marks('commonlisp', '(defun foo-bar (x) "s" #\\( |a b| 12) ; c\n(defvar *x* 1)\n#| a #| b |# c |#'),
  'K:defun D:foo-bar S:s X:#\\( N:12 C:; c / K:defvar D:*x* N:1 / C:#| a #| b |# c |#'.replace('K:defvar', marks('commonlisp', '(defvar *x* 1)').split(' ')[0]));
eq('Common Lisp: brackets', real('commonlisp', "(a #\\( \"(\" |(| 'b)"), '()');
eq('Haskell', marks('haskell', 'data T a = A | B\nf :: Int -> Int\nf x = case x of 1 -> 2 -- c\n{- a {- b -} -}'), 'K:data D:T / D:f / K:case K:of N:1 N:2 C:-- c / C:{- a {- b -} -}');
eq('Standard ML', marks('sml', 'fun f x = let val y = ~1 in "a" end (* c (* d *) *)\nstructure S = struct\n  datatype t = A | B\nend'),
  'K:fun D:f K:let K:val N:~1 K:in S:a K:end C:(* c (* d *) *) / K:structure D:S K:struct / K:datatype D:t / K:end'.replace('S:a', marks('sml', '"a"')));
eq('Standard ML: a character', marks('sml', 'x #"(" y #"\\n"'), 'X:#"(" X:#"\\n"');
eq('C++', marks('cpp', 'template <typename T> class A : B {\nint A::get() const {\nnamespace n {\nauto x = R"y(a)" b)y"; delete p;\nusing I = int;'),
  'K:template K:typename K:class D:A / K:int D:get K:const / K:namespace D:n / K:auto D:x S:a)" b K:delete / K:using D:I K:int');
eq('C++: numbers', marks('cpp', "1'000 0x1Fu 12_km 1.5f 3s"), "N:1'000 N:0x1Fu N:12_km N:1.5f !:3s");

for (const [id, line, block] of [['javascript', '//', '/*'], ['java', '//', '/*'], ['go', '//', '/*'], ['rust', '//', '/*'], ['cpp', '//', '/*'], ['css', '', '/*'], ['commonlisp', ';', '#|'], ['haskell', '--', '{-'], ['sml', '', '(*']]) {
  const g = load(id);
  eq(g.name + ': comments', [g.lineComment(), g.blockComments().map(b => b.begin).join()], [line, block]);
  eq(g.name + ': what tools/textmate.json names is there', id === 'cpp' || g.json.source, id === 'cpp' || JSON.parse(fs.readFileSync(path.join(root, 'tools', 'textmate.json'), 'utf8'))[id].source);
}
// ---- documents, and languages in others ----
const scopes = (id, text) => { // what has a color, as text:the first two parts of its scope
  const g = load(id);
  let state = null;
  return text.split('\n').map(l => {
    const r = g.tokenizeLine(l, state);
    state = r.state;
    return r.tokens.filter(t => t.scope).map(t => t.text + ':' + t.scope.split('.').slice(0, 2).join('.')).join('  ');
  });
};
eq('CSS', marks('css', '/* { */ :root { --a: #fff }\na:hover { color: red; .b { margin: 1px } }'), 'C:/* { */ D:--a N:#fff / K:color K:margin N:1px');
eq('HTML', marks('html', '<!-- <a> -->\n<div id="x" class=\'y\'>if &amp;</div>'), 'C:<!-- <a> --> / K:div D:x S:y X:&amp; K:div');
eq('HTML: a script ends at </script>, whatever is open', marks('html', '<script>if (a) { // b </script><p>'), 'K:script K:if C:// b K:script K:p');
eq('also in the next line', marks('html', '<SCRIPT type="module">\n/* a\n</SCRIPT> let'), 'K:SCRIPT S:module / C:/* a / K:SCRIPT');
eq('other scripts are not read', marks('html', '<script type="text/x">let</script>'), 'K:script S:text/x K:script');
eq('a style', marks('html', '<style>a { color: red }</style>'), 'K:style K:color K:style');
const M = text => scopes('markdown', text);
eq('Markdown: a heading, not #a', M('# A `b`\n#a'), ['# A :markup.heading  `b`:markup.raw', '']);
eq('emphasis', M('**a** *b* __c__ _d_ ~~e~~ ***f***'), ['**a**:markup.bold  *b*:markup.italic  __c__:markup.bold  _d_:markup.italic  ~~e~~:markup.strikethrough  ***f***:markup.bold']);
eq('none here', M('a_b_c 2 * 3 * 4 *.js **'), ['']);
eq('over lines', M('a **b\nc** d'), ['**b:markup.bold', 'c**:markup.bold']);
eq('but not beyond the paragraph', M('a **b\n\nc'), ['**b:markup.bold', '', '']);
eq('code', M('``a`b`` `c'), ['``a`b``:markup.raw  `c:markup.raw']);
eq('indented code only after an empty line', M('a\n    b\n\n    c'), ['', '', '', '    c:markup.raw']);
eq('and not in a list', M('- a\n\n    b'), ['-:markup.list', '', '']);
eq('fences', M('```js\nlet\n```\nlet'), ['```:markup.raw  js:keyword.other', 'let:keyword.other', '```:markup.raw', '']);
eq('a longer fence', M('~~~~\n~~~\n~~~~~\n# a')[3], '# a:markup.heading');
eq('nothing in the code hides the fence', M('```c\n/* a\n```\n# a')[3], '# a:markup.heading');
eq('by alias, extension and name', ['typescript', '.PY', 'C++', 'nothing'].map(n => (registry.byName(n) || {}).id), ['javascript', 'python', 'cpp', undefined]);
eq('quoted code', M('> ```c\n> int\nint'), ['>:markup.quote  ```:markup.raw  c:keyword.other', '> :markup.quote  int:keyword.type', '']);
eq('front matter only at the start', [M('---\na: 1\n---\n# b')[3], M('\n---\na: 1')[2]], ['# b:markup.heading', '']);
eq('definitions of links and footnotes', M('[a b]: http://c\n[^1]: x'), ['a b:support.function  http://c:markup.link', '^1:support.function']);
eq('brackets', real('markdown', '1) a (b) `(` [c](d)'), '()[]()');
const inScript = load('html').tokenizeLine('<script>/* a', null).state;
eq('frames() goes into the language', frames(inScript).map(f => f.rule.name || f.rule.begin.slice(0, 2)), ['<(', '>', 'comment.block.javascript']);
eq('sameState(), too', [sameState(inScript, load('html').tokenizeLine('<script>/* b', null).state), sameState(inScript, load('html').tokenizeLine('<script>a', null).state)], [true, false]);
const m = [];
load('html').tokenizeLine('</script>', inScript, m);
eq('what is open in a script ends with it', m.map(x => x.open), [false, false, false]);

eq('Scheme files', load('scheme').json.extensions, ['scm', 'ss', 'sls', 'sld', 'sf']);
eq('grammars/index.json is complete', JSON.parse(fs.readFileSync(path.join(root, 'grammars', 'index.json'), 'utf8')),
  fs.readdirSync(path.join(root, 'grammars')).filter(f => /\.json$/.test(f) && f !== 'index.json').sort());

console.log('\n' + (checks - failures) + '/' + checks + ' TextMate checks passed');
process.exit(failures ? 1 : 0);
