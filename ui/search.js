/* search.js — the search engine behind the find bar: finding, counting and
 * replacing in a text, without any user interface.
 *
 * Works in the browser (window.Search), in Node (module.exports, see
 * test/search-test.js) and as a Web Worker: app.js runs regular expressions
 * in a worker, because one like (a+)+b can take forever and a worker can be
 * stopped.
 *
 * A query is { needle, matchCase, wholeWord, regexp, wordChars }. wordChars
 * lists what belongs to a word besides letters, digits and the underscore;
 * the grammar files provide it. */
(function (global) {
  'use strict';

  function escapeRegExp(s) { return s.replace(/[\\^$.*+?()[\]{}|\/]/g, '\\$&'); }

  // A character of a word, as the source of a regular expression.
  function wordClass(wordChars, unicode) {
    var extra = (wordChars || '').replace(/[\\\]\[^-]/g, '\\$&');
    return '[' + (unicode ? '\\p{L}\\p{M}\\p{N}_'
                          : '\\w\\u00AA\\u00B5\\u00BA\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u1FFF\\u2C00-\\uD7FF') +
           extra + ']';
  }

  // Ctrl+Right and Ctrl+Left: the next or previous start of a word or of a
  // group of other characters, or end of a line.
  function wordStop(text, pos, back, wordChars) {
    var word = wordClass(wordChars, true);
    if (!back) {
      var re = text.charAt(pos) === '\n' ? /\n[^\S\n]*/y
        : new RegExp('(?:' + word + '+|(?:(?!' + word + ')\\S)+|)[^\\S\\n]*', 'uy');
      re.lastIndex = pos;
      re.test(text);
      return re.lastIndex;
    }
    var isWord = new RegExp(word, 'u');
    var before = function (p) { // the character before p, maybe a surrogate pair
      var two = text.slice(Math.max(0, p - 2), p);
      return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(two) ? two : two.slice(-1);
    };
    var kind = function (c) { return !c || c === '\n' ? 'end' : /\s/.test(c) ? 'blank' : isWord.test(c) ? 'word' : 'other'; };
    var p = pos, c = before(p);
    while (kind(c) === 'blank') { p -= c.length; c = before(p); }
    var k = kind(c);
    if (k === 'end') return Math.max(0, p - 1); // the end of the line above
    while (kind(c) === k) { p -= c.length; c = before(p); }
    return p;
  }

  // Matches between two characters unless both belong to a word. Around a
  // pattern this finds whole words, and still finds "(define" or "x)".
  function edge(wordChars, unicode) {
    var w = wordClass(wordChars, unicode);
    return '(?:(?<!' + w + ')|(?!' + w + '))';
  }

  // -> { re } or { error }. ^ and $ match at every line.
  function compile(q) {
    var flags = q.matchCase ? 'gm' : 'gim';
    var src = q.regexp ? q.needle : escapeRegExp(q.needle);
    var unicode = true;
    try {
      new RegExp(src, flags + 'u');
    } catch (e) {
      // the u flag is strict about needless backslashes, as in \- or \"
      unicode = false;
      try {
        new RegExp(src, flags);
      } catch (e2) {
        return { error: String(e2.message).replace(/^.*\/[a-z]*: /, '') };
      }
    }
    if (q.wholeWord) {
      var b = edge(q.wordChars, unicode);
      src = b + '(?:' + src + ')' + b;
    }
    return { re: new RegExp(src, flags + (unicode ? 'u' : '')) };
  }

  // Calls fn(match) for all matches, in order; they never overlap.
  function each(re, text, fn) {
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      fn(m);
      if (m[0] === '') { // step over one character, which may be a surrogate pair
        var c = text.charCodeAt(re.lastIndex);
        re.lastIndex += re.unicode && c >= 0xD800 && c < 0xDC00 ? 2 : 1;
      }
    }
  }

  // -> { starts, ends } or { error }
  function findAll(q, text) {
    var starts = [], ends = [];
    if (!q.needle) return { starts: starts, ends: ends };
    if (q.matchCase && !q.regexp && !q.wholeWord) { // the fast way
      var n = q.needle.length;
      for (var p = text.indexOf(q.needle); p !== -1; p = text.indexOf(q.needle, p + n)) {
        starts.push(p);
        ends.push(p + n);
      }
      return { starts: starts, ends: ends };
    }
    var c = compile(q);
    if (c.error) return c;
    each(c.re, text, function (m) {
      starts.push(m.index);
      ends.push(m.index + m[0].length);
    });
    return { starts: starts, ends: ends };
  }

  // The replacement for match m. In regular expressions $1..$99, $<name>, $&
  // (or $0) stand for what was found, $$ for a dollar sign, \n, \t and \\ for
  // a new line, a tab and a backslash.
  function expand(q, template, m) {
    if (!q.regexp) return template;
    return template.replace(/\\([nt\\])|\$(?:([$&])|<([^>]*)>|(\d\d?))/g, function (all, esc, sign, name, num) {
      if (esc) return esc === 'n' ? '\n' : esc === 't' ? '\t' : '\\';
      if (sign) return sign === '$' ? '$' : m[0];
      if (name !== undefined) return m.groups && name in m.groups ? m.groups[name] || '' : all;
      if (+num < m.length) return m[+num] || '';
      if (num.length === 2 && +num[0] < m.length) return (m[+num[0]] || '') + num[1];
      return all;
    });
  }

  // The replacement for the match known to be at start, or null.
  function replacementAt(q, text, template, start) {
    if (!q.regexp) return template;
    var c = compile(q);
    if (c.error) return null;
    c.re.lastIndex = start;
    var m = c.re.exec(text);
    return m && m.index === start ? expand(q, template, m) : null;
  }

  // -> { text, count, pos } or { error }; pos is where the caret at the given
  // position ends up.
  function replaceAll(q, text, template, pos) {
    var c = q.needle ? compile(q) : { error: '' };
    if (!c.re) return c;
    var out = [], last = 0, count = 0, delta = 0, newPos = pos;
    each(c.re, text, function (m) {
      var end = m.index + m[0].length;
      var rep = expand(q, template, m);
      out.push(text.slice(last, m.index), rep);
      last = end;
      count++;
      if (end <= pos) newPos = pos + delta + rep.length - m[0].length;
      else if (m.index < pos) newPos = m.index + delta + rep.length;
      delta += rep.length - m[0].length;
    });
    out.push(text.slice(last));
    return { text: out.join(''), count: count, pos: newPos };
  }

  var api = { wordClass: wordClass, wordStop: wordStop, escapeRegExp: escapeRegExp, findAll: findAll, replacementAt: replacementAt, replaceAll: replaceAll };

  if (typeof WorkerGlobalScope !== 'undefined' && global instanceof WorkerGlobalScope) {
    global.onmessage = function (e) {
      var d = e.data;
      global.postMessage(d.op === 'replace' ? replaceAll(d.query, d.text, d.template, d.pos)
                                            : findAll(d.query, d.text));
    };
  } else if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.Search = api;
})(typeof self !== 'undefined' ? self : globalThis);
