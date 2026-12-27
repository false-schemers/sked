/* run-tests.js — Node tests for highlight.js + grammars/scheme.json
 * Usage: node test/run-tests.js
 * Exits non-zero on failure. */
'use strict';
const fs = require('fs');
const path = require('path');
const { Grammar } = require(path.join(__dirname, '..', 'ui', 'highlight.js'));

const grammarJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'grammars', 'scheme.json'), 'utf8'));
const g = new Grammar(grammarJson);

let failures = 0;
let checks = 0;

function tokensFor(text) {
  return g.tokenizeFlat(text);
}
function find(text, needle) {
  const toks = tokensFor(text);
  return toks.filter(t => t.text === needle);
}
function check(desc, text, needle, expectedScope) {
  checks++;
  const found = find(text, needle);
  const ok = found.some(t => t.scope === expectedScope);
  if (ok) {
    console.log(`ok   ${desc}: ${JSON.stringify(needle)} -> ${expectedScope}`);
  } else {
    failures++;
    console.log(`FAIL ${desc}: ${JSON.stringify(needle)} expected ${expectedScope}, got ${JSON.stringify(found.map(t => [t.text, t.scope]))}`);
  }
}
function checkNot(desc, text, needle, forbiddenScope) {
  checks++;
  const found = find(text, needle);
  const bad = found.some(t => t.scope === forbiddenScope);
  if (!bad) {
    console.log(`ok   ${desc}: ${JSON.stringify(needle)} is not ${forbiddenScope}`);
  } else {
    failures++;
    console.log(`FAIL ${desc}: ${JSON.stringify(needle)} should not be ${forbiddenScope}, got ${JSON.stringify(found.map(t => [t.text, t.scope]))}`);
  }
}
// Like check(), but passes when some token CONTAINS the needle with the
// expected scope (the engine merges adjacent same-scope tokens, e.g. the
// whole of "#| hi |#" is one comment token).
function checkContains(desc, text, needle, expectedScope) {
  checks++;
  const toks = tokensFor(text);
  const ok = toks.some(t => t.text.indexOf(needle) !== -1 && t.scope === expectedScope);
  if (ok) {
    console.log(`ok   ${desc}: token containing ${JSON.stringify(needle)} -> ${expectedScope}`);
  } else {
    failures++;
    console.log(`FAIL ${desc}: no token containing ${JSON.stringify(needle)} with scope ${expectedScope}; tokens: ${JSON.stringify(toks.map(t => [t.text, t.scope]))}`);
  }
}

// Comments
check('line comment', '; hello', '; hello', 'comment.line.semicolon.scheme');
check('block comment', '#| hi |#', '#| hi |#', 'comment.block.hashpipe.scheme');
checkContains('block comment nested', '#| a #| b |# c |# rest', 'rest', 'variable.other.scheme');
check('block comment nested ends at outer close', '#| a #| b |# c |# rest', 'rest', 'variable.other.scheme');
check('datum comment atom', '#;foo bar', '#;foo', 'comment.block.datum.scheme');
check('datum comment list', '#;(foo bar) baz', '#;(foo bar)', 'comment.block.datum.scheme');
check('datum comment stops after datum', '#;(foo bar) baz', 'baz', 'variable.other.scheme');

// Directives
check('directive', '#!fold-case', '#!fold-case', 'keyword.control.directive.scheme');

// Keywords only in operator position
check('keyword lambda', '(lambda (x) x)', 'lambda', 'keyword.control.scheme');
checkNot('lambda as identifier', 'lambda', 'lambda', 'keyword.control.scheme');
check('keyword if', '(if #t 1 2)', 'if', 'keyword.control.scheme');
check('keyword define', '(define x 1)', 'define', 'keyword.control.scheme');
check('keyword let*', '(let* ((a 1)) a)', 'let*', 'keyword.control.scheme');

// Definitions: bold newdef
check('definition name', '(define my-func 42)', 'my-func', 'support.function.newdef.scheme');
check('definition-syntax name', '(define-syntax letrec 1)', 'letrec', 'support.function.newdef.scheme');
check('curried definition name', '(define (square x) (* x x))', 'square', 'support.function.newdef.scheme');
checkContains('curried definition param', '(define (square x) (* x x))', 'x', 'variable.parameter.function.scheme');

// Strings & escapes
checkContains('string', '"hello"', 'hello', 'string.quoted.double.scheme');
check('string escape', '"a\\nb"', '\\n', 'constant.character.escape.scheme');
check('string hex escape', '"a\\x1234;b"', '\\x1234;', 'constant.character.escape.hex.scheme');

// Pipe symbols
check('pipe symbol', '|a b|', 'a b', 'variable.other.pipequoted.scheme');

// Characters
check('char named', '#\\newline', '#\\newline', 'constant.character.escape.named.scheme');
check('char single', '#\\a', '#\\a', 'constant.character.escape.scheme');
check('char hex', '#\\x654afe', '#\\x654afe', 'constant.character.escape.hex.scheme');
check('char paren', '#\\(', '#\\(', 'constant.character.escape.scheme');

// Booleans distinct
check('true', '#t', '#t', 'constant.language.boolean.true.scheme');
check('false', '#f', '#f', 'constant.language.boolean.false.scheme');
check('true long', '#true', '#true', 'constant.language.boolean.true.scheme');

// Numbers
check('int', '42', '42', 'constant.numeric.scheme');
check('rational', '22/7', '22/7', 'constant.numeric.scheme');
check('float', '.4567', '.4567', 'constant.numeric.scheme');
check('hex', '#x17', '#x17', 'constant.numeric.scheme');
check('exact hex', '#e12', '#e12', 'constant.numeric.scheme');
check('inf', '+inf.0', '+inf.0', 'constant.numeric.scheme');
check('complex', '22/7+4i', '22/7+4i', 'constant.numeric.scheme');
checkNot('identifier with digits is not number', 'baz541', 'baz541', 'constant.numeric.scheme');
check('identifier with digits', 'baz541', 'baz541', 'variable.other.scheme');

// Quoted / constant contexts
check('quoted atom', "'foo", "'foo", 'constant.language.quoted.scheme');
// quoted data is uniformly constant-colored up to the matching delimiter
checkContains('quoted list uniform constant', "'(foo bar)", "'(foo bar)", 'constant.language.quoted.scheme');
checkContains('quoted nested list stays constant', "'(a (b c) d)", "'(a (b c) d)", 'constant.language.quoted.scheme');
checkContains('quoted bracket expression', "'[a [b] c]", "'[a [b] c]", 'constant.language.quoted.scheme');
checkContains('quoted brace expression', "'{a {b} c}", "'{a {b} c}", 'constant.language.quoted.scheme');
check('quoted multiline start', "'(a\n  b)", "'(a", 'constant.language.quoted.scheme');
check('quoted multiline end', "'(a\n  b)", '  b)', 'constant.language.quoted.scheme');
checkContains('quoted string swallows paren', '\'(a "b)c" d)', '\'(a "b)c" d)', 'constant.language.quoted.scheme');
checkContains('quoted char literal with paren', "'(a #\\) b)", "'(a #\\) b)", 'constant.language.quoted.scheme');
checkContains('quoted vector', "'#(1 (2 3))", "'#(1 (2 3))", 'constant.language.quoted.scheme');
check('quoted pipe symbol', "'|a b|", "'|a b|", 'constant.language.quoted.scheme');
checkContains('quote does not unquote', "'(a ,b)", "'(a ,b)", 'constant.language.quoted.scheme');
checkContains('quoted inside normal list', "(list '(a b))", "'(a b)", 'constant.language.quoted.scheme');
// quasiquote: same constant coloring, but , and ,@ resume normal scopes
check('quasiquote atom', '`foo', '`foo', 'constant.language.quoted.scheme');
check('quasiquote unquote symbol is normal', '`(a ,b c)', 'b', 'variable.other.scheme');
check('quasiquote unquote-splicing is normal', '`(a ,@bs c)', 'bs', 'variable.other.scheme');
check('quasiquote unquoted list is normal', '`(,(rename x))', 'rename', 'variable.other.scheme');
check('quoted atom inside unquote is constant', "`(,(f 'lambda))", "'lambda", 'constant.language.quoted.scheme');
checkContains('quasiquote body stays constant', '`(a ,b c)', 'c)', 'constant.language.quoted.scheme');
check('quasiquote nested unquote', '`(a (b ,c))', 'c', 'variable.other.scheme');
check('quasiquote multiline unquote', '`(a\n  ,b)', 'b', 'variable.other.scheme');
check('quasiquote multiline body', '`(a\n  ,b)', '`(a', 'constant.language.quoted.scheme');
check('unquote of char literal', '`(a ,#\\x b)', '#\\x', 'constant.character.escape.scheme');
// datum comments follow the whole datum too
checkContains('datum comment swallows string with paren', '#;(a "b)c" d) e', '#;(a "b)c" d)', 'comment.block.datum.scheme');
check('datum comment string ends properly', '#;"s" x', 'x', 'variable.other.scheme');
check('datum comment number', '#;3456.14', '#;3456.14', 'comment.block.datum.scheme');
checkContains('vector ident', '#(foo bar)', 'foo', 'constant.language.other.scheme');
checkContains('vector paren scoped as constant', '#(foo bar)', '#(', 'constant.language.other.scheme');
checkContains('box number', '#&123', '#&123', 'constant.language.other.scheme');
checkContains('box identifier', '#&foobar', '#&foobar', 'constant.language.other.scheme');
checkContains('box list', '#&(foo bar)', '#&(', 'constant.language.other.scheme');
check('shared label', '#5=', '#5=', 'keyword.control.shared.scheme');
check('shared ref', '#5#', '#5#', 'keyword.control.shared.scheme');

// Punctuation
check('dot', '(a . b)', '.', 'punctuation.separator.cons.scheme');
check('illegal close paren', ')', ')', 'invalid.illegal.parenthesis.scheme');

// Multi-line: string spanning lines, block comment spanning lines
check('multiline string part', '"abc\ndef"', 'def', 'string.quoted.double.scheme');
checkContains('multiline block comment part', '#| abc\ndef |# x', 'def', 'comment.block.hashpipe.scheme');
check('multiline block comment ends', '#| abc\ndef |# x', 'x', 'variable.other.scheme');

// Full test file tokenizes without throwing and produces tokens
const testText = fs.readFileSync(path.join(__dirname, 'test.scm'), 'utf8');
const flat = g.tokenizeFlat(testText);
checks++;
if (flat.length > 100) {
  console.log(`ok   test.scm tokenizes (${flat.length} tokens)`);
} else {
  failures++;
  console.log(`FAIL test.scm produced only ${flat.length} tokens`);
}

// Spot-checks inside the full file
check('test.scm define-syntax keyword', testText, 'define-syntax', 'keyword.control.scheme');
check('test.scm string body', testText, 'empty let', 'string.quoted.double.scheme');
check('test.scm #f', testText, '#f', 'constant.language.boolean.false.scheme');
check('test.scm directive', testText, '#!fold-case', 'keyword.control.directive.scheme');
check('test.scm number', testText, '22/7+4i', 'constant.numeric.scheme');
check('test.scm char', testText, '#\\newline', 'constant.character.escape.named.scheme');
check('test.scm definition name', testText, 'letrec', 'support.function.newdef.scheme');
check('test.scm code after block comment is code', testText, 'er-macro-transformer', 'variable.other.scheme');

function checkWords(desc, json, want) {
  checks++;
  const got = new Grammar(json).wordChars();
  const ok = [...got].sort().join('') === [...want].sort().join('');
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': ' + got));
}
checkWords('word characters stored in the grammar file', Object.assign({}, grammarJson, { wordChars: '-' }), '-');
checkWords('or none, if it says so', Object.assign({}, grammarJson, { wordChars: '' }), '');
// (_ belongs to every word anyway)
checkWords('without them the patterns tell the same as scheme.json', Object.assign({}, grammarJson, { wordChars: undefined }), grammarJson.wordChars.replace('_', ''));
const clike = { id: 'c', atomScopes: ['variable.other'], patterns: [{ match: '[A-Za-z_$][\\w$]*', name: 'variable.other.c' }, { match: '[-+.]', name: 'keyword.operator.c' }] };
checkWords('in a C-like grammar only $ joins words', clike, '$');
checkWords('no atomScopes, no additions', { id: 'x', patterns: [{ match: '\\S+', name: 'string.x' }] }, '');

function checkLineComment(desc, json, want) {
  checks++;
  const got = new Grammar(json).lineComment();
  if (got !== want) failures++;
  console.log((got === want ? 'ok   ' : 'FAIL ') + desc + (got === want ? '' : ': ' + got));
}
checkLineComment('line comment marker stored in the grammar file', { lineComment: '--', patterns: [] }, '--');
checkLineComment('the rules of scheme.json tell the same', Object.assign({}, grammarJson, { lineComment: undefined }), grammarJson.lineComment);
const commentRule = match => ({ patterns: [{ include: '#c' }], repository: { c: { match, name: 'comment.line.x' } } });
checkLineComment('longer markers', commentRule('//.*$'), '//');
checkLineComment('escaped ones', commentRule('\\*>.*'), '*>');
checkLineComment('not a choice of several', commentRule('(;|#).*$'), '');
checkLineComment('none without such a rule', { patterns: [{ match: '#.*$', name: 'string.x' }] }, '');

function checkBlocks(desc, json, want) {
  checks++;
  const got = new Grammar(json).blockComments().map(k => k.begin + ' ' + k.end + (k.nested ? ' nested' : '')).join();
  if (got !== want) failures++;
  console.log((got === want ? 'ok   ' : 'FAIL ') + desc + (got === want ? '' : ': ' + got));
}
checkBlocks('block comment markers from scheme.json, without #;(', grammarJson, '#| |# nested');
checkBlocks('those of C', { patterns: [{ begin: '/\\*', end: '\\*/', name: 'comment.block.c' }] }, '/* */');
for (const [text, end] of [["#;'(a b) c", 8], ['#;{a} b', 5], ['#;#\\) b', 5], ['#;-1 b', 4], ['#; ,@(a) b', 8], ['#;#0=(a) b', 8],
                           ['#;a->b)', 6], ['#;a;b', 3], ['#;#(1 2) c', 8], ['#;"a b" c', 7]]) {
  checks++;
  const t = new Grammar(grammarJson).tokenizeLine(text, null).tokens.filter(t => /^comment\.block/.test(t.scope || ''));
  const good = t.length && t[0].start === 0 && t[t.length - 1].end === end;
  if (!good) failures++;
  console.log((good ? 'ok   ' : 'FAIL ') + 'expression comment ' + text.slice(0, end) + ' in ' + text);
}
for (const [text, names] of [['(define ((curry a) b) a)', 'curry'], ['(define-values (q r) 1)', 'q r'], ['(define-macro (m x) x)', 'm'],
    ['(define-structure pt x)', 'pt'], ['(define |odd name| 1)', '|odd name|'], ['(define (|f g| a) 1)', '|f g|'], ['(define \u03bb 1)', '\u03bb'],
    ['[define (br a) a]', 'br'], ['(define (opt #!optional a) a)', 'opt'], ['(define (d [x 1]) x)', 'd'], ['(define (g) (define h 1) (h))', 'g,h'],
    ['(define 1+ 1)', '1+'], ["'(define x 1)", ''], ['#;(define x 1)', ''], ['(define-foo x 1)', '']]) {
  checks++;
  const got = new Grammar(grammarJson).tokenizeLine(text, null);
  const good = !got.state.stack.length &&
    got.tokens.filter(t => /newdef/.test(t.scope || '')).map(t => text.slice(t.start, t.end)).join() === names;
  if (!good) failures++;
  console.log((good ? 'ok   ' : 'FAIL ') + 'definitions in ' + text);
}
// --- grammars/c.json ---
const cGrammar = new Grammar(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'grammars', 'c.json'), 'utf8')));
function checkC(desc, good, details) {
  checks++;
  if (!good) failures++;
  console.log((good ? 'ok   ' : 'FAIL ') + 'C: ' + desc + (good ? '' : ': ' + JSON.stringify(details)));
}
const cScope = (text, part) => (cGrammar.tokenizeFlat(text).find(t => t.text === part) || {}).scope;
for (const [scope, list] of Object.entries({
  'constant.numeric.integer.c': '0 7 42 1u 1UL 1ull 1LLU 017 0xFFul 0b1010 1\'000\'000 0xAB\'CDu 5i64 0x4UI64 3wb',
  'constant.numeric.float.c': '1. .5 1.5f 1e10 1.e-3L .5E+2 0x1p3 0x1.8p-2f 0x.8P1 1.0f16 1.5dd',
  'invalid.illegal.number.c': '08 0xG 1.2.3 0b12 12ab 1..2 0x1.8 1e',
  'constant.character.c': "'a' '\\n' '\\'' '\"' '(' L'x' u8'a' '\\x41' 'ab'",
  'keyword.control.c': 'if else for while do switch case default break continue goto return',
  'keyword.other.c': 'static inline restrict struct union enum typedef volatile sizeof _Generic _Static_assert constexpr typeof',
  'keyword.type.c': 'int unsigned _Bool _Complex double void bool _BitInt',
  'keyword.type.library.c': 'size_t uint8_t int_fast16_t FILE va_list',
  'constant.language.c': 'NULL __func__ __LINE__ __VA_ARGS__ nullptr',
  'variable.other.c': 'x _y a1 L u8 ifx int8 caf\u00e9'
})) {
  const wrong = list.split(' ').filter(s => cScope('  = ' + s + ' ;', s) !== scope);
  checkC(scope, !wrong.length, wrong.map(s => [s, cGrammar.tokenizeFlat('  = ' + s + ' ;')]));
}
for (const [text, names] of [
    ['int main(void) {', 'main'], ['static const char *in_dir(const char *name)', 'in_dir'], ['int f(int a);', ''],
    ['int f(int /* x */ a);', ''], ['static int f(int a, // more;', 'f'], ['int f(void) { return 1; }', 'f'],
    ['main (int argc, char **argv)', 'main'], ['main(argc, argv)', 'main'], ['foo(1);', ''], ['ASSERT(x)', ''],
    ['return f(x)', ''], ['else if (x) {', ''], ['  int g(int a) {', ''], ['static int (*table[2])(void) = {', ''],
    ['__declspec(dllexport) int f(int a) {', 'f'], ['struct node *find(struct node *n) {', 'find'],
    ['#define MAX(a, b) ((a) > (b))', 'MAX'], ['#  define X', 'X'], ['  #define bool int', 'bool'], ['#undef X', ''],
    ['struct point {', 'point'], ['typedef struct point', 'point'], ['struct point;', ''], ['  struct point p;', ''],
    ['typedef unsigned int uint;', 'uint'], ['typedef int (*cmp_fn)(int, int);', 'cmp_fn'], ['typedef int fn(int);', 'fn'],
    ['typedef BOOL (WINAPI *set_fn)(HANDLE);', 'set_fn'], ['typedef int vec[3];', 'vec'], ['} node_t, *node_p;', 'node_t node_p'],
    ['static int count = 0;', 'count'], ['int a, b[2];', 'a'], ['extern int count;', ''], ['static const char *const names[] = {', 'names'],
    ['enum color { RED, GREEN = 2, BLUE };', 'color RED GREEN BLUE'], ['enum color\n{\n  RED, /* r */\n  GREEN = 1 << 2\n};\nint x;', 'color RED GREEN x'],
    ['typedef enum { A, B } ab;', 'A B ab'], ['enum color c = RED;', 'c'], ['enum color\nf(void)\n{', 'color f'],
    ['// int f(void) {', ''], ['/*\nint f(void) {\n*/', ''], ['"\\\nint f(void) {"', '']]) {
  const got = cGrammar.tokenizeFlat(text).filter(t => /newdef/.test(t.scope)).map(t => t.text).join(' ');
  checkC('definitions in ' + JSON.stringify(text), got === names, got);
}
const cOpen = text => cGrammar.tokenizeLine(text, null).state.stack.length;
checkC('a string without an end ends with its line', !cOpen('"abc') && cOpen('"abc\\') === 1 && !cOpen('"'), 0);
checkC('and one that goes on, in the next', cGrammar.tokenizeFlat('"a\\\nb" c').some(t => t.line === 2 && t.text === 'b' && /^string/.test(t.scope)) &&
       cScope('"a\\\n\nc', 'c') === 'variable.other.c', cGrammar.tokenizeFlat('"a\\\nb" c'));
checkC('line comments, too', !cOpen('//') && !cOpen('// a') && cOpen('// a \\') === 1, 0);
checkC('/* */ is not nested', cScope('/* /* */ x', 'x') === 'variable.other.c', 0);
checkC('no comments in strings', cScope('"/*" x "//" y', 'y') === 'variable.other.c', 0);
checkC('escapes and formats', cScope('"a\\tb"', '\\t') === 'constant.character.escape.c' && cScope('"a%-5.2fb"', '%-5.2f') === 'constant.character.escape.format.c' &&
       cScope('"a\\qb"', '\\q') === 'invalid.illegal.escape.c' && !cScope('"100% sure"', '% s'), 0);
checkC('directives', cScope('#include <a/*b.h>', '<a/*b.h>') === 'string.quoted.other.include.c' && cScope(' # ifdef X', '# ifdef') === 'keyword.control.directive.c' &&
       cScope('#if defined(X)', 'defined') === 'keyword.control.directive.c' && cScope("#error don't \"x", " don't \"x") === 'string.unquoted.c', 0);
checkC('files', cGrammar.matchesExtension('A.C') && cGrammar.matchesExtension('x.h') && !cGrammar.matchesExtension('x.cc') && !cGrammar.matchesExtension('x.scm'), 0);
checkC('comment markers and words', cGrammar.lineComment() === '//' && cGrammar.wordChars() === '' && cGrammar.comments().quotes === '"\'' && !cGrammar.comments().bars, cGrammar.comments());

// --- grammars/python.json and grammars/scan11.json ---
function language(file, name) {
  const g = new Grammar(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'grammars', file), 'utf8')));
  const check = (desc, good, details) => {
    checks++;
    if (!good) failures++;
    console.log((good ? 'ok   ' : 'FAIL ') + name + ': ' + desc + (good ? '' : ': ' + JSON.stringify(details)));
  };
  const scope = (text, part) => (g.tokenizeFlat(text).find(t => t.text === part) || {}).scope;
  return { g, check, scope,
    scopes: (lists, before, after) => {
      for (const [want, list] of Object.entries(lists)) {
        const wrong = list.split(' ').filter(s => scope(before + s + after, s) !== want);
        check(want, !wrong.length, wrong.map(s => [s, g.tokenizeFlat(before + s + after)]));
      }
    },
    definitions: list => {
      for (const [text, names] of list) {
        const got = g.tokenizeFlat(text).filter(t => /newdef/.test(t.scope)).map(t => t.text).join(' ');
        check('definitions in ' + JSON.stringify(text), got === names, got);
      }
    },
    // the brackets that count, and whether anything stays open
    code: text => {
      let state = null, out = '';
      for (const line of text.split('\n')) {
        const r = g.tokenizeLine(line, state);
        for (const i of Highlight.brackets(r.tokens)) out += line[i];
        state = r.state;
      }
      return out + (state.stack.length ? ' open' : '');
    } };
}
const py = language('python.json', 'Python');
py.scopes({
  'constant.numeric.integer.python': '0xFF 0b1_0 0o17',
  'constant.numeric.python': '0 1_000 1.5 .5 1. 1e-3 2.5e+3j 3j',
  'invalid.illegal.number.python': '12ab 0xG 1__0',
  'keyword.control.python': 'if elif else for while def class return yield lambda not in is async await',
  'constant.language.python': 'None ... NotImplemented',
  'variable.other.python': 'x _y self match case type caf\u00e9 iffy'
}, '  z = ', ' ;');
py.definitions([['def f(x):', 'f'], ['  async def g(self): pass', 'g'], ['class A(B):', 'A'], ['X = 1', 'X'], ['X: int = 1', 'X'], ['x == 1', ''],
  ['  y = 1', ''], ['x += 1', ''], ['f(a=1)', ''], ['type T[X] = int', 'T'], ['# def f(x):', ''], ['"""\ndef f(x):\n"""', '']]);
py.check('match and case are keywords only in front of a pattern', py.scope('match x:', 'match') === 'keyword.control.python' && py.scope('  case [1, *r] if r: pass', 'case') === 'keyword.control.python' &&
  py.scope('match = 1', 'match') !== 'keyword.control.python' && py.scope('match(1)', 'match') === 'variable.other.python', 0);
py.check('brackets in strings do not count', py.code('f("(", \'[\', r"\\\\", b"{") # (') === '()', py.code('f("(", \'[\', r"\\\\", b"{") # ('));
py.check('nor in those of several lines', py.code('"""(\n" [ \'\'\' \\""" {\n""" + (1)') === '()' && py.code("'''\n(") === ' open', 0);
py.check('a string without an end ends with its line', py.code('"(\n(') === '(' && py.code('"(\\\n("[]') === '[]', 0);
py.check('in raw strings a \\ still hides the quote', py.code('r"\\"(" + ()') === '()', 0);
py.check('f-strings have code in { }', py.code('f"({x[1]:>{w}}) {{(}} {f(\'(\')}"') === '{[]{}}{()}' && py.scope('f"{x}"', 'x') === 'variable.other.python', py.code('f"({x[1]:>{w}}) {{(}} {f(\'(\')}"'));
py.check('also with the same quotes inside, and in several lines', py.code('f"{d["k"]}" + []') === '{[]}[]' && py.code('f"""{x\n + 1} ("""') === '{}', 0);
py.check('an unfinished one ends with its line', py.code('f"{x[\n()') === '{[()', py.code('f"{x[\n()'));
py.check('decorators', py.scope('  @a.b(c)', '@a.b') === 'keyword.control.directive.python' && !/directive/.test(py.scope('x = a @ b', 'b')), 0);
py.check('files, comments, words', py.g.matchesExtension('x.PY') && py.g.lineComment() === '#' && !py.g.blockComments().length && py.g.wordChars() === '', 0);

const s11 = language('scan11.json', 'Scan-11');
s11.scopes({
  'constant.numeric.scan11': '0 12 1.5 2i 1.5e10 #xFF #e#x1F #b101 .5 inf.0',
  'keyword.control.scan11': 'fn if then else case of cond do let letrec in label for until guard on handle rules',
  'keyword.operator.scan11': 'and or not quo rem div mod eq eqv',
  'constant.language.boolean.true.scan11': 'true #t',
  'constant.language.boolean.false.scan11': 'false #f',
  'constant.language.quoted.scan11': "RED HTTP_NOT_FOUND Camel \\'foo",
  'constant.character.scan11': "'a' '(' '\"' '\\'' '\\x41;' '\u03bb' \\#\\(",
  'variable.other.escaped.scan11': '\\@$^%:*.M \\*1/2 \\+',
  'variable.other.pipequoted.scan11': '\\|a(b|',
  'variable.other.scan11': 'x is_null letter x2 _'
}, 'f(', ' )');
s11.definitions([['val f(x) = x', 'f'], ['val x = 1', 'x'], ['let val y = 1 in y', 'y'], ['let (q, r) = g(x)', 'q, r'], ['label loop(i = 1):', 'loop'], ['syntax pif = rules of {', 'pif'],
  ['parameter p = 1', 'p'], ['record point { x; mutable y }', 'point'], ['val \\*h* = 1', '\\*h*'], ['       odd(n) = n > 0', 'odd'], ['  x = 0 -> 1', ''], ['if x == 1 then', ''], ['-- val f(x) = 1', '']]);
s11.check('comments nest', s11.code('{- ( {- [ -} ( -} ()') === '()' && s11.code('{- {- -}') === ' open' && s11.g.blockComments()[0].nested && s11.g.lineComment() === '--', 0);
s11.check('- - and -> are no comments', s11.scope('x - -y', 'y') === 'variable.other.scan11' && s11.scope('x -> y', 'y') === 'variable.other.scan11', 0);
s11.check('brackets in strings and characters do not count', s11.code('f(\'(\', "[", #"{", \'\\\'\', "a\\"(") -- )') === '()', 0);
s11.check('those of Scheme data do, except in what Scheme has for characters and symbols', s11.code("\\'(a (b) #\\( \"(\" |(| ) + \\#u8(1)") === '(())()', s11.code("\\'(a (b) #\\( \"(\" |(| ) + \\#u8(1)"));
s11.check('strings can go on', s11.scope('"a \\\n  b" c', 'c') === 'variable.other.scan11', 0);
s11.check('words of imports', s11.scope('import a.b exposing (c as d)', 'as') === 'keyword.control.scan11' && s11.scope('f(as)', 'as') === 'variable.other.scan11', 0);
s11.check('files', s11.g.matchesExtension('a.s11') && !s11.g.matchesExtension('a.scm'), 0);

checkBlocks('none in a language without them', { patterns: [{ begin: '"', end: '"', name: 'string.x' }] }, '');

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
