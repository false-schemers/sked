/* characters-test.js — Node tests for ui/characters.js: the section
 * [characters] of the config file and the keys of the panel.
 * Usage: node test/characters-test.js
 * Exits non-zero on failure. */
'use strict';
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..');
const C = require(path.join(root, 'ui', 'characters.js'));

let checks = 0, failures = 0;
function eq(desc, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': got ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)));
}
const one = line => { const c = C.parse([line]).rows[0]; return c ? [c[0].key, c[0].parts.join('|'), c[0].label] : null; };

// ---- the default set ----
const set = C.parse(C.DEFAULTS), all = [].concat(...set.rows);
eq('the default set has no mistakes', [set.skipped, all.length], [0, C.DEFAULTS.filter(l => l).length]);
eq('all of it has names', all.filter(c => !/^U\+\S+( U\+\S+)?  \w/.test(c.info)).map(c => c.key), []);
eq('none of its keys needs Shift', all.filter(c => !/^[a-z0-9`\-=[\]\\',./]$/.test(c.key)).map(c => c.key), []);
const source = fs.readFileSync(path.join(root, 'src', 'config.c'), 'utf8');
const list = source.slice(source.indexOf('CHARACTERS[] = {'), source.indexOf('};', source.indexOf('CHARACTERS[] = {')));
const inC = Array.from(list.matchAll(/^ {4}"((?:[^"\\]|\\.)*)",?$/gm), m => Buffer.from(
  m[1].replace(/\\([0-7]{3}|.)/g, (_, e) => e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : e), 'latin1').toString('utf8'));
eq('src/config.c has the same set', inC, C.DEFAULTS);

// ---- lines ----
eq('a character', one('m = \u2014'), ['m', '\u2014', '\u2014']);
eq('spaces do not matter', one('  m=\u2014  '), ['m', '\u2014', '\u2014']);
eq('capitals are small letters', one('M = \u2014'), ['m', '\u2014', '\u2014']);
eq('the key =', one('= = \u2260'), ['=', '\u2260', '\u2260']);
eq('the key [', one('[ = \u201C'), ['[', '\u201C', '\u201C']);
eq('a pair', one('q = \u2018\u2019'), ['q', '\u2018|\u2019', '\u2018\u2019']);
eq('codes', one('f = U+00AB u+bb'), ['f', '\u00AB|\u00BB', '\u00AB\u00BB']);
eq('what the panel shows', one('t = U+0009 (Tab)'), ['t', '\t', 'Tab']);
eq('a pair of parentheses', one('b = ()'), ['b', '(|)', '()']);
eq('and with a label', one('b = () (parens)'), ['b', '(|)', 'parens']);
eq('one parenthesis', one('b = ('), ['b', '(', '(']);
eq('an invisible character shows its code', one('0 = U+200B'), ['0', '\u200B', 'U+200B']);
eq('a character beyond 16 bits is one', one('h = \u{1F600}'), ['h', '\u{1F600}', '\u{1F600}']);
eq('a letter with an accent of its own is one', one('h = e\u0301'), ['h', 'e\u0301', 'e\u0301']);
eq('rows and comments', C.parse(['# x', 'a = 1', '', '', '; y', 'b = 2', 'c = 3', '']).rows.map(r => r.length), [1, 2]);
eq('the last line of a key counts', C.parse(['a = 1', 'b = 2', 'A = 3']).rows[0].map(c => c.key + c.parts[0]), ['b2', 'a3']);
eq('lines that make no sense are counted', C.parse(['a', 'a =', 'ab = c', 'a = xyz', 'v = 1', 'a = U+D800', 'a = U+0000', 'a = U+110000', 'a = 1']).skipped, 8);

// ---- keys ----
const has = k => 'mv[4'.includes(k);
eq('Shift and Alt make no difference', ['m', 'M'].map(k => C.keyOf({ key: k, code: 'KeyM' }, has)), ['m', 'm']);
eq('the letter counts, not the place', C.keyOf({ key: 'm', code: 'Semicolon' }, has), 'm');
eq('except in other alphabets', C.keyOf({ key: '\u044C', code: 'KeyM' }, has), 'm');
eq('on a Mac with Option', C.keyOf({ key: '\u221A', code: 'KeyV' }, has), 'v');
eq('for a dead key', C.keyOf({ key: 'Dead', code: 'Backquote' }, has), '`');
eq('a letter of another alphabet can be a key', C.keyOf({ key: '\u044C', code: 'KeyM' }, k => k === '\u044C'), '\u044C');

console.log('\n' + (checks - failures) + '/' + checks + ' character checks passed');
process.exit(failures ? 1 : 0);
