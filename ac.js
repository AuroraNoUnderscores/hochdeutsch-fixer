// Unicode-aware Aho-Corasick multi-pattern automaton with failure links,
// compressed dictionary-suffix links, and Latin-1 fast-path character tables.
// Replaces giant regex alternations (phrase replacement, metalinguistic cue
// scanning) with guaranteed O(n + z) worst-case single-pass matching and
// exact Unicode \p{L} word-boundary semantics.
(function (root) {
  'use strict';

  // Fast Unicode letter test: O(1) Uint8Array lookup for Latin-1 (covers >99.9%
  // of German/English/French/Italian text including äöüßÄÖÜéèêàç), falling back
  // to Unicode property regex for higher planes.
  const LATIN1_LETTER = new Uint8Array(256);
  const UNICODE_LETTER = /\p{L}/u;
  for (let c = 0; c < 256; c++) {
    if (UNICODE_LETTER.test(String.fromCharCode(c))) LATIN1_LETTER[c] = 1;
  }

  function isLetterAt(str, idx) {
    if (idx < 0 || idx >= str.length) return false;
    const code = str.charCodeAt(idx);
    if (code < 256) return LATIN1_LETTER[code] === 1;
    // Handle UTF-16 surrogate pairs cleanly.
    if (code >= 0xD800 && code <= 0xDBFF && idx + 1 < str.length) {
      return UNICODE_LETTER.test(str.slice(idx, idx + 2));
    }
    if (code >= 0xDC00 && code <= 0xDFFF && idx > 0) {
      return UNICODE_LETTER.test(str.slice(idx - 1, idx + 1));
    }
    return UNICODE_LETTER.test(str[idx]);
  }

  // Case-folding helper matching JS RegExp /iu for Latin text (incl. long s).
  function foldCharCode(code) {
    if (code >= 65 && code <= 90) return code + 32; // A-Z -> a-z
    if (code < 128) return code;
    if (code === 0x017F) return 115; // ſ -> s
    if (code === 0x1E9E) return 0x00DF; // ẞ -> ß
    if (code >= 0x00C0 && code <= 0x00DE && code !== 0x00D7) return code + 32;
    return String.fromCharCode(code).toLowerCase().charCodeAt(0);
  }

  function foldString(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 65 && c <= 90) out += String.fromCharCode(c + 32);
      else if (c < 128) out += s[i];
      else if (c === 0x017F) out += 's';
      else if (c === 0x1E9E) out += 'ß';
      else out += s[i].toLowerCase();
    }
    return out;
  }

  // Finite regular expression expander for literal-with-optionality patterns
  // like "doppeldeutig(?:e|en|er|keit)?" or "scharfes s(?!\p{L})".
  // Returns null if a branch uses unbounded quantifiers or unsupported syntax,
  // allowing callers to fall back transparently.
  function expandFinitePattern(expr) {
    const branches = splitTopLevel(expr, '|');
    const out = [];
    for (const raw of branches) {
      if (!raw) continue;
      let branch = raw;
      let forceEndBoundary = false;
      if (branch.endsWith('(?!\\p{L})')) {
        forceEndBoundary = true;
        branch = branch.slice(0, -9);
      }
      const expanded = expandConcat(branch);
      if (!expanded) return null;
      for (const lit of expanded) {
        if (lit) out.push({ pattern: lit, forceEndBoundary });
      }
    }
    return out;
  }

  function splitTopLevel(s, sep) {
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === sep && depth === 0) {
        parts.push(s.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(s.slice(start));
    return parts;
  }

  function expandConcat(s) {
    const tokens = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\') {
        if (i + 1 >= s.length) return null;
        const next = s[i + 1];
        if ('dDwWsSbBpP'.includes(next)) return null;
        tokens.push([next]);
        i += 2;
      } else if (ch === '(') {
        if (!s.startsWith('(?:', i)) return null;
        let depth = 1, j = i + 3;
        while (j < s.length && depth > 0) {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === '(') depth++;
          else if (s[j] === ')') depth--;
          j++;
        }
        if (depth !== 0) return null;
        const inner = s.slice(i + 3, j - 1);
        const alts = [];
        for (const sub of splitTopLevel(inner, '|')) {
          const ex = expandConcat(sub);
          if (!ex) return null;
          for (const x of ex) alts.push(x);
        }
        tokens.push(alts);
        i = j;
      } else if (ch === '[' || ch === '*' || ch === '+' || ch === '{' || ch === '.' || ch === '^' || ch === '$') {
        return null;
      } else {
        tokens.push([ch]);
        i++;
      }
      if (i < s.length && s[i] === '?') {
        const last = tokens[tokens.length - 1];
        if (!last.includes('')) last.push('');
        i++;
      }
    }
    let acc = [''];
    for (const opts of tokens) {
      if (acc.length * opts.length > 512) return null;
      const next = [];
      for (const prefix of acc) {
        for (const opt of opts) next.push(prefix + opt);
      }
      acc = next;
    }
    return acc;
  }

  // Automaton node:
  //   ascii: optional Int32Array(128) for O(1) ASCII transitions on dense nodes
  //   next:  Map<charCode, nodeId> for sparse/non-ASCII transitions
  //   fail:  failure link nodeId
  //   dict:  compressed dictionary-suffix link (nearest accepting ancestor via fail)
  //   out:   optional array of pattern indices ending at this exact node
  class AhoCorasick {
    constructor(entries, options = {}) {
      this.ignoreCase = !!options.ignoreCase;
      this.startBoundary = options.startBoundary !== false;
      this.endBoundary = options.endBoundary !== false;
      this.patterns = [];
      this.values = [];
      this.endFlags = [];
      this.lengths = [];
      this.maxLen = 0;

      // Node arrays (Structure-of-Arrays for compact memory layout & cache locality)
      this.next = [new Map()];
      this.fail = [0];
      this.dict = [0];
      this.out = [null];
      this.depth = [0];

      for (const entry of entries) {
        let raw, value, forceEnd;
        if (typeof entry === 'string') {
          raw = entry; value = entry; forceEnd = false;
        } else if (Array.isArray(entry)) {
          raw = entry[0]; value = entry[1]; forceEnd = !!entry[2];
        } else {
          raw = entry.pattern; value = entry.value ?? raw; forceEnd = !!entry.forceEndBoundary;
        }
        if (!raw) continue;
        const pat = this.ignoreCase ? foldString(raw) : raw;
        const id = this.patterns.length;
        this.patterns.push(pat);
        this.values.push(value);
        this.endFlags.push(this.endBoundary || forceEnd);
        this.lengths.push(pat.length);
        if (pat.length > this.maxLen) this.maxLen = pat.length;
        this._insert(pat, id);
      }

      this._buildFailureLinks();
      this._buildRootAsciiTable();
      this._ctxCache = null;
    }

    _insert(pat, patId) {
      let state = 0;
      for (let i = 0; i < pat.length; i++) {
        const ch = pat.charCodeAt(i);
        let nx = this.next[state].get(ch);
        if (nx === undefined) {
          nx = this.next.length;
          this.next[state].set(ch, nx);
          this.next.push(new Map());
          this.fail.push(0);
          this.dict.push(0);
          this.out.push(null);
          this.depth.push(i + 1);
        }
        state = nx;
      }
      if (!this.out[state]) this.out[state] = [patId];
      else this.out[state].push(patId);
    }

    _buildFailureLinks() {
      const queue = [];
      for (const [, child] of this.next[0]) {
        this.fail[child] = 0;
        this.dict[child] = 0;
        queue.push(child);
      }
      let head = 0;
      while (head < queue.length) {
        const u = queue[head++];
        for (const [ch, v] of this.next[u]) {
          let f = this.fail[u];
          while (f !== 0 && !this.next[f].has(ch)) f = this.fail[f];
          const target = this.next[f].get(ch) ?? 0;
          this.fail[v] = target;
          // Dictionary-suffix link compresses non-accepting failure hops.
          this.dict[v] = this.out[target] ? target : this.dict[target];
          queue.push(v);
        }
      }
    }

    _buildRootAsciiTable() {
      const table = new Int32Array(128);
      for (let c = 0; c < 128; c++) {
        const fc = this.ignoreCase ? foldCharCode(c) : c;
        table[c] = this.next[0].get(fc) ?? 0;
      }
      this.rootAscii = table;
    }

    _step(state, rawCode) {
      const ch = this.ignoreCase ? foldCharCode(rawCode) : rawCode;
      if (state === 0 && rawCode < 128) return this.rootAscii[rawCode];
      while (state !== 0 && !this.next[state].has(ch)) {
        state = this.fail[state];
      }
      if (state === 0 && rawCode < 128) return this.rootAscii[rawCode];
      return this.next[state].get(ch) ?? 0;
    }

    // Enumerate all boundary-valid matches in [startOffset, text.length),
    // invoking cb(start, end, patId) for each match.
    scan(text, cb, startOffset = 0) {
      if (!text || this.patterns.length === 0) return;
      let state = 0;
      const n = text.length;
      const startB = this.startBoundary;
      const endFlags = this.endFlags;
      const lengths = this.lengths;
      const outArr = this.out;
      const dictArr = this.dict;
      const nextArr = this.next;
      const failArr = this.fail;
      const rootAscii = this.rootAscii;
      const ic = this.ignoreCase;

      for (let i = startOffset; i < n; i++) {
        const raw = text.charCodeAt(i);
        if (state === 0 && raw < 128) {
          state = rootAscii[raw];
        } else {
          const ch = ic ? foldCharCode(raw) : raw;
          while (state !== 0 && !nextArr[state].has(ch)) state = failArr[state];
          state = (state === 0 && raw < 128) ? rootAscii[raw] : (nextArr[state].get(ch) ?? 0);
        }
        if (state === 0) continue;

        let u = outArr[state] ? state : dictArr[state];
        while (u !== 0) {
          const list = outArr[u];
          const end = i + 1;
          for (let k = 0; k < list.length; k++) {
            const pid = list[k];
            const start = end - lengths[pid];
            if (start < startOffset) continue;
            if (startB && isLetterAt(text, start - 1)) continue;
            if (endFlags[pid] && isLetterAt(text, end)) continue;
            cb(start, end, pid);
          }
          u = dictArr[u];
        }
      }
    }

    // Collect distinct matched surface forms (lowercased) in a single O(n + z) pass.
    distinct(text) {
      const seen = new Set();
      if (!text) return seen;
      this.scan(text, (start, end) => {
        seen.add(text.slice(start, end).toLowerCase());
      });
      return seen;
    }

    // Resumable distinct(context + ' ' + text): caches matches on `context`
    // that end strictly before context.length - (maxLen + 2) so neighbouring
    // paragraphs sharing a page/block context never rescan the prefix.
    distinctJoined(context, text) {
      if (!context) return this.distinct(text);
      let cached = this._ctxCache;
      if (!cached || cached.context !== context) {
        const matches = [];
        this.scan(context, (start, end) => {
          matches.push([start, end, context.slice(start, end).toLowerCase()]);
        });
        cached = { context, matches };
        this._ctxCache = cached;
      }
      const margin = this.maxLen + 4;
      let from = Math.max(0, context.length - margin);
      for (let i = 0; i < cached.matches.length; i++) {
        const m = cached.matches[i];
        if (m[0] < from && m[1] > from) from = m[1];
      }
      const out = new Set();
      for (let i = 0; i < cached.matches.length; i++) {
        const m = cached.matches[i];
        if (m[1] <= from) out.add(m[2]);
      }
      const joined = context + ' ' + text;
      this.scan(joined, (start, end) => {
        out.add(joined.slice(start, end).toLowerCase());
      }, from);
      return out;
    }

    // Leftmost-longest non-overlapping replacement, matching RegExp alternation
    // semantics when patterns are ordered longest-first, in O(n + z) time.
    replace(text, onMatch) {
      if (!text || this.patterns.length === 0) return { text, count: 0 };
      const bestAt = new Map();
      this.scan(text, (start, end, pid) => {
        const prev = bestAt.get(start);
        if (!prev || end > prev[0]) bestAt.set(start, [end, pid]);
      });
      if (bestAt.size === 0) return { text, count: 0 };

      const starts = [...bestAt.keys()].sort((a, b) => a - b);
      let out = '';
      let cursor = 0;
      let count = 0;
      for (let i = 0; i < starts.length; i++) {
        const s = starts[i];
        if (s < cursor) continue;
        const [e, pid] = bestAt.get(s);
        out += text.slice(cursor, s);
        const matched = text.slice(s, e);
        out += onMatch ? onMatch(matched, this.values[pid], s, e) : this.values[pid];
        cursor = e;
        count++;
      }
      out += text.slice(cursor);
      return { text: out, count };
    }

    stats() {
      return {
        patterns: this.patterns.length,
        states: this.next.length,
        maxPatternLength: this.maxLen,
      };
    }
  }

  // Build an Aho-Corasick automaton from a pipe-delimited finite regex string.
  function fromPatternString(expr, options = {}) {
    const expanded = expandFinitePattern(expr);
    if (!expanded) return null;
    return new AhoCorasick(expanded, options);
  }

  const api = { AhoCorasick, fromPatternString, expandFinitePattern, isLetterAt, foldString };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_AC = api;
})(globalThis);
