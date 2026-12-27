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
checkBlocks('none in a language without them', { patterns: [{ begin: '"', end: '"', name: 'string.x' }] }, '');

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
