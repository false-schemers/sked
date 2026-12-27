/* indent-test.js — Node tests for ui/indent.js
 * Usage: node test/indent-test.js
 * Exits non-zero on failure. */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const Highlight = require(path.join(root, 'ui', 'highlight.js'));
const Indent = require(path.join(root, 'ui', 'indent.js'));
const grammars = {};
const registry = new Highlight.Registry(); // so that they know each other
for (const id of ['scheme', 'c', 'python', 'scan11', 'html', 'markdown', 'css', 'javascript']) {
  grammars[id] = registry.loadJson(JSON.parse(fs.readFileSync(path.join(root, 'grammars', id + '.json'), 'utf8')));
}

let checks = 0, failures = 0;
function eq(desc, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': got ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)));
}
// ^ is the caret; returns the document and its offset
function at(id, marked, size) {
  const pos = marked.indexOf('^'), text = marked.replace('^', ''), g = grammars[id];
  const starts = [], states = [], real = new Uint8Array(text.length);
  let state = { stack: [] }, start = 0;
  for (const line of text.split('\n')) {
    starts.push(start);
    states.push(state);
    const r = g.tokenizeLine(line, state);
    for (const i of Highlight.brackets(r.tokens)) real[start + i] = 1;
    state = r.state;
    start += line.length + 1;
  }
  return [{ text, starts, real, state: i => states[i], grammar: g, size: size || 2, tabSize: 8 }, pos];
}
const enter = (id, marked, size) => {
  const [doc, pos] = at(id, marked, size), eol = doc.text.indexOf('\n', pos);
  return Indent.newLine(doc, pos, doc.text.slice(pos, eol === -1 ? undefined : eol)).replace(/ +/g, s => s.length).replace(/\t/g, 'T');
};
const back = (id, marked) => { const r = Indent.back(...at(id, marked)); return r === null ? null : r.length; };
const brace = marked => { const r = Indent.closing(...at('c', marked)); return r === null ? null : r.length; };

const S = 'scheme', C = 'c';
eq('Scheme: 2 after a name', enter(S, '(define (f x)^'), '2');
eq('counted from the bracket', enter(S, '  (let ((x 1))\n    (when x^'), '6');
eq('below the first operand of if', enter(S, '(define (f x)\n  (if (g x)^'), '6');
eq('of and, or, cond, begin', ['(and a^', '(or a^', '(cond [a b]^', '(begin (a)^'].map(s => enter(S, s)), ['5', '4', '6', '7']);
eq('as far as it was typed', enter(S, '(or   a^'), '6');
eq('also if it takes several lines', enter(S, '(if (and a\n         b)^'), '4');
eq('2 if it is not there yet', [enter(S, '(cond^'), enter(S, '(if ; (x)^'), enter(S, '(if^ a b)')], ['2', '2', '2']);
eq('not after longer names', enter(S, '(if-exp a^'), '2');
eq('below the first item after [', ['(cond [else^', '(let ([x^', '(case x [(a b)^', '[ a b^', '[^', '[if a^'].map(s => enter(S, s)),
   ['7', '7', '9', '2', '1', '1']);
eq('a call in a clause as usual', enter(S, '(cond [(f x) (g y^'), '15');
eq('nor after let', enter(S, '(let ((x 1))^'), '2');
eq('1 without a name', enter(S, '(let ((x 1)^'), '6');
eq('1 if the name is only on the new line', enter(S, '(^a b)'), '1');
eq('1 in quoted data', enter(S, "'(a^"), '2');
eq('and in vectors', enter(S, '#(a^'), '2');
eq('like the line before in the same bracket', enter(S, '(if a\n    b^'), '4');
eq('whatever is inside of that one', enter(S, '(f\n     (g\n       h)^'), '5');
eq('column 0 after a whole expression', enter(S, '(define (f)\n  (g))^'), '');
eq('brackets in comments and strings do not count', enter(S, '(f "(((" ; ((\n^'), '2');
eq('nothing is added to strings', enter(S, '(f "abc^'), '');
eq('comments go on like their last line', enter(S, '(f\n   #| abc^'), '3');
eq('empty lines do not count', enter(S, '(f\n    a\n\n^'), '4');
eq('tabs stay', enter(S, '\t(define (f)^'), 'T2');

eq('C: one indent after {', enter(C, 'int f(void) {^', 4), '4');
eq('also if { has its own line', enter(C, 'int f(void)\n{^', 4), '4');
eq('outside of brackets column 0', enter(C, 'int\n  x;^'), '');
eq('like the statement before', enter(C, 'f() {\n     a();^'), '5');
eq('nothing extra after if', enter(C, 'f() {\n  if (x)^'), '2');
eq('after its statement back to the if', enter(C, 'f() {\n  if (x)\n    a();^'), '2');
eq('an unfinished statement goes on like its last line', enter(C, 'f() {\n  x = a +\n      b +^'), '6');
eq('and after its end back', enter(C, 'f() {\n  x = a +\n      b;^'), '2');
eq('an inner block', enter(C, 'f() {\n  if (a &&\n      b) {^'), '4');
eq('after else', enter(C, 'f() {\n  if (a) {\n    b();\n  } else {^'), '4');
eq('one indent in (', enter(C, 'f() {\n  g(a,^'), '4');
eq('below the first of listed items', enter(C, 'int a[] = { 1,^'), '12');
eq('after a comment', enter(C, 'f() { // (\n  /* { */ a(); /* ; */ // {^'), '2');
eq('# lines do not count', enter(C, 'f() {\n    a();\n#ifdef X^'), '4');
eq('macros of several lines', enter(C, '#define A \\\n   b; \\^'), '3');
eq('tabs beget tabs', enter(C, 'f() {\n\tif (x) {^'), 'TT');
eq('even the first one', enter(C, 'g() {\n\ta();\n}\nf() {^'), 'T');
eq('a line starting with } goes below its statement', enter(C, 'f() {\n  if (a) {\n    b();^}'), '2');

eq('} moves back', brace('f() {\n  if (a) {\n    b();\n    ^'), 2);
eq('to column 0', brace('int f()\n{\n  a();\n  ^'), 0);
eq('never to the right', brace('f() {\n  if (a) {\n ^'), null);
eq('not without a {', brace('  ^'), null);
eq('not in a comment', brace('f() { /*\n  ^'), null);

eq('Backspace goes back one level', back(C, 'f() {\n  if (a) {\n    b();\n    ^'), 2);
eq('and the next', back(C, 'f() {\n  if (a) {\n    b();\n  ^'), 0);
eq('blanks typed on top go one by one', back(C, 'f() {\n  a();\n   ^'), null);
eq('Scheme: to the line it hangs from', back(S, '(define (f)\n  (if a\n      b\n      ^'), 2);
eq('nothing to do at column 0', back(S, '(f\n^'), null);

const P = 'python', L = 'scan11';
eq('Python: like the statement before', enter(P, 'def f():\n    x = 1^'), '4');
eq('one indent after :', [enter(P, 'def f():^', 4), enter(P, '    if x: # y^', 4)], ['4', '8']);
eq('also if the header takes several lines', enter(P, 'def f(a,\n      b):^', 4), '4');
eq('not after other :', [enter(P, 'x[1:^', 4), enter(P, 'x = {1:^', 4)], ['2', '5']);
eq('in brackets below the first item', enter(P, 'x = f(a,^', 4), '6');
eq('or one indent if there is none', enter(P, 'x = f(^', 4), '4');
eq('after the bracket back to the statement', enter(P, '  x = f(a,\n        b)^'), '2');
eq('one level back after return and the like', [enter(P, 'def f():\n    return x^', 4), enter(P, 'for x in y:\n    if x:\n        break^', 4)], ['', '4']);
eq('not after a name that starts like it', enter(P, 'if x:\n    returned = 1^', 4), '4');
eq('after a line that ends with \\ as it was started', enter(P, 'if x:\n    a = b + \\\n        c^', 4), '4');
eq('one empty line changes nothing', enter(P, 'def f():\n    x\n^', 4), '4');
eq('after two it starts at column 0', enter(P, 'def f():\n    x\n\n^', 4), '');
eq('but not in brackets', enter(P, 'f(a,\n\n\n^', 4), '2');
eq('text in """ goes on as it is', enter(P, 'def f():\n    """Abc\n\n    def^', 4), '4');
eq('other strings get nothing', enter(P, '    x = "a\\^', 4), '');
eq('Backspace goes back one level', back(P, 'def f():\n    if x:\n        y\n        ^'), 4);
eq('Scan-11: below the block without brackets', enter(L, 'val f(x) =\n  do val y = 1\n     g(y,\n       x)^'), '5');
eq('the inner one', enter(L, 'do a\n   case x of\n     RED -> 0^'), '5');
eq('one indent after the word that starts a block', enter(L, 'case x of^'), '2');
eq('and after = and ->', [enter(L, 'val f(x) =^'), enter(L, '  fn x ->^'), enter(L, '  if a >=^')], ['2', '4', '2']);
eq('below the first item in { }', enter(L, 'val f(x) =\n  { let y = 1;^'), '4');
eq('after a ; back to where the statement started', enter(L, '  { let y =\n      g(x);^'), '4');
eq('clauses below the {', [enter(L, 'cond { x -> 1^'), enter(L, 'case x of { 1 -> 2^'), enter(L, 'cond { x -> 1\n     | y -> 2^')], ['5', '10', '5']);
eq('a { after a word starts no other block', enter(L, 'val g = {\n  case x of { 1 -> 2 };^'), '2');
eq('column 0 after a definition', enter(L, 'val f(x) =\n  { a;\n    b };^'), '');
eq('and after an empty line', enter(L, 'val f(x) =\n  g(x)\n^'), '');
eq('blocks count only outside of inner brackets', enter(L, 'f(do a)^'), '');

// what the blocks are, as text; ` is a line end
const blocks = (id, text) => {
  const [doc] = at(id, text + '^');
  return Indent.blocks(doc).map(k => text.slice(k.a, k.b).replace(/\n/g, '`') + (k.colon === -1 ? '' : ' :' + (k.colon - k.a)));
};
eq('Python: a block with those in it', blocks(P, 'def f(a):\n  if a:\n    b\n\n  # c\nd'), ['def f(a):`  if a:`    b :8', 'if a:`    b :4']);
eq('else has its own', blocks(P, 'if a:\n  b\nelse:\n  c'), ['if a:`  b :4', 'else:`  c :4']);
eq('in one line', blocks(P, 'if a: b\nc'), ['if a: b :4']);
eq('the right :', blocks(P, 'if {1: 2}[lambda: 3] or lambda x: y: z'), ['if {1: 2}[lambda: 3] or lambda x: y: z :35']);
eq('brackets and \\ do not end a line', blocks(P, 'if (a and\nb):\n  c(\n1)\nwhile a \\\nb: c'), ['if (a and`b):`  c(`1) :12', 'while a \\`b: c :11']);
eq('nor do strings', blocks(P, 'def f():\n  """a:\nif b:\n"""\n  c'), ['def f():`  """a:`if b:`"""`  c :7']);
eq('match only as a keyword', blocks(P, 'match = a\nmatch a:\n  case 1: b'), ['match a:`  case 1: b :7', 'case 1: b :6']);
eq('no other :', blocks(P, 'x: int = 1\ny[1:2]\nlambda: 1'), []);
eq('tabs', blocks(P, 'if a:\n\tb\n        c\nd'), ['if a:`\tb`        c :4']);
eq('Scan-11: a block with those in it', blocks(L, 'val f(x) =\n  do g(x)\n     case x of\n       1 -> 2\n     h\ny'), ['do g(x)`     case x of`       1 -> 2`     h', 'of`       1 -> 2']);
eq('it ends with the bracket around it', blocks(L, 'f(do a\n     b, c)'), ['do a`     b, c']);
eq('{ } is no such block', blocks(L, 'do { a }\ncond\n  { b }\ncond expand { c }'), []);
eq('nor are words in data, strings and comments', blocks(L, "f(\\'do, \"do a\") -- do b"), []);
eq('an empty one is none', blocks(L, 'do\nx'), []);
eq('records', blocks(L, 'record point\n  x\n  mutable y\nz'), ['record point`  x`  mutable y']);
eq('none in other languages', blocks(C, 'if (do) { x: y }'), []);

// ---- documents, and code in them ----
const tagged = marked => { const [doc, pos] = at('html', marked); return Indent.endTag(doc, pos); };
const braceIn = (id, marked) => { const [doc, pos] = at(id, marked); return Indent.closing(doc, pos); };
eq('HTML: in an element', enter('html', '  <div>^'), '4');
eq('not after its text', enter('html', '  <p>text^'), '2');
eq('nor in <html>, <head>, <body>', [enter('html', '<html>^'), enter('html', '<body class="a">^')], ['', '']);
eq('nor after <br> and <path/>', [enter('html', ' <br>^'), enter('html', ' <path/>^')], ['1', '1']);
eq('one indent for several', enter('html', '<li><a href="x">^'), '2');
eq('attributes below each other', enter('html', ' <div class="a"^'), '6');
eq('after a tag of several lines', enter('html', ' <div class="a"\n      id="b">^'), '3');
eq('</ goes back to the start tag', tagged(' <ul>\n   <li>a</li>\n   <^'), ' ');
eq('and to the one of the script', tagged(' <script>\n   if (a) {\n   <^'), ' ');
eq('but never to the right', tagged('  <ul>\n <^'), null);
eq('a script in HTML', [enter('html', ' <script>^'), enter('html', ' <script>\n   f() {^'), enter('html', ' <script>\n   f();^')], ['3', '5', '3']);
eq('a } in it', braceIn('html', '<script>\n  f() {\n    a;\n    ^'), '  ');
eq('a style in HTML', enter('html', '<style>\n  a {^'), '4');
eq('Markdown: as the line before', [enter('markdown', '- a^'), enter('markdown', '  b^')], ['', '2']);
eq('code in Markdown', [enter('markdown', '```js\nf() {^'), enter('markdown', '```python\ndef f():^'), enter('markdown', '```python\nx = 1^')], ['2', '2', '']);
eq('code of an unknown language', enter('markdown', '```foo\n  a {^'), '2');
eq('HTML in Markdown with a script in it', enter('markdown', '```html\n<script>\n  if (a) {^'), '4');
eq('elements are blocks', blocks('html', '<div><p>a<p>b</div><!-- <i> --><b>x</b><br>'), ['<div><p>a<p>b</div>', '<b>x</b>']);

console.log('\n' + (checks - failures) + '/' + checks + ' indentation checks passed');
process.exit(failures ? 1 : 0);
