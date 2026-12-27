/*
 * indent.js — the rules of Auto Indent (zero dependencies)
 *
 * They add the least indentation that makes sense, because adding a space is
 * easier than noticing and deleting one: a new line starts where the line
 * before it in the same bracket does; only the first line in a bracket needs
 * a rule. The grammar file says which ("indent"):
 *   "lisp"    two columns after ( and a name, else one; after the names listed in
 *             "indentAlign" below their first operand, if it is there; after [,
 *             which is no call but a clause or binding, below its first item
 *   "braces"  one indent more than the statement with the bracket, or below the
 *             first item of { item, item; after the end of a statement, where
 *             that statement started
 *   "lines"   where the statement before starts, also outside of brackets. More
 *             keys: "indentAfter", a pattern for the statement so far after
 *             which it is one indent more; "unindentAfter", one for those after
 *             which it is less; "separator", what ends a statement that can
 *             take several lines; "barsAfter", after which { ... } has clauses
 *             that start with a | below the {; "blockAfter", what starts a block
 *             without brackets, whose lines start below its first item;
 *             "restartAfter", after how many empty lines column 0 is next;
 *             "blockFrom", how statements start that have a block after a :
 * Except for the last, outside of all brackets a line starts at column 0.
 *
 * All functions take a document:
 *   { text, starts: offsets of its lines, real: which characters are real
 *     brackets, state: function (line) -> state of the colorizer at its start,
 *     grammar, size: spaces per indent, tabSize }
 * and return blanks for the start of a line, or null: do nothing special;
 * only blocks() returns what blocks without brackets there are.
 *
 * Works in the browser (window.Indent) and in Node (module.exports).
 */
(function (global) {
  'use strict';

  var CLOSERS = ')]}';

  function lineAt(doc, pos) {
    var lo = 0, hi = doc.starts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (doc.starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function lineText(doc, line) {
    return doc.text.slice(doc.starts[line], line + 1 < doc.starts.length ? doc.starts[line + 1] - 1 : doc.text.length);
  }

  function lead(doc, line) { return /^[ \t]*/.exec(lineText(doc, line))[0]; }

  function width(doc, blanks) {
    var w = 0;
    for (var i = 0; i < blanks.length; i++) w += blanks.charAt(i) === '\t' ? doc.tabSize - w % doc.tabSize : 1;
    return w;
  }

  // As wide as s, whose tabs stay tabs.
  function blank(s) { return s.replace(/[^\t]/g, ' '); }

  function braces(doc) { return doc.grammar.json.indent === 'braces'; }
  function lines(doc) { return doc.grammar.json.indent === 'lines'; }

  function matches(pattern, text) { return !!pattern && new RegExp(pattern).test(text); }

  // 'string' or 'comment' if the colorizer is in one that goes on, or ''.
  // Strings with """ (string.quoted... .block) are mostly text, like comments.
  function inside(state) {
    for (var i = state.stack.length - 1; i >= 0; i--) {
      if (/^source/.test(state.stack[i].rule.name || '')) return ''; // code in a string, as in `${x}`
      var kind = /^(string|comment)(?:.*\.(block))?/.exec(state.stack[i].rule.name || '');
      if (kind) return kind[2] ? 'comment' : kind[1];
    }
    return '';
  }

  // Does this line not count: no code of its own, but the inside of a comment
  // or string, or # something in C?
  function skipped(doc, line) {
    return !!inside(doc.state(line)) || braces(doc) && /^\s*#/.test(lineText(doc, line));
  }

  // The first `end` characters of a line, with blanks for comments and " for
  // what is in literals, except for blanks and brackets.
  function code(doc, line, end) {
    if (braces(doc) && skipped(doc, line) && !inside(doc.state(line))) return '';
    var out = '', text = lineText(doc, line).slice(0, end);
    doc.grammar.tokenizeLine(text, doc.state(line)).tokens.forEach(function (t) {
      out += new Array(t.start - out.length + 1).join(' ');
      out += /^comment/.test(t.scope || '') ? blank(t.text)
           : /^(string|constant|variable\.other\.(escaped|pipequoted))/.test(t.scope || '') ? t.text.replace(/[^\s()[\]{}]/g, '"') : t.text;
    });
    return out;
  }

  // Has a statement ended before offset pos (or a block or label begun)?
  function ended(doc, pos) {
    var line = lineAt(doc, pos), text = code(doc, line, pos - doc.starts[line]);
    while (!/\S/.test(text) && line > 0) text = code(doc, --line, Infinity);
    if (!lines(doc)) return /(^|[;:{}])\s*$/.test(text);
    text = text.replace(/\s+$/, '');
    return !text || text.charAt(text.length - 1) === '{' || text.charAt(text.length - 1) === doc.grammar.json.separator;
  }

  // What is around offset pos: { open: offset of the innermost bracket open
  // there, or -1; line: the last line that starts right inside of it, or -1 }.
  // With braces, line is where the last statement started if it has ended
  // before pos, or if whole is given.
  function around(doc, pos, whole) {
    var text = doc.text, depth = 0, line = -1, at = lineAt(doc, pos), stop = false;
    var toStart = braces(doc) && whole || (braces(doc) || !!doc.grammar.json.separator) && ended(doc, pos);
    for (var j = pos - 1; j >= 0; j--) {
      if (doc.real[j]) {
        if (CLOSERS.indexOf(text.charAt(j)) !== -1) depth++;
        else if (depth) depth--;
        else return { open: j, line: toStart && !stop ? -1 : line }; // it started right behind the bracket
      }
      if (j !== doc.starts[at]) { if (j < doc.starts[at]) { at--; j++; } continue; }
      if (!depth && !stop && /\S/.test(text.slice(j, Math.min(pos, j + lineText(doc, at).length))) && !skipped(doc, at)) {
        line = at;
        stop = (!toStart || ended(doc, j)) && !(lines(doc) && at && continued(code(doc, at - 1, Infinity)));
      }
    }
    return { open: -1, line: line };
  }

  // Does a \ at the end of this code say that the line goes on?
  function continued(text) { return /\\\s*$/.test(text); }

  // One indent more than the blanks given.
  function deeper(doc, blanks) {
    var first = blanks || (/^[ \t]+(?=\S)/m.exec(doc.text) || [''])[0];
    return blanks + (first.charAt(first.length - 1) === '\t' ? '\t' : new Array(doc.size + 1).join(' '));
  }

  // The indentation of the statement that the { at offset open belongs to.
  function owner(doc, open) {
    var line = lineAt(doc, open), blanks = lead(doc, line);
    if (doc.starts[line] + blanks.length === open) return blanks;
    var a = around(doc, open, true);
    return a.line === -1 ? blanks : lead(doc, a.line);
  }

  // For a new line after offset pos; rest: what will be in it.
  function newLine(doc, pos, rest) {
    var line = lineAt(doc, pos), before = lineText(doc, line).slice(0, pos - doc.starts[line]);
    var where = inside(doc.grammar.tokenizeLine(before, doc.state(line)).state);
    if (where) return where === 'string' ? '' : lead(doc, line);
    if (doc.grammar.json.indent !== 'lisp' && continued(code(doc, line, before.length))) return lead(doc, line); // #define ... \
    var a = around(doc, pos);
    if (a.open === -1 && !lines(doc)) return '';
    if (a.open !== -1 && doc.grammar.json.indent !== 'lisp' && /^\s*\}/.test(rest || '') && doc.text.charAt(a.open) === '{') return owner(doc, a.open);
    if (lines(doc)) return nextLine(doc, pos, a);
    if (a.line !== -1) return lead(doc, a.line);
    var first = lineAt(doc, a.open), column = a.open - doc.starts[first], text = lineText(doc, first);
    if (!braces(doc)) {
      if (text.charAt(column) === '[') {
        var part = /\S/.exec(code(doc, first, Math.min(text.length, pos - doc.starts[first])).slice(column + 1));
        return blank(text.slice(0, column + 1 + (part ? part.index : 0)));
      }
      var name = a.open + 1 < pos && !/['`#]/.test(text.charAt(column - 1)) &&
                 /^[^\s()[\]{}"#'`,;|][^\s()[\]{}"'`,;]*/.exec(text.slice(column + 1));
      if (name && (doc.grammar.json.indentAlign || []).indexOf(name[0]) !== -1) {
        var after = column + 1 + name[0].length;
        var operand = /\S/.exec(code(doc, first, Math.min(text.length, pos - doc.starts[first])).slice(after));
        if (operand) return blank(text.slice(0, after + operand.index));
      }
      return blank(text.slice(0, column)) + (name ? '  ' : ' ');
    }
    var item = /\S/.exec(code(doc, first, Math.min(text.length, pos - doc.starts[first])).slice(column + 1));
    return item && text.charAt(column) === '{' ? blank(text.slice(0, column + 1 + item.index)) : deeper(doc, owner(doc, a.open));
  }

  // The column of the block around offset pos that has no brackets, only a word
  // before it ("blockAfter"), and to which all lines since then belong, that is
  // they start at its first item or further right; or -1.
  function blockColumn(doc, pos) {
    var line = lineAt(doc, pos), least = Infinity, below = -1, depth = 0, end = pos;
    for (; line >= 0 && least > 0; end = doc.starts[line] - 1, line--) {
      var start = doc.starts[line], text = code(doc, line, end - start).split(''), open = -1;
      for (var j = end - 1; j >= start && open === -1; j--) {
        if (doc.real[j]) {
          if (CLOSERS.indexOf(doc.text.charAt(j)) !== -1) depth++;
          else if (depth) { depth--; continue; }
          else open = j - start;
        }
        if (depth) text[j - start] = 'x'; // what is in brackets has its own blocks
      }
      for (var i = 0; i <= open; i++) text[i] = ' ';
      text = text.join('');
      var word = new RegExp(doc.grammar.json.blockAfter, 'g'), m, found = -1;
      while ((m = word.exec(text))) {
        var item = /\S/.exec(text.slice(m.index + m[0].length));
        var column = item ? m.index + m[0].length + item.index : below;
        if (column !== -1 && column <= least) found = column;
      }
      if (found !== -1 || open !== -1) return found;
      if (/\S/.test(text) && !skipped(doc, line)) least = Math.min(least, below = lead(doc, line).length);
    }
    return -1;
  }

  // newLine() for "lines", with what is around().
  function nextLine(doc, pos, a) {
    var json = doc.grammar.json, line = lineAt(doc, pos), first = a.line, empty = 0;
    if (first === -1 && a.open === -1) return '';
    if (first === -1) first = lineAt(doc, a.open);
    // the statement: its first line, and if there are more, the last
    var from = a.line !== -1 ? 0 : a.open - doc.starts[first] + 1;
    var last = code(doc, line, pos - doc.starts[line]);
    while (line > first && !/\S/.test(last)) {
      if (!/\S/.test(lineText(doc, line).slice(0, pos - doc.starts[line]))) empty++;
      last = code(doc, --line, Infinity);
    }
    if (a.open === -1 && json.restartAfter && empty >= json.restartAfter) return '';
    var said = line === first ? last.slice(from) : code(doc, first, Infinity).slice(from) + ' ' + last;
    said = said.replace(/\s+$/, '');
    var blanks = lead(doc, first), item = /\S/.exec(said);
    var opener = a.open === -1 ? 0 : lineAt(doc, a.open), at = a.open - doc.starts[opener];
    if (a.open !== -1 && matches(json.barsAfter, code(doc, opener, at).replace(/\s+$/, '')) &&
        /\S/.test(code(doc, opener, opener === line ? pos - doc.starts[line] : Infinity).slice(at + 1))) {
      blanks = blank(lineText(doc, opener).slice(0, at)); // clauses with a | below the {
    } else if (a.line === -1) blanks = item ? blank(lineText(doc, first).slice(0, from + item.index)) : deeper(doc, blanks);
    var column = json.blockAfter ? blockColumn(doc, pos) : -1;
    if (column !== -1) blanks = new Array(column + 1).join(' ');
    if (item && matches(json.indentAfter, said)) return deeper(doc, blanks);
    if (a.open !== -1 || !matches(json.unindentAfter, said)) return blanks;
    for (var i = first - 1; i >= 0; i--) {
      if (/\S/.test(lineText(doc, i)) && !skipped(doc, i) && width(doc, lead(doc, i)) < width(doc, blanks)) return lead(doc, i);
    }
    return '';
  }

  // For a } typed at offset pos with only blanks before it: below the
  // statement it ends, but never further right than it is.
  function closing(doc, pos) {
    var line = lineAt(doc, pos);
    if (doc.grammar.json.indent === 'lisp' || inside(doc.state(line))) return null;
    var a = around(doc, pos);
    if (a.open === -1 || doc.text.charAt(a.open) !== '{') return null;
    var blanks = owner(doc, a.open);
    return width(doc, blanks) < width(doc, doc.text.slice(doc.starts[line], pos)) ? blanks : null;
  }

  // For Backspace at offset pos with only blanks before it: as far as the next
  // line above that starts further left. Blanks beyond those that Auto Indent
  // would give were typed, and go one by one.
  function back(doc, pos) {
    var line = lineAt(doc, pos), now = width(doc, doc.text.slice(doc.starts[line], pos));
    if (!line || !now || inside(doc.state(line))) return null;
    if (now > width(doc, newLine(doc, doc.starts[line] - 1))) return null;
    for (var i = line - 1; i >= 0; i--) {
      if (!/\S/.test(lineText(doc, i)) || skipped(doc, i)) continue;
      if (width(doc, lead(doc, i)) < now) return lead(doc, i);
    }
    return '';
  }

  // All blocks without brackets, in the order in which they start: { a: offset
  // of the first word, head: its length, b: the end of the last line, colon:
  // offset of the : before the block, or -1 }. Those in brackets end there.
  function blocks(doc) {
    var json = doc.grammar.json, found = [];
    if (!json.blockAfter && !json.blockFrom) return found;
    var add = function (a, head, b, colon) { if (b > a + head) found.push({ a: a, head: head, b: b, colon: colon }); };
    var words = json.blockAfter && new RegExp(json.blockAfter, 'g'), from = json.blockFrom && new RegExp(json.blockFrom);
    // "blockAfter": what is open, brackets with column -1 and blocks with that of their first item
    var open = [], word = null, end = 0;
    var top = function () { return open.length ? open[open.length - 1] : { column: -1 }; };
    var close = function () { var o = open.pop(); add(o.a, o.head, end, -1); };
    // "blockFrom": the statement read now, and those around it whose blocks are not over
    var statement = null, outer = [], depth = 0, goesOn = false;
    var finish = function (column) {
      while (outer.length && outer[outer.length - 1].column >= column) {
        var s = outer.pop();
        if (s.colon !== -1) add(s.a, s.head, s.end, s.colon);
        if (outer.length) outer[outer.length - 1].end = s.end;
      }
    };
    for (var line = 0; line < doc.starts.length; line++) {
      var start = doc.starts[line], text = code(doc, line, Infinity), first = true, m;
      var inText = inside(doc.state(line)) === 'string' || /\.block/.test(topName(doc.state(line)));
      if (from && /\S/.test(text) && !(statement && (depth || goesOn || inText))) {
        if (statement) { statement.end = end; outer.push(statement); }
        var column = width(doc, lead(doc, line));
        finish(column);
        m = from.exec(text);
        var at = start + /\S/.exec(text).index;
        statement = { column: column, a: at, head: m && keywordAt(doc, line, at - start) ? /^\w+/.exec(text.slice(at - start))[0].length : 0, colon: -1, lambdas: 0, end: at };
      }
      var after = {};
      if (words) for (words.lastIndex = 0; (m = words.exec(text));) after[m.index + m[0].length] = { a: start + m.index, head: m[0].length };
      for (var token = /\w+|"+|\S/g; (m = token.exec(text)); first = false) {
        var i = start + m.index, c = m[0], real = c.length === 1 && doc.real[i], closer = real && CLOSERS.indexOf(c) !== -1;
        if (words) {
          if (word) {
            var w = word, inBraces = real && c === '{';
            word = null;
            if (!inBraces && !closer && m.index > (open.length ? top().column : 0)) open.push({ a: w.a, head: w.head, column: m.index });
          }
          if (closer) while (top().column !== -1) close();
          else if (first && !inText) while (top().column > m.index) close();
        }
        if (closer) { depth = Math.max(0, depth - 1); if (words) open.pop(); }
        else if (real) { depth++; if (words) open.push({ column: -1 }); }
        else if (statement && !depth && statement.head && statement.colon === -1) {
          if (c === 'lambda') statement.lambdas++;
          else if (c === ':' && --statement.lambdas < 0) statement.colon = i;
        }
        end = i + c.length;
        if (after[m.index + c.length]) word = after[m.index + c.length];
      }
      if (/\S/.test(text)) goesOn = continued(text);
    }
    if (words) while (open.length) { if (top().column === -1) open.pop(); else close(); }
    if (statement) { statement.end = end; outer.push(statement); }
    finish(-1);
    return found.sort(function (x, y) { return x.a - y.a; });
  }

  function topName(state) { return state.stack.length ? state.stack[state.stack.length - 1].rule.name || '' : ''; }

  function keywordAt(doc, line, column) {
    return doc.grammar.tokenizeLine(lineText(doc, line), doc.state(line)).tokens.some(function (t) {
      return t.start <= column && column < t.end && /^keyword/.test(t.scope || '');
    });
  }

  var api = { blocks: blocks, newLine: newLine, closing: closing, back: back };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Indent = api;
})(typeof self !== 'undefined' ? self : globalThis);
