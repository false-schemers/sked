/*
 * highlight.js — TextMate-subset tokenizer engine (zero dependencies)
 *
 * Grammar format (JSON, see grammars/scheme.json):
 *   {
 *     "id": "scheme", "name": "Scheme", "extensions": [".scm", ...],
 *     "patterns": [ {"include": "#comment"}, {"match": "...", "name": "scope"}, ... ],
 *     "repository": {
 *       "comment": {"match": ";.*$", "name": "comment.line.semicolon.scheme"},
 *       "string":  {"begin": "(\" )", "end": "(\")", "name": "string.quoted.double.scheme",
 *                   "beginCaptures": {"1": {"name": "..."}}, "patterns": [ ... ]}
 *     }
 *   }
 *
 * Supported rule forms:
 *   - {"match": "<JS regex>", "name": "<scope>", "captures": {"1": {"name": "<scope>"}}}
 *   - {"begin": "<regex>", "end": "<regex>", "name": "<scope>",
 *    "beginCaptures": {...}, "endCaptures": {...}, "patterns": [ ... ]}
 *   - {"include": "#repository-entry"}
 *   - {"patterns": [ ... ]}  (a group, only inside repository)
 * Optional per-rule "flags" (default ""). Inline (?i) at the start of a
 * pattern is translated to the "i" flag. The "d" (indices) flag is added
 * automatically when available so capture groups can be scoped precisely.
 *
 * This is deliberately NOT full TextMate: no Oniguruma dialect, no
 * injections, no (?x) extended mode, no external includes. Regexes are
 * JavaScript RegExp. Lookbehind (?<=...) works in modern browsers.
 *
 * Grammars made by tools/textmate.js have "textmate": true and are read by
 * TextMate's own rules, see tokenizeTextMate().
 *
 * An "end" that matches the empty end of a line, like (\")|$, ends the rule
 * there, as for a string that cannot go on in the next line.
 *
 * Tokenizing is line-by-line with a rule stack carried across lines
 * (for multi-line strings / block comments / lists), exactly like
 * TextMate's tokenizeLine(line, ruleStack).
 *
 * Works in the browser (window.Highlight) and in Node (module.exports)
 * so the same engine can be unit-tested without a DOM.
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Regex compilation (cached)                                          */
  /* ------------------------------------------------------------------ */

  var regexCache = new WeakMap();

  function compileRegex(source, flags) {
    flags = flags || '';
    // Translate a leading (?i) / (?x) into flags. (?x) is not supported
    // by JS; our grammars avoid it, so we just drop it.
    var m = /^\(\?([ix]+)\)/.exec(source);
    if (m) {
      if (m[1].indexOf('i') !== -1 && flags.indexOf('i') === -1) flags += 'i';
      source = source.slice(m[0].length);
    }
    var cacheKey = source + '\n' + flags;
    // WeakMap keyed by a holder object would be nicer, but a simple
    // per-grammar Map is fine; we key the WeakMap by a fresh object
    // stored on the rule itself (see getRegex).
    return { source: source, flags: flags, cacheKey: cacheKey };
  }

  // Where a rule keeps its compiled patterns and last search. (Names put
  // together at every search would take most of the time.)
  var RE = { match: '_re_match', begin: '_re_begin', end: '_re_end' };
  var GLOBAL_RE = { match: '_gre_match', begin: '_gre_begin', end: '_gre_end' };
  var CAPTURES = { match: 'captures', begin: 'beginCaptures', end: 'endCaptures' };
  var LAST = { match: '_last_match', begin: '_last_begin', end: '_last_end' };

  function getRegex(rule, kind) {
    // kind: 'match' | 'begin' | 'end'
    var holderKey = RE[kind];
    if (rule[holderKey]) return rule[holderKey];
    var source = rule[kind];
    if (source == null) return null;
    var compiled = compileRegex(String(source), rule.flags || '');
    var re = null;
    // If there are captures, try with the "d" (indices) flag first, so that
    // they can be located precisely; fall back without it on older engines.
    // (It is slow, so the other rules do without.)
    try { re = new RegExp(compiled.source, compiled.flags + (rule[CAPTURES[kind]] ? 'd' : '')); }
    catch (e) { re = new RegExp(compiled.source, compiled.flags); }
    rule[holderKey] = re;
    return re;
  }

  function searchFrom(rule, kind, line, pos) {
    // Return the first match of the rule's regex at or after pos, or null.
    // Global regexes are cached on the rule object (lastIndex is set
    // before every exec, so sharing is safe in a single thread).
    var gkey = GLOBAL_RE[kind];
    var gre = rule[gkey];
    if (!gre) {
      var re = getRegex(rule, kind);
      if (!re) return null;
      var flags = re.flags;
      if (flags.indexOf('g') === -1) flags += 'g';
      gre = new RegExp(re.source, flags);
      rule[gkey] = gre;
    }
    // The last search in this line still holds if it began before pos and
    // found something from pos on, or nothing: else long lines take forever.
    var last = rule[LAST[kind]];
    if (last && last.line === line && last.from <= pos && (!last.found || last.found.index >= pos)) return last.found;
    gre.lastIndex = pos;
    var found = gre.exec(line);
    rule[LAST[kind]] = { line: line, from: pos, found: found };
    return found;
  }

  /* ------------------------------------------------------------------ */
  /* Grammar                                                             */
  /* ------------------------------------------------------------------ */

  function Grammar(json) {
    if (!json || typeof json !== 'object') throw new Error('invalid grammar');
    this.json = json;
    this.id = json.id || 'plain';
    this.name = json.name || this.id;
    this.extensions = json.extensions || [];
    this.repository = json.repository || {};
    this.rootPatterns = json.patterns || [];
    this._expandedCache = new WeakMap();
  }

  // What belongs to a word besides letters, digits and the underscore: the
  // wordChars of the grammar file, or else the characters that the patterns
  // accept inside a name, so that a?b is colored as one atom (atomScopes).
  Grammar.prototype.wordChars = function () {
    if (typeof this.json.wordChars === 'string') return this.json.wordChars;
    if (this._wordChars === undefined) {
      var atoms = this.json.atomScopes || [];
      this._wordChars = '';
      for (var c = 33; c < 127; c++) {
        var ch = String.fromCharCode(c), t = [];
        if (/\w/.test(ch)) continue;
        try { t = this.tokenizeLine('a' + ch + 'b', { stack: [] }).tokens; } catch (e) {}
        if (t.length === 1 && t[0].start === 0 && t[0].end === 3 && atoms.some(function (a) {
          return ((t[0].scope || '') + '.').indexOf(a + '.') === 0;
        })) this._wordChars += ch;
      }
    }
    return this._wordChars;
  };

  // The rules for block comments, as {rule, begin, end, nested}: those named
  // comment.block... that start and end with plain characters, and do start
  // in ordinary code. (In Scheme, neither #;( nor a ( inside that is one.)
  // nested: whether another one can start inside, as in Scheme but not in C.
  Grammar.prototype.blockComments = function () {
    if (!this._blockComments) {
      var self = this;
      var plain = function (source) {
        return /^(?:[^\\.*+?()[\]{}|^$]|\\[^\w\s])+$/.test(source || '') ? source.replace(/\\(.)/g, '$1') : '';
      };
      this._blockComments = this.allRules().filter(function (r) {
        return /^comment\.block/.test(r.name || '') && plain(r.begin) && plain(r.end);
      }).map(function (r) {
        return { rule: r, begin: plain(r.begin), end: plain(r.end) };
      }).filter(function (k) {
        var marks = [];
        self.tokenizeLine(k.begin, null, marks);
        return marks.length === 1 && marks[0].rule === k.rule;
      });
      this._blockComments.forEach(function (k) {
        var marks = [];
        self.tokenizeLine(k.begin + ' ' + k.begin, null, marks);
        k.nested = marks.length === 2 && marks[1].open && marks[1].rule === k.rule;
      });
    }
    return this._blockComments;
  };

  // Both kinds of comments, as {line, blocks}, the quotes of literals that end
  // with the line at the latest (quotes in the grammar file), the marker of expression
  // comments, which is none of these although #; has a ; and what else can hide a
  // bracket: bars, if | starts something like |a symbol|, and chars, if #\( is
  // a character. Always the same object.
  Grammar.prototype.comments = function () {
    if (!this._comments) {
      var marks = [], tokens = this.tokenizeLine('#\\(', null).tokens;
      this.tokenizeLine('|', null, marks);
      this._comments = { line: this.lineComment(), blocks: this.blockComments(), expression: this.json.expressionComment,
                         quotes: this.json.quotes || '', bars: marks.length === 1, chars: tokens.length === 1 && /^constant/.test(tokens[0].scope || '') };
    }
    return this._comments;
  };

  // Rules at the top and in the repository, and those directly inside these.
  Grammar.prototype.allRules = function () {
    var rules = this.rootPatterns.slice(), repository = this.repository;
    Object.keys(repository).forEach(function (k) {
      rules.push(repository[k]);
      rules = rules.concat(repository[k].patterns || []);
    });
    return rules.filter(function (r, i) { return r && rules.indexOf(r) === i; });
  };

  // Where in a line with the given tokens the brackets of the code are, which
  // are those not in a string, comment, character or |symbol|.
  var NO_CODE = /^(?:comment|string|markup\.(?:raw|list|link)|constant\.character|variable\.other\.pipequoted|invalid)/;
  function brackets(tokens) {
    var found = [];
    tokens.forEach(function (t) {
      if (NO_CODE.test(t.scope)) return;
      for (var i = 0; i < t.text.length; i++) if ('()[]{}'.indexOf(t.text.charAt(i)) !== -1) found.push(t.start + i);
    });
    return found;
  }

  // What starts a comment that goes on to the end of the line: lineComment of
  // the grammar file, or else the plain characters before .* in a rule named
  // comment.line... '' if the language has no such comments.
  Grammar.prototype.lineComment = function () {
    if (typeof this.json.lineComment === 'string') return this.json.lineComment;
    if (this._lineComment === undefined) {
      var found = '';
      this.allRules().forEach(function (r) {
        if (found || !/^comment\.line/.test(r.name || '')) return;
        var m = /^((?:[^\\.*+?()[\]{}|^$]|\\[^\w\s])+)\.\*\$?$/.exec(r.match || '');
        if (m) found = m[1].replace(/\\(.)/g, '$1');
      });
      this._lineComment = found;
    }
    return this._lineComment;
  };

  // The language with this id, name, alias or file extension, or null; only
  // grammars in a Registry know others.
  Grammar.prototype.language = function (name) {
    return this.registry && name ? this.registry.byName(name) : null;
  };

  // Where a state is in a language inside another one, as JavaScript in HTML:
  // {grammar, state, frame} of the innermost one, or of this grammar itself.
  Grammar.prototype.at = function (state) {
    var top = state && state.stack.length ? state.stack[state.stack.length - 1] : null;
    return top && top.embed ? Object.assign({ frame: top }, top.embed.at(top.inner)) : { grammar: this, state: state };
  };

  // All rules a state is in, also those of languages inside, the innermost last.
  function frames(state) {
    return !state ? [] : state.stack.reduce(function (all, f) {
      all.push(f);
      return f.embed ? all.concat(frames(f.inner)) : all;
    }, []);
  }

  function sameState(a, b) {
    if (a === b) return true;
    if (!a || !b || a.stack.length !== b.stack.length || !a.later !== !b.later) return false;
    for (var i = 0; i < a.stack.length; i++) {
      var x = a.stack[i], y = b.stack[i];
      if (x.rule !== y.rule || x.end !== y.end || x.atEnd !== y.atEnd || x.embed !== y.embed ||
          x.embed && !sameState(x.inner, y.inner)) return false;
    }
    return true;
  }

  Grammar.prototype.expand = function (patterns, seen) {
    seen = seen || new Set();
    var cached = this._expandedCache.get(patterns);
    if (cached && seen.size === 0) return cached;
    var out = [];
    for (var i = 0; i < patterns.length; i++) {
      var pat = patterns[i];
      if (pat && typeof pat.include === 'string') {
        var name = pat.include.charAt(0) === '#' ? pat.include.slice(1) : pat.include;
        var entry = this.repository[name];
        if (!entry) continue;
        if (seen.has(name)) {
          // Recursion guard (e.g. block-comment inside itself):
          // splice the entry itself as a single rule.
          out.push(entry);
        } else if (entry.match != null || entry.begin != null) {
          out.push(entry);
        } else if (Array.isArray(entry.patterns)) {
          var nextSeen = new Set(seen);
          nextSeen.add(name);
          var expanded = this.expand(entry.patterns, nextSeen);
          for (var j = 0; j < expanded.length; j++) out.push(expanded[j]);
        } else {
          out.push(entry);
        }
      } else if (pat) {
        out.push(pat);
      }
    }
    if (seen.size === 0) this._expandedCache.set(patterns, out);
    return out;
  };

  Grammar.prototype.matchesExtension = function (filename) {
    var lower = String(filename || '').toLowerCase();
    for (var i = 0; i < this.extensions.length; i++) {
      var ext = this.extensions[i].toLowerCase();
      if (ext.charAt(0) !== '.') ext = '.' + ext;
      if (lower.slice(-ext.length) === ext) return true;
    }
    return false;
  };

  /* ------------------------------------------------------------------ */
  /* Tokenizing                                                          */
  /* ------------------------------------------------------------------ */

  function pushToken(tokens, start, end, scope, line) {
    if (end <= start) return;
    var text = line.slice(start, end);
    var last = tokens[tokens.length - 1];
    if (last && last.scope === scope && last.end === start) {
      last.end = end;
      last.text += text;
    } else {
      tokens.push({ start: start, end: end, scope: scope || '', text: text });
    }
  }

  // Emit a match, splitting it by capture-group scopes when the
  // engine provided match indices (the "d" flag).
  function emitWithCaptures(tokens, match, captures, defaultScope, line) {
    var start = match.index;
    var end = start + match[0].length;
    if (!captures || !match.indices) {
      pushToken(tokens, start, end, defaultScope, line);
      return;
    }
    // Collect capture ranges that actually participated.
    var ranges = [];
    for (var key in captures) {
      var idx = parseInt(key, 10);
      var range = match.indices[idx];
      if (range && range[1] > range[0]) {
        ranges.push({ start: range[0], end: range[1], scope: captures[key].name || defaultScope });
      }
    }
    if (ranges.length === 0) {
      pushToken(tokens, start, end, defaultScope, line);
      return;
    }
    ranges.sort(function (a, b) { return a.start - b.start; });
    var pos = start;
    for (var i = 0; i < ranges.length; i++) {
      var r = ranges[i];
      if (r.start < pos) continue; // overlapping capture: keep first
      if (r.start > pos) pushToken(tokens, pos, r.start, defaultScope, line);
      pushToken(tokens, r.start, r.end, r.scope, line);
      pos = r.end;
    }
    if (pos < end) pushToken(tokens, pos, end, defaultScope, line);
  }

  // marks, if given, collects where begin/end rules start and end:
  // {rule, open: true or false, start, end} of what begin or end matched; and
  // marks.matches, if there, what match rules matched: {rule, start, end}.
  Grammar.prototype.tokenizeLine = function (line, state, marks) {
    if (this.json.textmate) return this.tokenizeTextMate(line, state, marks);
    var stack = (state && state.stack) ? state.stack.slice() : [];
    var tokens = [];
    var pos = 0;

    function currentPatterns() {
      if (stack.length === 0) return this.expand(this.rootPatterns);
      var top = stack[stack.length - 1];
      return this.expand(top.patterns || []);
    }
    function currentScope() {
      if (stack.length === 0) return '';
      var rule = stack[stack.length - 1].rule;
      return rule.name || rule.scope || '';
    }
    var self = this;
    var nexts = new Map(); // for each list of patterns, where in this line they match next

    while (pos < line.length) {
      var patterns = currentPatterns.call(self);
      var best = null, bestPattern = null, bestIdx = Infinity;
      var next = nexts.get(patterns);
      if (!next) nexts.set(patterns, next = []);
      for (var i = 0; i < patterns.length; i++) {
        if (i === next.length || next[i] < pos) {
          var m = searchFrom(patterns[i], patterns[i].begin != null ? 'begin' : 'match', line, pos);
          next[i] = m ? m.index : Infinity;
        }
        if (next[i] < bestIdx) {
          bestPattern = patterns[i]; bestIdx = next[i];
          if (bestIdx === pos) break; // earliest possible, order wins
        }
      }
      if (bestPattern) best = searchFrom(bestPattern, bestPattern.begin != null ? 'begin' : 'match', line, pos);

      var endMatch = null, endIdx = Infinity;
      if (stack.length > 0) {
        var frame = stack[stack.length - 1];
        if (getRegex(frame.rule, 'end')) {
          var em = searchFrom(frame.rule, 'end', line, pos);
          if (em) { endMatch = em; endIdx = em.index; }
        }
      }

      if (best && bestIdx <= endIdx) {
        if (bestIdx > pos) pushToken(tokens, pos, bestIdx, currentScope.call(self), line);
        if (bestPattern.begin != null) {
          emitWithCaptures(tokens, best, bestPattern.beginCaptures, bestPattern.name || bestPattern.scope || '', line);
          pos = best.index + best[0].length;
          if (marks) marks.push({ rule: bestPattern, open: true, start: best.index, end: pos });
          stack.push({
            rule: bestPattern,
            patterns: bestPattern.patterns || [],
            empty: best[0].length === 0
          });
        } else {
          emitWithCaptures(tokens, best, bestPattern.captures, bestPattern.name || bestPattern.scope || '', line);
          pos = best.index + best[0].length;
          if (marks && marks.matches) marks.matches.push({ rule: bestPattern, start: best.index, end: pos });
        }
        if (best[0].length === 0) pos++; // avoid infinite loop on empty match
      } else if (endMatch) {
        if (endIdx > pos) pushToken(tokens, pos, endIdx, currentScope.call(self), line);
        var popped = stack.pop();
        emitWithCaptures(tokens, endMatch, popped.rule.endCaptures, popped.rule.name || popped.rule.scope || '', line);
        pos = endIdx + endMatch[0].length;
        if (marks) marks.push({ rule: popped.rule, open: false, start: endIdx, end: pos });
        if (endMatch[0].length === 0 && popped.empty) pos++; // it could start here again
      } else {
        pushToken(tokens, pos, line.length, currentScope.call(self), line);
        pos = line.length;
      }
    }
    // what ends with the line
    while (stack.length) {
      var last = stack[stack.length - 1].rule;
      if (!getRegex(last, 'end') || !searchFrom(last, 'end', line, line.length)) break;
      stack.pop();
      if (marks) marks.push({ rule: last, open: false, start: line.length, end: line.length });
    }
    return { tokens: tokens, state: { stack: stack } };
  };

  /* ------------------------------------------------------------------ */
  /* TextMate's rules, for converted grammars                            */
  /* ------------------------------------------------------------------ */

  // What differs from the above: a line is searched with its \n; "end" comes
  // before "patterns" (unless applyEndPatternLast); rules without a name look
  // like what is around them; "contentName" is the scope between begin and end;
  // captures overlap, the inner ones on top, and can have "patterns"; \1 in
  // "end" is what a group of "begin" matched; \G is where the last begin or the
  // text of the capture ended or started; and a rule that matches nothing again
  // and again ends the line.
  // Not from TextMate: "embed" is the language between begin and end, $1 for
  // what a group of begin matched. It is read by its own grammar, and nothing in
  // it hides the end. "prefix" is what each line starts with that is not part
  // of it, with the scope "prefixName". Without a grammar for it, the rule is like others. A rule with "first"
  // matches only at the start of the text.

  var MAX_TEXTMATE_LINE = 10000;

  // The first match of rule[kind] from pos on; anchor: where \G is, or -1.
  // source: for an "end" with the text of "begin" in it.
  var HAS_G = { match: '_tmg_match', begin: '_tmg_begin', end: '_tmg_end' };
  var TM = { match: '_tm_match', begin: '_tm_begin', end: '_tm_end' };
  function hasAnchor(rule, kind) {
    var has = rule[HAS_G[kind]];
    return has === undefined ? (rule[HAS_G[kind]] = /\\G/.test(rule[kind])) : has;
  }
  function searchTextMate(rule, kind, line, pos, anchor, source) {
    var c = rule[TM[kind]];
    if (!c || source != null || hasAnchor(rule, kind)) c = compileTextMate(rule, kind, pos, anchor, source);
    if (c.line === line && c.from <= pos && (!c.found || c.found.index >= pos)) return c.found;
    c.re.lastIndex = pos;
    c.line = line;
    c.from = pos;
    return (c.found = c.re.exec(line));
  }
  // The compiled pattern and its last search. Those with \G are different at each position.
  function compileTextMate(rule, kind, pos, anchor, source) {
    var g = hasAnchor(rule, kind), key = (source == null ? '' : source) + (!g ? '' : anchor === pos ? '\n' + pos : '\nno');
    var all = rule._tm_all || (rule._tm_all = {}), c = all[kind + key];
    if (c) return c;
    if (source == null) source = rule[kind];
    if (g) source = source.replace(/(\\[^G])|\\G/g, function (m, other) { return other || (anchor === pos ? '(?<=^[^\\n]{' + pos + '})' : '(?!)'); });
    var captures = kind === 'match' ? rule.captures : kind === 'begin' ? rule.beginCaptures : rule.endCaptures, re;
    try { re = new RegExp(source, 'gm' + (captures ? 'd' : '')); }
    catch (e) { try { re = new RegExp(source, 'gm'); } catch (e2) { re = /(?!)/g; } }
    c = all[kind + key] = { re: re, line: null, from: 0, found: null };
    if (!key) rule[TM[kind]] = c;
    return c;
  }

  Grammar.prototype.tokenizeTextMate = function (line, state, marks) {
    var stack = state && state.stack ? state.stack.slice() : [], tokens = [];
    if (line.length > MAX_TEXTMATE_LINE) { // such patterns could take forever
      pushToken(tokens, 0, line.length, stack.length ? stack[stack.length - 1].scope : '', line);
      return { tokens: tokens, state: { stack: stack, later: true } };
    }
    this.scanTextMate(line + '\n', 0, stack, function (start, end, scope) {
      pushToken(tokens, start, Math.min(end, line.length), scope, line);
    }, marks, '', false, !state || !state.later);
    if (marks) [marks, marks.matches || []].forEach(function (list) {
      list.forEach(function (m) { m.start = Math.min(m.start, line.length); m.end = Math.min(m.end, line.length); });
    });
    return { tokens: tokens, state: { stack: stack, later: true } };
  };

  // Reads text, of which there is no more than one line, from pos on. push gets
  // the scopes, stack is changed. inner: for the text of a capture.
  Grammar.prototype.scanTextMate = function (text, pos, stack, push, marks, scope, inner, first) {
    var self = this, nexts = new Map(); // as in tokenizeLine()
    var since = []; // where in this line the rules on the stack began
    var anchor = inner || stack.length && stack[stack.length - 1].atEnd ? pos : -1;
    var top = function () { return stack[stack.length - 1]; };
    var around = function () { return stack.length ? top().scope : scope; };

    function emit(match, captures, plain) {
      var start = match.index, end = start + match[0].length;
      if (!captures || !match.indices || end === start) { push(start, end, plain); return; }
      var scopes = [], i;
      for (i = start; i < end; i++) scopes.push(plain);
      Object.keys(captures).forEach(function (n) { // in the order of their numbers
        var range = match.indices[n], c = captures[n];
        if (!range) return;
        var name = c.name || scopes[range[0] - start];
        for (var k = Math.max(range[0], start); k < range[1] && k < end; k++) if (c.name) scopes[k - start] = name;
        if (c.patterns && range[1] > range[0]) {
          self.scanTextMate(text.slice(0, range[1]), range[0], [{ rule: c, patterns: c.patterns, scope: name || '' }], function (a, b, s) {
            if (s !== (name || '')) for (var j = Math.max(a, start); j < b && j < end; j++) scopes[j - start] = s;
          }, null, '', true);
        }
      });
      for (i = 0; i < scopes.length;) {
        var from = i;
        while (i < scopes.length && scopes[i] === scopes[from]) i++;
        push(start + from, start + i, scopes[from]);
      }
    }

    // Reads text from offset from to offset to in the language of frame.
    // Returns the frame for what follows; over: this language ends there.
    function embedded(frame, from, to, over, push, marks) {
      var prefix = from === 0 && frame.rule.prefix && new RegExp(frame.rule.prefix).exec(text.slice(0, to)), sub = marks && [];
      if (prefix) push(0, from = prefix[0].length, frame.rule.prefixName || '');
      var next = Object.assign({}, frame);
      Object.defineProperty(next, 'anchor', { value: frame.anchor, enumerable: false });
      if (from < to || !over && (!from || prefix)) { // not for the rest of the line with begin, if empty
        if (marks && marks.matches) sub.matches = [];
        var r = frame.embed.tokenizeLine(text.slice(from, to), frame.inner, sub);
        r.tokens.forEach(function (t) { push(from + t.start, from + t.end, t.scope); });
        next.inner = r.state;
        if (marks) [[sub, marks], [sub.matches || [], marks.matches]].forEach(function (list) {
          list[0].forEach(function (m) { list[1].push(Object.assign({}, m, { start: from + m.start, end: from + m.end })); });
        });
      }
      if (over && marks) frames(next.inner).reverse().forEach(function (f) { // these end, too
        marks.push({ rule: f.rule, open: false, start: to, end: to });
      });
      return next;
    }

    while (pos <= text.length) {
      var frame = top();
      if (frame && frame.embed) {
        var until = searchTextMate(frame.rule, 'end', text, pos, anchor, frame.end);
        frame = stack[stack.length - 1] = embedded(frame, pos, until ? until.index : text.length - 1, !!until, push, marks);
        if (!until) { pos = text.length; break; }
        pos = until.index;
      }
      var patterns = this.expand(frame ? frame.patterns : this.rootPatterns);
      var best = null, rule = null, end = null;
      if (frame && frame.rule.end != null) {
        end = searchTextMate(frame.rule, 'end', text, pos, anchor, frame.end);
      }
      var next = nexts.get(patterns), bestAt = Infinity;
      if (!next) nexts.set(patterns, next = []);
      for (var i = 0; i < patterns.length; i++) {
        var p = patterns[i], kind = p.begin != null ? 'begin' : 'match';
        if (p[kind] == null || p.first && !(first && pos === 0)) continue;
        if (next[i] === undefined || next[i] < pos || hasAnchor(p, kind)) {
          var m = searchTextMate(p, kind, text, pos, anchor);
          next[i] = m ? m.index : Infinity;
        }
        if (next[i] < bestAt) {
          rule = p; bestAt = next[i];
          if (bestAt === pos) break;
        }
      }
      if (rule) best = searchTextMate(rule, rule.begin != null ? 'begin' : 'match', text, pos, anchor);
      var ends = end && (!best || (frame.rule.applyEndPatternLast ? end.index < best.index : end.index <= best.index));
      var found = ends ? end : best;
      if (!found) break;
      push(pos, found.index, around());
      var to = found.index + found[0].length, moved = to > pos;
      if (ends) {
        var outside = stack.length > 1 ? stack[stack.length - 2].scope : scope;
        emit(found, frame.rule.endCaptures, frame.rule.name || outside);
        if (!moved && since[stack.length - 1] === pos) { pos = to; break; } // began here, too
        stack.pop();
        since.length = stack.length;
        anchor = frame.anchor == null ? -1 : frame.anchor;
        if (marks) marks.push({ rule: frame.rule, open: false, start: found.index, end: to });
      } else {
        var name = rule.name || around();
        emit(found, rule.begin != null ? rule.beginCaptures : rule.captures, name);
        if (rule.begin == null) {
          if (marks && marks.matches && moved) marks.matches.push({ rule: rule, start: found.index, end: to });
          if (!moved) { // TextMate leaves the rule around it, too
            if (stack.length > 1 || stack.length && !inner) {
              if (marks) marks.push({ rule: frame.rule, open: false, start: to, end: to });
              stack.pop();
            }
            pos = to;
            break;
          }
        } else {
          var again = false;
          for (var s = stack.length - 1; !moved && s >= 0 && since[s] === pos; s--) if (stack[s].rule === rule) again = true;
          if (again) { pos = to; break; }
          var inside = { rule: rule, patterns: rule.patterns || [], scope: rule.contentName || name };
          if (rule._tm_back === undefined) rule._tm_back = /\\[1-9]/.test(rule.end || '');
          if (rule._tm_back) {
            inside.end = rule.end.replace(/\\([1-9])/g, function (all, n) { return (found[n] || '').replace(/[-\\{}*+?|^$.,[\]()#\s]/g, '\\$&'); });
          }
          if (to === text.length && !inner) inside.atEnd = true;
          var language = rule.embed && this.language(rule.embed.replace(/^\$(\d)$/, function (all, n) { return found[n] || ''; }));
          if (language) { inside.embed = language; inside.inner = null; inside.patterns = []; }
          Object.defineProperty(inside, 'anchor', { value: anchor, enumerable: false });
          since[stack.length] = pos;
          stack.push(inside);
          if (marks) marks.push({ rule: rule, open: true, start: found.index, end: to });
          anchor = to;
        }
      }
      pos = to;
    }
    push(pos, text.length, around());
  };

  Grammar.prototype.tokenize = function (text) {
    var lines = String(text == null ? '' : text).split('\n');
    var state = { stack: [] };
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var r = this.tokenizeLine(lines[i], state);
      out.push(r.tokens);
      state = r.state;
    }
    return out; // array per line of {start,end,scope,text}
  };

  // Convenience for tests / debugging: flat list with line numbers.
  Grammar.prototype.tokenizeFlat = function (text) {
    var lines = String(text == null ? '' : text).split('\n');
    var state = { stack: [] };
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var r = this.tokenizeLine(lines[i], state);
      state = r.state;
      for (var j = 0; j < r.tokens.length; j++) {
        var t = r.tokens[j];
        out.push({ line: i + 1, start: t.start, end: t.end, scope: t.scope, text: t.text });
      }
    }
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Scope -> CSS classes                                                */
  /* ------------------------------------------------------------------ */

  // "constant.language.boolean.true.scheme" ->
  // ["tok-constant", "tok-constant-language", ..., "tok-constant-language-boolean-true-scheme"]
  // so a theme can style "keyword" broadly and a specific scope narrowly,
  // mirroring TextMate scope fallback.
  function scopeClasses(scope) {
    if (!scope) return [];
    var parts = String(scope).split('.');
    var classes = [];
    for (var i = 1; i <= parts.length; i++) {
      classes.push('tok-' + parts.slice(0, i).join('-'));
    }
    return classes;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // Render tokenized lines to HTML for the <pre> highlight layer.
  Grammar.prototype.renderHtml = function (text) {
    var lines = this.tokenize(text);
    var htmlLines = [], source = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = source[i] || '';
      var tokens = lines[i];
      var html = '';
      var pos = 0;
      for (var j = 0; j < tokens.length; j++) {
        var t = tokens[j];
        if (t.start > pos) html += escapeHtml(line.slice(pos, t.start));
        var classes = scopeClasses(t.scope);
        if (classes.length) {
          html += '<span class="' + classes.join(' ') + '">' + escapeHtml(t.text) + '</span>';
        } else {
          html += escapeHtml(t.text);
        }
        pos = t.end;
      }
      if (pos < line.length) html += escapeHtml(line.slice(pos));
      htmlLines.push(html);
    }
    return htmlLines.join('\n');
  };

  /* ------------------------------------------------------------------ */
  /* Registry: extension -> grammar                                      */
  /* ------------------------------------------------------------------ */

  function Registry() {
    this.grammars = [];
    this.byExtension = {};
  }
  // By id, name, alias ("aliases" in the grammar file) or file extension.
  Registry.prototype.byName = function (name) {
    if (!this.names) {
      var names = this.names = new Map();
      var add = function (n, g) { n = String(n).toLowerCase().replace(/^\./, ''); if (!names.has(n)) names.set(n, g); };
      this.grammars.forEach(function (g) { add(g.id, g); add(g.name, g); });
      this.grammars.forEach(function (g) { (g.json.aliases || []).concat(g.extensions).forEach(function (n) { add(n, g); }); });
    }
    return this.names.get(String(name).toLowerCase().replace(/^\./, '')) || null;
  };
  Registry.prototype.add = function (grammar) {
    this.grammars.push(grammar);
    grammar.registry = this;
    this.names = null;
    for (var i = 0; i < grammar.extensions.length; i++) {
      var ext = grammar.extensions[i].toLowerCase();
      if (ext.charAt(0) !== '.') ext = '.' + ext;
      this.byExtension[ext] = grammar;
    }
    return grammar;
  };
  Registry.prototype.forFile = function (filename) {
    var lower = String(filename || '').toLowerCase();
    var dot = lower.lastIndexOf('.');
    if (dot !== -1) {
      var g = this.byExtension[lower.slice(dot)];
      if (g) return g;
    }
    return this.grammars[0] || null;
  };
  Registry.prototype.loadJson = function (json) {
    return this.add(new Grammar(json));
  };

  var api = {
    brackets: brackets,
    frames: frames,
    sameState: sameState,
    Grammar: Grammar,
    Registry: Registry,
    scopeClasses: scopeClasses,
    escapeHtml: escapeHtml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.Highlight = api;
})(typeof window !== 'undefined' ? window : globalThis);
