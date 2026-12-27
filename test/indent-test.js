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
for (const id of ['scheme', 'c']) {
  grammars[id] = new Highlight.Grammar(JSON.parse(fs.readFileSync(path.join(root, 'grammars', id + '.json'), 'utf8')));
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
    for (const t of r.tokens) {
      if (/^(comment|string)|character/.test(t.scope)) continue;
      for (let i = t.start; i < t.end; i++) if ('()[]{}'.includes(line[i])) real[start + i] = 1;
    }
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

console.log('\n' + (checks - failures) + '/' + checks + ' indentation checks passed');
process.exit(failures ? 1 : 0);
