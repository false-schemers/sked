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
 * Outside of all brackets a line starts at column 0.
 *
 * All functions take a document:
 *   { text, starts: offsets of its lines, real: which characters are real
 *     brackets, state: function (line) -> state of the colorizer at its start,
 *     grammar, size: spaces per indent, tabSize }
 * and return blanks for the start of a line, or null: do nothing special.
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

  // 'string' or 'comment' if the colorizer is in one that goes on, or ''.
  function inside(state) {
    for (var i = state.stack.length - 1; i >= 0; i--) {
      var kind = /^(string|comment)/.exec(state.stack[i].rule.name || '');
      if (kind) return kind[1];
    }
    return '';
  }

  // Does this line not count: no code of its own, but the inside of a comment
  // or string, or # something in C?
  function skipped(doc, line) {
    return !!inside(doc.state(line)) || braces(doc) && /^\s*#/.test(lineText(doc, line));
  }

  // The first `end` characters of a line, with blanks for comments.
  function code(doc, line, end) {
    if (braces(doc) && skipped(doc, line) && !inside(doc.state(line))) return '';
    var out = '', text = lineText(doc, line).slice(0, end);
    doc.grammar.tokenizeLine(text, doc.state(line)).tokens.forEach(function (t) {
      out += new Array(t.start - out.length + 1).join(' ');
      out += /^comment/.test(t.scope || '') ? blank(t.text) : t.text;
    });
    return out;
  }

  // Has a statement ended before offset pos (or a block or label begun)?
  function ended(doc, pos) {
    var line = lineAt(doc, pos), text = code(doc, line, pos - doc.starts[line]);
    while (!/\S/.test(text) && line > 0) text = code(doc, --line, Infinity);
    return /(^|[;:{}])\s*$/.test(text);
  }

  // What is around offset pos: { open: offset of the innermost bracket open
  // there, or -1; line: the last line that starts right inside of it, or -1 }.
  // With braces, line is where the last statement started if it has ended
  // before pos, or if whole is given.
  function around(doc, pos, whole) {
    var text = doc.text, depth = 0, line = -1, at = lineAt(doc, pos), stop = false;
    var toStart = braces(doc) && (whole || ended(doc, pos));
    for (var j = pos - 1; j >= 0; j--) {
      if (doc.real[j]) {
        if (CLOSERS.indexOf(text.charAt(j)) !== -1) depth++;
        else if (depth) depth--;
        else return { open: j, line: line };
      }
      if (j !== doc.starts[at]) { if (j < doc.starts[at]) { at--; j++; } continue; }
      if (!depth && !stop && /\S/.test(text.slice(j, Math.min(pos, j + lineText(doc, at).length))) && !skipped(doc, at)) {
        line = at;
        stop = !toStart || ended(doc, j);
      }
    }
    return { open: -1, line: line };
  }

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
    if (braces(doc) && /\\\s*$/.test(before)) return lead(doc, line); // #define ... \
    var a = around(doc, pos);
    if (a.open === -1) return '';
    if (braces(doc) && /^\s*\}/.test(rest || '') && doc.text.charAt(a.open) === '{') return owner(doc, a.open);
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

  // For a } typed at offset pos with only blanks before it: below the
  // statement it ends, but never further right than it is.
  function closing(doc, pos) {
    var line = lineAt(doc, pos);
    if (!braces(doc) || inside(doc.state(line))) return null;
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

  var api = { newLine: newLine, closing: closing, back: back };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Indent = api;
})(typeof self !== 'undefined' ? self : globalThis);
