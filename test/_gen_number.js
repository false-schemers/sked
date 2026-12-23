'use strict';
// Builds correct R7RS number regexes, validates them against a corpus,
// then writes them into grammars/scheme.json (repository.number.patterns).
const fs = require('fs');
const path = require('path');
const gpath = path.join(__dirname, '..', 'grammars', 'scheme.json');
const grammar = JSON.parse(fs.readFileSync(gpath, 'utf8'));

// --- R7RS-ish number grammar -------------------------------------------
// <complex R> -> <real R> | <real R> @ <real R> | <real R>? <sign> <ureal R>? i
// <real R>    -> <sign>? ( inf.0 | nan.0 | <ureal R> )
// <ureal R>   -> <uint R> | <uint R> / <uint R> | <decimal>   (decimal only for R=10)
function buildNumberSource(d, isDecimal, withPrefix) {
  const sign = '[+-]';
  const uint = d + '+';
  const exp = isDecimal ? '(?:[eE][+-]?[0-9]+)?' : '';
  const decimal = isDecimal
    ? '(?:' + uint + exp + '|\\.[0-9]+' + exp + '|[0-9]+\\.[0-9]*' + exp + ')'
    : null;
  const ureal = isDecimal
    ? '(?:' + decimal + '|' + uint + '\\/' + uint + ')'
    : '(?:' + uint + '|' + uint + '\\/' + uint + ')';
  const special = '(?:inf|nan)\\.0';
  const real = sign + '?(?:' + special + '|' + ureal + ')';
  const imag = sign + '(?:' + special + '|' + ureal + ')?i';
  const imagUnsigned = ureal + 'i'; // permissive: 4i, #xffi (many Schemes accept this)
  const complex = '(?:' + real + '?' + imag + '|' + imagUnsigned + '|' + real + '@' + real + '|' + real + ')';
  const exactness = '(?:#e|#i)?';
  const radix = isDecimal ? '(?:#d)?' : null;
  const prefix = isDecimal
    ? '(?:' + exactness + radix + '|' + radix + exactness + ')'
    : '(?:' + exactness + withPrefix + '|' + withPrefix + exactness + ')';
  // identifier chars must not precede/follow (Scheme tokens are delimiter-separated)
  const lb = '(?<![a-zA-Z0-9!$%&*/:<=>?@^_~.+\\-])';
  const la = '(?=$|[\\s()\\[\\]{}"\';\\x60])';
  return lb + prefix + complex + la;
}

const sources = {
  dec: buildNumberSource('[0-9]', true, null),
  hex: buildNumberSource('[0-9a-fA-F]', false, '#x'),
  oct: buildNumberSource('[0-7]', false, '#o'),
  bin: buildNumberSource('[01]', false, '#b'),
};

const tests = {
  dec: ['42', '22/7', '22/7+4i', '+i', '-i', '+inf.0', '-inf.0', '-nan.0', '+nan.0',
        '+inf.0i', '-nan.0i', '#e12', '#e4/17-6.53i', '#e1e-63', '.4567', '.67e-9',
        '634e4', '76.', '+42.5', '-3.14e-2', '3@4', '1/2+3/4i', '123.456@789.012',
        '#d123', '#i3.5'],
  hex: ['#x17', '#xface', '#x#ideadbeef', '#i#xface', '#xdeadbeef@cafe', '#xffi', '#x123',
        '#x#idead-facei'],
  oct: ['#o12357', '#o777', '#o123@456'],
  bin: ['#b101', '#b1101', '#e#b00010101011110@110', '#i#b1010'],
};
const negatives = ['baz541', 'foo42', '22/7foo', 'lambda', 'define', '+', '-', '..', 'abc',
                   '123abc', '1.2.3', '#x', '#', '#t', '#f', '#d', 'i', '4foo'];

let ok = true;
const res = {};
for (const k of Object.keys(sources)) {
  res[k] = new RegExp(sources[k], 'd');
  for (const t of tests[k]) {
    const m = res[k].exec(t);
    if (!m || m[0] !== t) {
      ok = false;
      console.log('FAIL', k, JSON.stringify(t), '->', m ? JSON.stringify(m[0]) : null);
    }
  }
}
// negatives: no family may match any negative string in full (searched at pos 0)
for (const t of negatives) {
  for (const k of Object.keys(res)) {
    const m = res[k].exec(t);
    if (m && m.index === 0 && m[0].length > 0) {
      ok = false;
      console.log('FAIL negative', JSON.stringify(t), 'matched by', k, 'as', JSON.stringify(m[0]));
    }
  }
}
console.log('all number checks passed:', ok);

if (ok) {
  grammar.repository.number.patterns = Object.keys(sources).map(k => ({
    match: sources[k], name: 'constant.numeric.scheme'
  }));
  fs.writeFileSync(gpath, JSON.stringify(grammar, null, 2) + '\n');
  console.log('wrote number patterns to', gpath);
}
