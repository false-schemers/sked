/* search-test.js — Node tests for ui/search.js
 * Usage: node test/search-test.js
 * Exits non-zero on failure. */
'use strict';
const fs = require('fs');
const path = require('path');
const Search = require(path.join(__dirname, '..', 'ui', 'search.js'));
const scheme = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'grammars', 'scheme.json'), 'utf8')).wordChars;

let checks = 0, failures = 0;
function eq(desc, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'ok   ' : 'FAIL ') + desc + (ok ? '' : ': got ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)));
}
// options: c = match case, w = whole word, r = regular expression, s = Scheme
const query = (needle, o) => ({ needle, matchCase: /c/.test(o), wholeWord: /w/.test(o), regexp: /r/.test(o),
                                wordChars: /s/.test(o) ? scheme : '' });
const find = (needle, o, text) => {
  const r = Search.findAll(query(needle, o || ''), text);
  return r.error || r.starts.map((s, i) => s + '-' + r.ends[i]).join(' ');
};
const replace = (needle, o, text, by, pos) => {
  const r = Search.replaceAll(query(needle, o || ''), text, by, pos || 0);
  return pos === undefined ? r.text : [r.text, r.pos, r.count];
};

eq('ignores case', find('ab', '', 'ab AB xAb'), '0-2 3-5 7-9');
eq('match case', find('ab', 'c', 'ab AB xAb'), '0-2');
eq('nothing to find', find('', '', 'abc'), '');
eq('no match', find('q', '', 'abc'), '');
eq('matches do not overlap', find('aa', 'c', 'aaaaa'), '0-2 2-4');
eq('special characters are literal', find('a.(*$', '', 'abc a.(*$'), '4-9');
eq('a letter that grows in lowercase shifts nothing', find('x', '', '\u0130\u0130x'), '2-3');
eq('letters of any alphabet ignore case', find('\u0416', '', '\u0436\u0416'), '0-1 1-2');

eq('whole word in plain text', find('list', 'w', 'list lists (list) list-x a_list list2 LIST'), '0-4 12-16 18-22 38-42');
eq('whole word in Scheme', find('list', 'ws', 'list->x (list) make-list list? \'list list!'), '9-13 32-36');
eq('all listed characters continue a Scheme word',
   '!$%&*+-./:<=>?@^_~'.split('').filter(c => find('x', 'ws', 'x' + c) || find('x', 'ws', c + 'x')).join(''), '');
eq('others end it', '()[]{}\'"`,;|# \t\n'.split('').filter(c => find('x', 'ws', c + 'x' + c) !== '1-2').join(''), '');
eq('digits too continue it', find('x', 'ws', 'x1 1x x'), '6-7');
eq('a Scheme symbol is a whole word', find('list->vector', 'ws', '(list->vector x) (list->vector2)'), '1-13');
eq('so is an operator', find('+', 'ws', '(+ 1 2) (++ a+b)'), '1-2');
eq('letters of any alphabet are word characters', find('\u0436', 'w', '\u0436\u0436 \u0436'), '3-4');
eq('punctuation at the ends needs no word edge', find('(define', 'w', '((define x) (defined)'), '1-8');
eq('whole word with a regular expression', find('a|ab', 'wr', 'ab a abc'), '0-2 3-4');

eq('regular expression', find('\\d+', 'r', 'a12 b3'), '1-3 5-6');
eq('^ and $ work per line', find('^b$', 'r', 'a\nb\nb'), '2-3 4-5');
eq('empty matches', find('^', 'r', 'a\n\nb'), '0-0 2-2 3-3');
eq('empty matches step over whole characters', find('q*', 'r', '\u{1F600}a'), '0-0 2-2 3-3');
eq('across lines', find('a\\nb', 'r', 'a\nb'), '0-3');
eq('a needless backslash is accepted', find('\\-\\"', 'r', 'x-"'), '1-3');
eq('also for whole words', find('a\\-', 'wr', 'xa- a-'), '4-6');
eq('invalid expression', /unterminated|group/i.test(find('(', 'r', 'x(')), true);
eq('no way out of the pattern', find('a)|(b', 'wr', 'a b') !== '0-1 2-3', true);

eq('replace all', replace('a', '', 'a-A-b', 'xy'), 'xy-xy-b');
eq('literal replacement', replace('a', '', 'a', '$&\\n$1'), '$&\\n$1');
eq('groups', replace('(\\w+) (\\w+)', 'r', 'one two', '$2 $1 $& $0 $$ $3 $12'), 'two one one two one two $ $3 one2');
eq('named groups', replace('(?<n>a)', 'r', 'ab', '[$<n>]$<m>'), '[a]$<m>b');
eq('a group that took no part', replace('(x)?b', 'r', 'ab', '<$1>'), 'a<>');
eq('new line, tab, backslash', replace(',', 'r', 'a,b', '\\n\\t\\\\n'), 'a\n\t\\nb');
eq('empty matches can be replaced', replace('^', 'r', 'a\nb', '; '), '; a\n; b');
eq('caret after a match moves along', replace('a', '', 'a a b', 'xyz', 4), ['xyz xyz b', 8, 2]);
eq('caret before it stays', replace('b', '', 'a b', 'xyz', 1), ['a xyz', 1, 1]);
eq('caret inside goes to its end', replace('abc', '', '-abc-', 'x', 2), ['-x-', 2, 1]);
eq('single replacement sees its surroundings',
   Search.replacementAt(query('(?<=a)(b)', 'r'), 'bab', '<$1>', 2), '<b>');

console.log(`\n${checks - failures}/${checks} search checks passed`);
process.exit(failures ? 1 : 0);
