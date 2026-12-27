#!/usr/bin/env node
/*
 * textmate.js — makes a grammar file of Sked out of a TextMate grammar
 *
 *   node tools/textmate.js <grammar> [<id>] [<output>]
 *
 * <grammar> is a TextMate grammar as JSON (.tmLanguage.json) or XML (.plist,
 * .tmLanguage). <id> names an entry of tools/textmate.json with what such
 * grammars do not tell, see there; without one the result still has colors.
 * The output is grammars/<id>.json if not given. Needs nothing but Node.
 *
 * The regular expressions become those of JavaScript, except for \G and the
 * back references in "end", which highlight.js knows if a grammar has
 * "textmate": true. The many scopes become the few that Sked's themes have.
 */
'use strict';
const fs = require('fs'), path = require('path');

/* ---------- reading ---------- */

function readPlist(text) {
  const unescape = s => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[name] || all);
  const tags = /<!--[\s\S]*?-->|<(\/?)(plist|dict|array|key|string|integer|real|true|false)\b[^>]*?(\/?)>/g;
  let m, open = [], key = [], result, from = 0;
  const put = value => {
    const top = open[open.length - 1];
    if (!top) result = value; else if (Array.isArray(top)) top.push(value); else top[key[key.length - 1]] = value;
  };
  while ((m = tags.exec(text))) {
    const [, end, tag, empty] = m;
    if (!tag || tag === 'plist') continue;
    if (tag === 'dict' || tag === 'array') {
      if (end) { open.pop(); key.pop(); continue; }
      const value = tag === 'dict' ? {} : [];
      put(value);
      if (!empty) { open.push(value); key.push(''); }
    } else if (tag === 'true' || tag === 'false') put(tag === 'true');
    else if (empty) put('');
    else if (!end) from = tags.lastIndex;
    else if (tag === 'key') key[key.length - 1] = unescape(text.slice(from, m.index));
    else put(tag === 'string' ? unescape(text.slice(from, m.index)) : Number(text.slice(from, m.index)));
  }
  return result;
}

/* ---------- regular expressions: Oniguruma to JavaScript ---------- */

const POSIX = { alpha: 'a-zA-Z\\u00aa-\\u02af\\u0370-\\u1fff\\u3040-\\ud7ff', digit: '0-9', upper: 'A-Z\\u00c0-\\u00de\\u0391-\\u03a9\\u0410-\\u042f',
  lower: 'a-z\\u00df-\\u00ff\\u03b1-\\u03c9\\u0430-\\u044f', space: '\\s', blank: ' \\t', xdigit: '0-9a-fA-F', punct: '!-/:-@\\[-`{-~',
  cntrl: '\\x00-\\x1f\\x7f', print: ' -~\\u00a0-\\uffff', graph: '!-~\\u00a1-\\uffff' };
POSIX.alnum = POSIX.alpha + '0-9';
POSIX.word = POSIX.alnum + '_';
const PROPERTY = { L: POSIX.alpha, Alpha: POSIX.alpha, Alphabetic: POSIX.alpha, Letter: POSIX.alpha, Lu: POSIX.upper, Upper: POSIX.upper, Lt: '\\u01c5\\u01c8\\u01cb\\u01f2', Ll: POSIX.lower, Lower: POSIX.lower,
  Lm: '\\u02b0-\\u02ff', Lo: '\\u00aa\\u00ba\\u05d0-\\u05ea\\u0620-\\u064a\\u3040-\\ud7ff', N: '0-9\\u00b2\\u00b3\\u00b9\\u0660-\\u0669\\u2070-\\u2089', Nd: '0-9\\u0660-\\u0669', Digit: '0-9', Nl: '\\u2160-\\u2188', No: '\\u00b2\\u00b3\\u00b9\\u2070-\\u2089',
  M: '\\u0300-\\u036f', Mn: '\\u0300-\\u036f', Mc: '\\u0903', S: '$+<=>^`|~\\u00a2-\\u00a9\\u00ac-\\u00b1\\u00b4\\u00d7\\u00f7\\u2044\\u2052\\u20a0-\\u20bf\\u2100-\\u214f\\u2190-\\u2bff',
  P: '!-#%-*,-/:;?@\\[-\\]_{}\\u00a1\\u00a7\\u00ab\\u00b6\\u00b7\\u00bb\\u00bf\\u2010-\\u2027\\u2030-\\u205e', Pc: '_\\u203f', Pd: '\\-\\u2010-\\u2015',
  Punct: POSIX.punct, Space: '\\s', Alnum: POSIX.alnum, Word: POSIX.word };
PROPERTY.Sm = PROPERTY.Sc = PROPERTY.Sk = PROPERTY.So = PROPERTY.S;
PROPERTY.Ps = '(\\[{'; PROPERTY.Pe = ')\\]}'; PROPERTY.Po = PROPERTY.P;

const HEX = '0-9a-fA-F';
const warnings = new Set();

// isEnd: \1 stands for a group of "begin" there.
function regex(source, isEnd) {
  const groups = {}; // named groups: number, and source for \g<name>
  let count = 0;

  // the end of a group whose inside starts at i, and of a class that starts there
  function classEnd(s, i) {
    let k = i + 1, depth = 1;
    if (s[k] === '^') k++;
    if (s[k] === ']') k++;
    for (; k < s.length; k++) {
      if (s[k] === '\\') k++;
      else if (s.startsWith('[:', k) && s.indexOf(':]', k) !== -1) k = s.indexOf(':]', k) + 1;
      else if (s[k] === '[') { depth++; if (s[k + 1] === '^') k++; if (s[k + 1] === ']') k++; }
      else if (s[k] === ']' && !--depth) return k + 1;
    }
    return s.length;
  }
  function groupEnd(s, i) {
    for (let depth = 1; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '[') i = classEnd(s, i) - 1;
      else if (s[i] === '(') depth++;
      else if (s[i] === ')' && !--depth) return i;
    }
    return s.length;
  }
  // blanks and comments of (?x) go first, as these may hold a ( or )
  if (/^\(\?[imx]*x[imx]*\)/.test(source = String(source))) {
    let s = '';
    for (let i = 0; i < source.length; i++) {
      if (source[i] === '\\') s += source.slice(i, ++i + 1);
      else if (source[i] === '[') { const end = classEnd(source, i); s += source.slice(i, end); i = end - 1; }
      else if (source[i] === '#') while (i + 1 < source.length && source[i + 1] !== '\n') i++;
      else if (!/\s/.test(source[i])) s += source[i];
    }
    source = s.replace(/^\(\?([imx]*)\)/, (all, f) => f === 'x' ? '' : '(?' + f.replace('x', '') + ')');
  }
  // names first: \g may come before its group
  (function name(s) {
    for (let i = 0, n = 0; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '[') i = classEnd(s, i) - 1;
      else if (s[i] === '(') {
        const m = /^\((?:\?<([A-Za-z_]\w*)>|(?!\?))/.exec(s.slice(i));
        if (!m) continue;
        n++;
        const g = { number: n, source: s.slice(i + m[0].length, groupEnd(s, i + m[0].length)) };
        groups[n] = g;
        if (m[1]) groups[m[1]] = g;
      }
    }
  })(source);

  const bothCases = c => c.toLowerCase() !== c.toUpperCase() ? c.toLowerCase() + c.toUpperCase() : c;

  function escape(s, i, inClass) { // of what starts with a \ at i: [text, end]
    const c = s[i + 1];
    let m;
    if (c === undefined) return ['\\\\', i + 1];
    if ((m = /^\\[pP]\{(\^?)(\w+)\}/.exec(s.slice(i)))) {
      const set = PROPERTY[m[2]] || PROPERTY[m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()];
      if (!set) { warnings.add('unknown ' + m[0]); return [inClass ? '' : '(?!)', i + m[0].length]; }
      const not = (s[i + 1] === 'P') !== !!m[1];
      return [inClass ? (not ? '' : set) : '[' + (not ? '^' : '') + set + ']', i + m[0].length];
    }
    if ((m = /^\\x\{([0-9a-fA-F]+)\}/.exec(s.slice(i)))) {
      const n = parseInt(m[1], 16);
      return [n > 0xffff ? '\\uffff' : '\\u' + ('000' + n.toString(16)).slice(-4), i + m[0].length];
    }
    if (c === 'h') return [inClass ? HEX : '[' + HEX + ']', i + 2];
    if (c === 'H' && !inClass) return ['[^' + HEX + ']', i + 2];
    if (c === 'a') return ['\\x07', i + 2];
    if (c === 'e') return ['\\x1b', i + 2];
    if (!inClass) {
      if (c === 'A') return ['^', i + 2];
      if (c === 'Z') return ['$', i + 2];
      if (c === 'z') return ['(?![\\s\\S])', i + 2];
      if (c === 'G') return ['\\G', i + 2];
      if (c === 'R') return ['(?:\\r\\n|[\\n\\v\\f\\r])', i + 2];
      if (c === 'K') { warnings.add('\\K ignored'); return ['', i + 2]; }
      if ((m = /^\\k<(\w+)>/.exec(s.slice(i)))) return ['\\' + (groups[m[1]] || {}).number, i + m[0].length];
    }
    // needless ones stay: they mean the same in JavaScript
    return [s.slice(i, i + 2), i + 2];
  }

  // As JavaScript has no classes in classes and no &&, these become (?:[...]|[...])
  // and (?:(?=[...])[...]).
  function charClass(s, i, fold) {
    const end = classEnd(s, i);
    let k = i + 1, set = '', not = false, others = [], both = [];
    const made = () => {
      const all = (set || !others.length ? ['[' + set + ']'] : []).concat(others);
      return all.length > 1 ? '(?:' + all.join('|') + ')' : all[0];
    };
    if (s[k] === '^') { not = true; k++; }
    if (s[k] === ']') { set += '\\]'; k++; }
    while (k < end - 1) {
      let m, piece = '';
      if ((m = /^\[:(\^?)(\w+):\]/.exec(s.slice(k)))) {
        if (!POSIX[m[2]]) warnings.add('unknown ' + m[0]);
        else if (m[1]) others.push('[^' + POSIX[m[2]] + ']');
        else piece = POSIX[m[2]];
        k += m[0].length;
      } else if (s[k] === '[') { // a class in a class
        const inner = charClass(s, k, fold);
        if (/^\[(?!\^)/.test(inner[0])) piece = inner[0].slice(1, -1); else others.push(inner[0]);
        k = inner[1];
      } else if (s.startsWith('&&', k)) { both.push(made()); set = ''; others = []; k += 2; }
      else if (/^\\(?:P\{(?!\^)|p\{\^)/.test(s.slice(k))) { const r = escape(s, k, false); others.push(r[0]); k = r[1]; }
      else if (s[k] === '\\') [piece, k] = escape(s, k, true);
      else {
        m = /^([a-zA-Z])-([a-zA-Z])/.exec(s.slice(k));
        piece = m ? m[0] : s[k];
        if (fold && m) piece += m[0].toLowerCase() === m[0] ? m[0].toUpperCase() : m[0].toLowerCase();
        else if (fold) piece = bothCases(piece);
        k += m ? 3 : 1;
      }
      set += piece;
    }
    if (!both.length && !others.length) return ['[' + (not ? '^' : '') + set + ']', end];
    both.push(made());
    const last = both.pop(), all = both.length ? '(?:' + both.map(x => '(?=' + x + ')').join('') + last + ')' : last;
    return [not ? '(?:(?!' + all + ')[\\s\\S])' : all, end];
  }

  // depth: how deep in \g<name>, where no group counts
  function convert(s, flags, depth) {
    let out = '', i = 0, atomEnd = false, atomStart = 0;
    flags = Object.assign({}, flags);
    while (i < s.length) {
      const c = s[i];
      let m;
      if (flags.x && /\s/.test(c)) { i++; continue; }
      if (flags.x && c === '#') { while (i < s.length && s[i] !== '\n') i++; continue; }
      if ((m = /^(?:[*+?]|\{\d*,?\d*\})/.exec(s.slice(i))) && atomEnd && m[0] !== '{}' && m[0] !== '{,}') {
        let q = m[0].replace('{,', '{0,');
        i += m[0].length;
        // JavaScript repeats no look-behind, and no assertion
        if (/^\(\?<?[=!]/.test(out.slice(atomStart)) || /^(?:\$|\^|\\[bBG])$/.test(out.slice(atomStart))) out = out.slice(0, atomStart) + '(?:' + out.slice(atomStart) + ')';
        if (s[i] === '+' ) i++; // possessive: only faster
        else if (s[i] === '?') { q += '?'; i++; }
        out += q;
        while (/[*+?]/.test(s[i] || '')) { out = out.slice(0, atomStart) + '(?:' + out.slice(atomStart) + ')' + s[i]; i++; }
        atomEnd = false;
        continue;
      }
      atomStart = out.length;
      atomEnd = true;
      if (c === '\\') {
        if ((m = /^\\g<(\w+)>/.exec(s.slice(i)))) {
          const g = groups[m[1]];
          out += !g || depth >= 3 ? '(?!)' : '(?:' + convert(g.source, flags, depth + 1) + ')';
          i += m[0].length;
        } else if (/^\\[1-9]/.test(s.slice(i)) && depth && !isEnd) { warnings.add('back reference in \\g<>'); out += '(?!)'; i += 2; }
        else { const r = escape(s, i, false); out += r[0]; i = r[1]; }
      } else if (c === '[') {
        const r = charClass(s, i, flags.i);
        out += r[0]; i = r[1];
      } else if (c === '(') {
        if (s.startsWith('(?#', i)) { i = s.indexOf(')', i) + 1; atomEnd = false; continue; }
        if ((m = /^\(\?([imx]*)(?:-([imx]+))?([:)])/.exec(s.slice(i)))) {
          const f = Object.assign({}, flags);
          for (const x of m[1]) f[x] = true;
          for (const x of m[2] || '') f[x] = false;
          i += m[0].length;
          if (m[3] === ')') { Object.assign(flags, f); atomEnd = false; continue; } // to the end of the group
          const end = groupEnd(s, i);
          out += '(?:' + convert(s.slice(i, end), f, depth) + ')';
          i = end + 1;
        } else {
          m = /^\((?:\?(?:<?[=!]|>|<\w+>))?/.exec(s.slice(i));
          const end = groupEnd(s, i + m[0].length), plain = m[0] === '(' || /\w/.test(m[0]);
          if (plain && !depth) count++;
          out += (plain ? depth ? '(?:' : '(' : m[0] === '(?>' ? '(?:' : m[0]) + convert(s.slice(i + m[0].length, end), flags, depth) + ')';
          i = end + 1;
        }
      } else if (c === '|') { out += c; i++; atomEnd = false; }
      else if (c === '.' && flags.m) { out += '[\\s\\S]'; i++; }
      else if (flags.i && /[a-zA-Z]/.test(c)) { out += '[' + bothCases(c) + ']'; i++; }
      else if (c === ']' || c === '}' || c === '{') { out += '\\' + c; i++; }
      else { out += c; i++; }
    }
    return out;
  }

  const out = convert(String(source), {}, 0);
  try { new RegExp((isEnd ? out.replace(/\\[1-9]/g, 'x') : out).replace(/\\G/g, ''), 'm'); }
  catch (e) { warnings.add('not converted, never matches: ' + e.message.slice(-80) + ' in ' + String(source).slice(0, 80)); return '(?!)'; }
  return out;
}

/* ---------- scopes ---------- */

// What is in the parentheses of group n.
function groupText(source, n) {
  if (!n) return source;
  for (let i = 0, k = 0, from = -1, depth = 0; i < String(source).length; i++) {
    const c = source[i];
    if (c === '\\') { i++; continue; }
    if (c === '[') { while (++i < source.length && (source[i] !== ']' || /[[^]/.test(source[i - 1]))) if (source[i] === '\\') i++; continue; }
    if (c === '(') {
      if (/^\((?!\?(?!<\w))/.test(source.slice(i, i + 4)) && ++k === n) { from = i + 1; depth = 0; }
      depth++;
    } else if (c === ')' && !--depth && from !== -1) return source.slice(from, i);
  }
  return '';
}

// Those of the themes in Sked. null: like what is around it.
function scope(names, id, settings, from, source) {
  let best = null;
  for (const name of String(names || '').split(/\s+/)) {
    if (!name) continue;
    const dotted = name + '.', is = start => dotted.startsWith(start + '.');
    const own = (settings.scopes || []).find(([start, , key]) => is(start) && (!key || key === from.key));
    const kind = (...n) => n.join('.') + '.' + id;
    let found = null;
    if ((settings.definitions || []).some(([start, key, text]) =>
      is(start) && (!key || key === from.key) && (!text || (from.rule.match || from.rule.begin || '').includes(text)))) return kind('support.function.newdef');
    if (own) found = own[1] && own[1] + '.' + id;
    else if (is('source') || /^meta\.(template\.expression|embedded|interpolation)\b/.test(name)) found = 'source.' + id;
    else if (/\.regexp?(\.|$)/.test(name) && !is('constant.character.escape') && !is('invalid')) found = is('punctuation.definition.string') ? kind('punctuation.definition.string', name.includes('.end') ? 'end' : 'begin') : kind('string.regexp');
    else if (is('comment')) found = is('comment.line') ? kind('comment.line') : kind('comment.block');
    else if (is('string')) found = is('string.regexp') ? kind('string.regexp') : is('string.quoted') ? kind(...name.split('.').slice(0, 3)) : kind('string.other');
    else if (is('punctuation.definition.string')) found = kind('punctuation.definition.string', name.includes('.end') ? 'end' : 'begin');
    else if (/^punctuation\.(definition\.template-expression|section\.embedded|definition\.interpolation)/.test(name)) found = kind('punctuation.section.embedded');
    else if (is('constant.numeric') || is('constant.language') || is('constant.character')) found = kind(...name.split('.').slice(0, is('constant.character.escape') ? 3 : 2));
    else if (is('constant')) found = kind('constant.other');
    else if (is('invalid.illegal')) found = kind('invalid.illegal');
    else if (is('keyword.operator')) found = /[a-z]{2}/.test(String(source).replace(/\\[pP]\{\w+\}|\\u\w{4}|\(\?<\w+>|\\./g, '').replace(/\[[^\]]*\]/g, '')) ? kind('keyword.operator') : null;
    else if (is('keyword') || is('storage')) found = is('keyword.control.directive') || is('meta.preprocessor') ? kind('keyword.control.directive') : is('keyword.control') ? kind('keyword.control') : kind('keyword.other');
    else if (is('support.constant')) found = kind('constant.other');
    else if (/^(entity|variable|support)\./.test(name)) found = kind('variable.other');
    if (found) best = found;
  }
  return best;
}

/* ---------- rules ---------- */

function convertGrammar(tm, id, settings) {
  const repository = {};
  const drop = settings.drop || [];
  const dropped = (rule, key) => drop.some(d => typeof d === 'string' ? d === '#' + key && !rule || rule && rule.include === d :
    d[0] === key && rule && (rule.match || rule.begin || '').includes(d[1]));

  function captures(list, from, source) {
    if (!list) return undefined;
    const out = {};
    for (const n of Object.keys(list)) {
      const name = scope(list[n].name, id, settings, from, groupText(source, +n)), patterns = list[n].patterns && rules(list[n].patterns, from.key);
      if (name) out[n] = { name };
      if (patterns && patterns.length) (out[n] = out[n] || {}).patterns = patterns;
    }
    return Object.keys(out).length ? out : undefined;
  }

  function rule(r, key) {
    if (dropped(r, key) || r.disabled) return null;
    if (r.include) {
      const to = r.include === '$self' || r.include === '$base' || r.include === tm.scopeName ? '$self' : r.include;
      if (to !== '$self' && to[0] !== '#') { warnings.add('left out: include ' + to); return null; }
      return { include: to === '$self' ? '#$self' : to };
    }
    const from = { key, rule: r }, out = {};
    for (const k of Object.keys(r.repository || {})) if (!repository[k]) group(r.repository[k], k);
    if (r.while) { warnings.add('left out: a rule with while'); return null; }
    let name = scope(r.name, id, settings, from, r.match || r.begin), content = scope(r.contentName, id, settings, from, r.begin);
    if (content && /^(string|comment)/.test(content) && (!name || /^comment/.test(content))) { name = content; content = null; }
    if (name) out.name = name;
    if (content) out.contentName = content;
    if (r.match != null) {
      out.match = regex(r.match);
      out.captures = captures(r.captures, from, r.match);
      if (!out.captures) delete out.captures;
    } else if (r.begin != null) {
      out.begin = regex(r.begin);
      out.beginCaptures = captures(r.beginCaptures || r.captures, from, r.begin);
      out.end = regex(r.end == null ? '(?!)' : r.end, true);
      out.endCaptures = captures(r.endCaptures || r.captures, from, r.end);
      if (r.applyEndPatternLast) out.applyEndPatternLast = true;
      for (const k of ['beginCaptures', 'endCaptures']) if (!out[k]) delete out[k];
      // so that the editor sees the plain markers
      if (/^comment\.block/.test(name || '')) for (const k of ['begin', 'end']) if (!out[k + 'Captures']) out[k] = out[k].replace(/^\(([^()]*(?:\\[()][^()]*)*)\)$/, '$1');
    }
    if (r.patterns) out.patterns = rules(r.patterns, key);
    return r.match != null || r.begin != null || out.patterns && out.patterns.length ? out : null;
  }
  const rules = (list, key) => list.map(r => rule(r, key)).filter(Boolean);

  function group(r, key) {
    repository[key] = {}; // it may include itself
    const made = !dropped(null, key) && rule(r, key);
    if (made) repository[key] = made; else delete repository[key];
  }
  for (const key of Object.keys(tm.repository || {})) group(tm.repository[key], key);
  repository.$self = { patterns: rules(tm.patterns, 'patterns') };
  Object.assign(repository, settings.replace || {});
  for (const [where, list] of [['before', settings.before || {}], ['after', settings.after || {}]]) {
    for (const key of Object.keys(list)) {
      const old = repository[key];
      if (!old) { warnings.add('no such rule: ' + key); continue; }
      const all = old.match == null && old.begin == null ? old.patterns : [old];
      repository[key] = { patterns: where === 'before' ? list[key].concat(all) : all.concat(list[key]) };
    }
  }

  // only what is in use
  const used = new Set();
  (function use(r) {
    if (!r || typeof r !== 'object') return;
    if (typeof r.include === 'string') {
      const key = r.include.slice(1);
      if (!repository[key]) warnings.add('no such rule: ' + r.include);
      else if (!used.has(key)) { used.add(key); use(repository[key]); }
    }
    for (const v of Object.values(r)) use(v);
  })([{ include: '#$self' }]);
  for (const key of Object.keys(repository)) if (!used.has(key)) delete repository[key];
  return { patterns: [{ include: '#$self' }], repository };
}

/* ---------- all together ---------- */

function convert(text, id, settings) {
  const tm = /^\s*[{[]/.test(text) ? JSON.parse(text) : readPlist(text);
  if (!tm || !tm.patterns) throw new Error('this is no TextMate grammar');
  warnings.clear();
  const out = {
    id, name: settings.name || tm.name || id,
    extensions: settings.extensions || (tm.fileTypes || []).slice(),
    textmate: true
  };
  if (settings.source) out.source = settings.source;
  Object.assign(out, settings.keys || {});
  if (settings.definitions) { out.definitionScopes = ['support.function.newdef']; out.globalDefinitions = true; }
  if (!out.atomScopes) out.atomScopes = ['variable.other', 'support.function.newdef', 'keyword', 'constant'];
  if (out.wordChars == null) out.wordChars = '';
  out.brackets = [['(', ')'], ['[', ']'], ['{', '}']];
  return Object.assign(out, convertGrammar(tm, id, settings));
}

// What a VS Code extension with the grammar in it says about its language.
function fromExtension(file) {
  const keys = {}, found = { keys };
  // these files may have comments and commas before a closing bracket
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/.*|\/\*[^]*?\*\//g, '$1').replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, '$1'));
  for (let dir = path.dirname(path.resolve(file)), i = 0; i < 3; i++, dir = path.dirname(dir)) {
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    try {
      const c = read(path.join(dir, 'package.json')).contributes || {};
      const g = (c.grammars || []).find(x => path.resolve(dir, x.path) === path.resolve(file) && x.language);
      const list = (c.languages || []).filter(x => g && x.id === g.language), l = Object.assign({}, ...list);
      if (!g) break;
      found.extensions = [].concat(...list.map(x => x.extensions || [])).map(x => x.replace(/^\./, ''));
      if (l.aliases) found.name = l.aliases[0];
      if (l.configuration) {
        const conf = read(path.join(dir, l.configuration)), line = (conf.comments || {}).lineComment;
        if (line) keys.lineComment = line.comment || line;
        if (JSON.stringify(conf.brackets || []).includes('["{","}"]')) keys.indent = 'braces';
      }
    } catch (e) { console.error('note: ' + dir + ': ' + e.message); }
    break;
  }
  return found;
}

module.exports = { convert, regex, readPlist, warnings };

if (require.main === module) {
  const [file, idArg, output] = process.argv.slice(2);
  if (!file) { console.error('usage: node tools/textmate.js <TextMate grammar> [<id> [<output>]]'); process.exit(2); }
  const all = JSON.parse(fs.readFileSync(path.join(__dirname, 'textmate.json'), 'utf8'));
  const id = idArg || path.basename(file).replace(/\..*$/, '').toLowerCase();
  if (!/^[\w-]+$/.test(id)) { console.error('bad id: ' + id); process.exit(2); }
  const grammar = convert(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''), id, all[id] || fromExtension(file));
  const to = output || path.join(__dirname, '..', 'grammars', id + '.json');
  fs.writeFileSync(to, JSON.stringify(grammar, null, 1) + '\n');
  warnings.forEach(w => console.error('note: ' + w));
  if (!all[id]) console.error('note: no entry for ' + id + ' in tools/textmate.json, so Go to Definition finds nothing');
  if (!grammar.extensions.length) console.error('note: no file extensions known, so it must be chosen by hand');
  console.log('written: ' + to);
}
