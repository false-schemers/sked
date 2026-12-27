/*
 * characters.js — the characters of Edit > Insert Character.
 *
 * They are configured in the section [characters] of ~/.skedrc, a line each:
 *
 *   <key> = <one character, or two: a pair> (<what the panel shows instead>)
 *
 * parse() reads these lines. DEFAULTS is the set for a config file without that
 * section; src/config.c has a copy (test/characters-test.js compares them).
 * No DOM here: the panel is in app.js.
 */
(function (global) {
  'use strict';

  // key, characters, name, what the panel shows; null starts a new row
  var TABLE = [
    ['m', '\u2014', 'em dash'],
    ['n', '\u2013', 'en dash'],
    ['.', '\u2026', 'ellipsis'],
    ['b', '\u2022', 'bullet'],
    ['s', '\u00A7', 'section sign'],
    ['k', '\u00A0', 'no-break space', 'nbsp'],
    ['t', '\t', 'tab', 'Tab'],
    null,
    ["'", '\u201C\u201D', 'double quotes'],
    ['q', '\u2018\u2019', 'single quotes'],
    ['f', '\u00AB\u00BB', 'angle quotes'],
    ['[', '\u201C', 'left double quote'],
    [']', '\u201D', 'right double quote'],
    ['`', '\u2018', 'left single quote'],
    [',', '\u2019', 'right single quote, apostrophe'],
    null,
    ['x', '\u00D7', 'multiplication sign'],
    ['/', '\u00F7', 'division sign'],
    ['=', '\u2260', 'not equal'],
    ['-', '\u2212', 'minus sign'],
    ['p', '\u00B1', 'plus-minus sign'],
    ['l', '\u2264', 'less than or equal'],
    ['g', '\u2265', 'greater than or equal'],
    ['w', '\u2248', 'almost equal'],
    ['i', '\u221E', 'infinity'],
    ['r', '\u221A', 'square root'],
    ['z', '\u2211', 'sum'],
    ['j', '\u222B', 'integral'],
    ['o', '\u00B0', 'degree sign'],
    null,
    ['4', '\u2190', 'left arrow'],
    ['6', '\u2192', 'right arrow'],
    ['8', '\u2191', 'up arrow'],
    ['2', '\u2193', 'down arrow'],
    ['a', '\u03B1', 'alpha'],
    ['d', '\u0394', 'capital delta'],
    ['3', '\u03C0', 'pi'],
    ['u', '\u00B5', 'micro sign'],
    ['e', '\u20AC', 'euro sign'],
    ['c', '\u00A9', 'copyright sign']
  ];

  function code(ch) {
    var hex = ch.codePointAt(0).toString(16).toUpperCase();
    return 'U+' + ('000' + hex).slice(-Math.max(4, hex.length));
  }
  function codes(text) { return Array.from(text).map(code).join(' '); }

  var NAMES = Object.create(null);
  var DEFAULTS = TABLE.map(function (row) {
    if (!row) return '';
    NAMES[row[1]] = row[2];
    return row[0] + ' = ' + (row[3] ? code(row[1]) + ' (' + row[3] + ')' : row[1]);
  });

  // What a reader sees as one character can be several: e and an accent
  function split(text) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter().segment(text), function (s) { return s.segment; });
    }
    return Array.from(text);
  }

  // The right side of a line: { parts: 1 or 2 characters, label }, or null
  function parseValue(value) {
    var m = value.match(/^(.+?)\s+\((.+)\)$/), text = '';
    var words = (m ? m[1] : value).split(/\s+/);
    for (var i = 0; i < words.length; i++) {
      var u = words[i].match(/^U\+([0-9a-f]{1,6})$/i), n = u && parseInt(u[1], 16);
      // a text field cannot hold these
      if (u && (!n || n === 13 || n > 0x10FFFF || n >= 0xD800 && n < 0xE000)) return null;
      text += u ? String.fromCodePoint(n) : words[i];
    }
    var parts = split(text);
    if (!text || parts.length > 2) return null;
    return { parts: parts, label: m ? m[2] : /^[\s\p{C}]+$/u.test(text) ? codes(text) : text };
  }

  // V opens and closes the panel; Shift makes no difference for letters
  function normalKey(ch) { return ch.toLowerCase(); }

  /* The lines of the section: { rows: [[{ key, parts, label, info }]], skipped:
     how many lines make no sense }. If a key is there twice, the last one
     counts. */
  function parse(lines) {
    var rows = [[]], skipped = 0;
    (lines || []).forEach(function (line) {
      line = String(line).trim();
      if (!line) { rows.push([]); return; }
      if (line.charAt(0) === '#' || line.charAt(0) === ';') return;
      var first = Array.from(line)[0], rest = line.slice(first.length).trim(), key = normalKey(first);
      var value = rest.charAt(0) === '=' ? parseValue(rest.slice(1).trim()) : null;
      if (!value || key === 'v') { skipped++; return; }
      rows = rows.map(function (row) { return row.filter(function (c) { return c.key !== key; }); });
      var text = value.parts.join('');
      rows[rows.length - 1].push({ key: key, parts: value.parts, label: value.label,
                                   info: codes(text) + (NAMES[text] ? '  ' + NAMES[text] : '') });
    });
    return { rows: rows.filter(function (row) { return row.length; }), skipped: skipped };
  }

  // Which character a key press means: that of the key, whatever Shift and Alt
  // do to a letter. If the press gives no ASCII character (another alphabet, a
  // dead key, Option on a Mac), it is what a US keyboard has there.
  var PLACES = { Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: "'",
                 Backquote: '`', Comma: ',', Period: '.', Slash: '/' };
  function keyOf(e, has) {
    var key = e.key.length <= 2 ? normalKey(e.key) : '';
    if (key && has(key) || /^[!-~]$/.test(key)) return key;
    var m = /^(?:Key|Digit)(.)$/.exec(e.code || '');
    return m ? m[1].toLowerCase() : PLACES[e.code] || key;
  }

  var api = { DEFAULTS: DEFAULTS, parse: parse, keyOf: keyOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Characters = api;
})(typeof window !== 'undefined' ? window : this);
