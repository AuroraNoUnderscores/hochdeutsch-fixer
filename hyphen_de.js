// German syllable hyphenation engine combining:
//   1. Frank Liang (1983) TeX pattern-trie evaluation (odd=allow, even=forbid)
//   2. Amtliche Regelung §107-§112 phonotactic maximal-onset syllabification
//   3. WFST compound & prefix morphological boundary awareness (wfst.js)
//
// Ensures reflowed PDF lines break German compounds and replacements cleanly
// ("Fahr-rad", "Stra-ßen-bahn", "Ent-schei-dung", "Kran-ken-haus") without
// splitting digraphs (ch, sch, ck, ph, th) or violating lefthyphenmin=2.
(function (root) {
  'use strict';

  if (!root.HD_LANG && typeof require === 'function') {
    try { require('./lang.js'); } catch {}
  }

  const VOWELS = new Set([...'aeiouäöüy']);
  const DIPHTHONGS = new Set(['ei', 'ai', 'au', 'äu', 'eu', 'ie', 'ey', 'ay', 'oi', 'ui']);

  // Indivisible consonant graphemes under the 1996 German spelling reform (§108)
  const INDIVISIBLE_3 = new Set(['sch']);
  const INDIVISIBLE_2 = new Set(['ch', 'ck', 'ph', 'th', 'rh', 'qu', 'ng']);

  // Legal German syllable-initial two-consonant onsets (Maximal Onset Principle)
  const LEGAL_ONSET_2 = new Set([
    'bl', 'br', 'dr', 'fl', 'fr', 'gl', 'gr', 'kl', 'kn', 'kr', 'pf', 'pl', 'pr',
    'sk', 'sl', 'sm', 'sp', 'st', 'tr', 'vr', 'wr', 'zw', 'ch', 'ck', 'ph', 'th', 'rh', 'qu',
  ]);
  const LEGAL_ONSET_3 = new Set(['sch', 'pfl', 'pfr', 'spl', 'spr', 'str', 'skr', 'skl']);
  const LEGAL_ONSET_4 = new Set(['schl', 'schm', 'schn', 'schr', 'schw']);

  // Productive German prefixes (morpheme boundary takes precedence over onset)
  const PREFIXES = [
    'zurück', 'wieder', 'weiter', 'heraus', 'herein', 'hinauf', 'hinaus', 'hinein',
    'gegen', 'hinter', 'nieder', 'unter', 'über', 'durch', 'selbst', 'haupt', 'grund',
    'voraus', 'vorbei', 'vorher', 'nach', 'miss', 'emp', 'ent', 'ver', 'zer',
    'auf', 'aus', 'bei', 'ein', 'her', 'hin', 'los', 'mit', 'vor', 'weg',
    'ab', 'an', 'be', 'er', 'ge', 'um', 'un', 'ur', 'zu',
  ];

  // Productive consonant-initial German derivational suffixes whose leading
  // boundary is a syllable boundary (vowel-initial suffixes like -ung, -isch,
  // -ieren resyllabify with the preceding consonant per Amtliche Regelung §108:
  // "Ent-schei-dung", not "Ent-scheid-ung").
  const SUFFIXES = [
    'schaften', 'heiten', 'keiten', 'schaft', 'lichkeit', 'lich', 'heit', 'keit',
    'lein', 'chen', 'ling', 'ment', 'tion', 'sion', 'tät', 'bar', 'sam', 'los',
    'voll', 'haft', 'frei', 'reich', 'halb',
  ];

  // ---------- Liang (1983) Pattern Trie ----------
  // Stores dotted patterns like ".ab1", "2ck", "1s2t", "c2h", "s2c2h", "1ß"
  // in a compact trie mapping character -> child node, with level arrays at leaves.
  class LiangTrie {
    constructor(patterns = []) {
      this.next = [new Map()];
      this.levels = [null];
      this.patternCount = 0;
      for (const p of patterns) this.addPattern(p);
    }

    addPattern(pat) {
      if (!pat) return;
      const letters = [];
      const nums = [];
      let expectNum = true;
      for (let i = 0; i < pat.length; i++) {
        const ch = pat[i];
        if (ch >= '0' && ch <= '9') {
          if (expectNum) { nums.push(ch.charCodeAt(0) - 48); expectNum = false; }
          else nums[nums.length - 1] = ch.charCodeAt(0) - 48;
        } else {
          if (expectNum) nums.push(0);
          letters.push(ch);
          expectNum = true;
        }
      }
      if (expectNum) nums.push(0);
      if (!letters.length) return;

      let state = 0;
      for (let i = 0; i < letters.length; i++) {
        const c = letters[i].charCodeAt(0);
        let nx = this.next[state].get(c);
        if (nx === undefined) {
          nx = this.next.length;
          this.next[state].set(c, nx);
          this.next.push(new Map());
          this.levels.push(null);
        }
        state = nx;
      }
      // Keep max priority if duplicate letter sequence is inserted
      if (!this.levels[state]) {
        this.levels[state] = Uint8Array.from(nums);
        this.patternCount++;
      } else {
        const cur = this.levels[state];
        for (let i = 0; i < nums.length; i++) if (nums[i] > cur[i]) cur[i] = nums[i];
      }
    }

    // Evaluate Liang priority vector over `.word.` (length L + 3).
    // Returns Uint8Array of length word.length + 1 where odd level at index k
    // permits hyphenation between word[k - 1] and word[k].
    evaluate(word) {
      const lower = word.toLowerCase();
      const s = '.' + lower + '.';
      const n = s.length;
      const points = new Uint8Array(n + 1);
      for (let i = 0; i < n; i++) {
        let state = 0;
        for (let j = i; j < n; j++) {
          const nx = this.next[state].get(s.charCodeAt(j));
          if (nx === undefined) break;
          state = nx;
          const lv = this.levels[state];
          if (lv) {
            for (let k = 0; k < lv.length; k++) {
              if (lv[k] > points[i + k]) points[i + k] = lv[k];
            }
          }
        }
      }
      // Offset 1 strips the leading '.'
      return points.slice(1, lower.length + 2);
    }

    // Return valid hyphenation indices (1-based character cut positions in word).
    positions(word, leftMin = 2, rightMin = 2) {
      const L = word.length;
      if (L < leftMin + rightMin) return [];
      const levels = this.evaluate(word);
      const out = [];
      for (let i = leftMin; i <= L - rightMin; i++) {
        if ((levels[i] & 1) === 1) out.push(i);
      }
      return out;
    }
  }

  // Core de-1996 Liang patterns encoding German orthographic invariants (digraph
  // protection, prefix/suffix boundaries, geminate splitting, vowel hiatus, ß).
  const CORE_DE_PATTERNS = [
    // Never split *inside* indivisible digraphs/trigraphs (c2h, s2c2h, c2k),
    // while allowing syllable breaks cleanly *before* them (1ch, 1sch, 1ck).
    'c2h', '1ch', 's2c2h', '1sch', 'c2k', '1ck',
    'p2h', '1ph', 't2h', '1th', 'r2h', 'q2u', '1qu', 'n2g',
    // Protect diphthongs from splitting internally
    'e2i', 'a2i', 'a2u', 'ä2u', 'e2u', 'i2e', 'o2i', 'u2i',
    // Split geminate consonants cleanly (ss, ff, ll, mm, nn, pp, rr, tt, bb, dd, gg, kk, zz)
    'b1b', 'd1d', 'f1f', 'g1g', 'k1k', 'l1l', 'm1m', 'n1n', 'p1p', 'r1r', 's1s', 't1t', 'z1z',
    // ß moves to onset after long vowel / diphthong ("Stra-ße", "Grö-ße", "Ma-ße")
    '1ß', 'ß2t', 'ß2s', '2ß.', 'a1ß', 'e1ß', 'i1ß', 'o1ß', 'u1ß', 'ä1ß', 'ö1ß', 'ü1ß',
    // Productive prefix breaks (high priority 3/5)
    '.ab3', '.an3', '.auf3', '.aus3', '.be3', '.bei3', '.durch3', '.ein3', '.emp3',
    '.ent3', '.er3', '.ge3', '.gegen3', '.haupt3', '.her3', '.hin3', '.hinter3',
    '.los3', '.miss3', '.mit3', '.nach3', '.nieder3', '.selbst3', '.über3',
    '.um3', '.un3', '.unter3', '.ur3', '.ver3', '.vor3', '.weg3', '.weiter3',
    '.wieder3', '.zer3', '.zu3', '.zurück3',
    // Prefix false-positive guards (e.g. "be-st" -> ok, "er-ste" -> ok, but not "be-i", "ge-nug" -> ge-nug ok, not "an-der" -> an-der ok, protect "au-to", "eu-ro")
    '.au2t', '.eu2r', '.be2i', '.ge2i', '.ve2r2e', '.er2b', '.er2d', '.an2g',
    // Common consonant-initial German suffix boundaries
    '3heit', '3keit', '3schaft', '3lich',
    '3chen.', '3lein.', '3ling', '3ment', '3tion', '3sion', '3tät', '3bar.',
    '3sam.', '3los.', '3voll.', '3haft', '3frei.', '3reich.',
    // Never orphan single consonant before word end
    '2b.', '2c.', '2d.', '2f.', '2g.', '2h.', '2k.', '2l.', '2m.', '2n.', '2p.', '2r.', '2s.', '2t.', '2v.', '2w.', '2x.', '2z.',
    // General V-C-V onset rule approximations
    'a1b', 'a1d', 'a1f', 'a1g', 'a1k', 'a1l', 'a1m', 'a1n', 'a1p', 'a1r', 'a1s', 'a1t', 'a1w', 'a1z',
    'e1b', 'e1d', 'e1f', 'e1g', 'e1k', 'e1l', 'e1m', 'e1n', 'e1p', 'e1r', 'e1s', 'e1t', 'e1w', 'e1z',
    'i1b', 'i1d', 'i1f', 'i1g', 'i1k', 'i1l', 'i1m', 'i1n', 'i1p', 'i1r', 'i1s', 'i1t', 'i1w', 'i1z',
    'o1b', 'o1d', 'o1f', 'o1g', 'o1k', 'o1l', 'o1m', 'o1n', 'o1p', 'o1r', 'o1s', 'o1t', 'o1w', 'o1z',
    'u1b', 'u1d', 'u1f', 'u1g', 'u1k', 'u1l', 'u1m', 'u1n', 'u1p', 'u1r', 'u1s', 'u1t', 'u1w', 'u1z',
    'ä1b', 'ä1d', 'ä1f', 'ä1g', 'ä1k', 'ä1l', 'ä1m', 'ä1n', 'ä1p', 'ä1r', 'ä1s', 'ä1t', 'ä1z',
    'ö1b', 'ö1d', 'ö1f', 'ö1g', 'ö1k', 'ö1l', 'ö1m', 'ö1n', 'ö1p', 'ö1r', 'ö1s', 'ö1t', 'ö1z',
    'ü1b', 'ü1d', 'ü1f', 'ü1g', 'ü1k', 'ü1l', 'ü1m', 'ü1n', 'ü1p', 'ü1r', 'ü1s', 'ü1t', 'ü1z',
    // Split clusters where C1C2 is not a valid single onset
    'l1b', 'l1d', 'l1f', 'l1g', 'l1k', 'l1m', 'l1n', 'l1p', 'l1s', 'l1t', 'l1z',
    'r1b', 'r1d', 'r1f', 'r1g', 'r1k', 'r1m', 'r1n', 'r1p', 'r1s', 'r1t', 'r1w', 'r1z',
    'n1b', 'n1d', 'n1f', 'n1k', 'n1l', 'n1m', 'n1p', 'n1r', 'n1s', 'n1t', 'n1w', 'n1z',
    'm1b', 'm1f', 'm1p', 'm1s', 'm1t', 's1t', 's1p', 's1k', 's1m', 's1n', 't1z', 'p1f',
    // Protect consonant clusters before vowels when they form an indivisible onset
    '2b2r', '2d2r', '2f2r', '2g2r', '2k2r', '2p2r', '2t2r', '2b2l', '2f2l', '2g2l', '2k2l', '2p2l',
    // Prevent consonant-before-consonant split at word start
    '.b2', '.c2', '.d2', '.f2', '.g2', '.h2', '.k2', '.l2', '.m2', '.n2', '.p2', '.r2', '.s2', '.t2', '.v2', '.w2', '.z2',
  ];

  let _defaultTrie = null;
  function getDefaultTrie() {
    return (_defaultTrie ||= new LiangTrie(CORE_DE_PATTERNS));
  }

  // ---------- Amtliche Regelung §107-§112 Phonotactic Syllabifier ----------
  // Splits a single morphological piece (already separated at compound boundaries)
  // into valid German orthographic syllables using vowel-nucleus detection and
  // maximal-onset consonant cluster division.
  function hasVowel(str, a, b) {
    for (let i = a; i < b; i++) if (VOWELS.has(str[i])) return true;
    return false;
  }

  function syllabifyPiece(piece) {
    const w = piece.toLowerCase();
    const L = w.length;
    if (L < 4) return [];

    // Locate vowel nuclei (treating diphthongs as one nucleus)
    const nuclei = [];
    for (let i = 0; i < L;) {
      if (VOWELS.has(w[i])) {
        const start = i;
        if (i + 1 < L && DIPHTHONGS.has(w.slice(i, i + 2))) i += 2;
        else i += 1;
        nuclei.push([start, i]);
      } else {
        i++;
      }
    }
    if (nuclei.length < 2) return [];

    const cuts = [];
    for (let n = 0; n < nuclei.length - 1; n++) {
      const cStart = nuclei[n][1];
      const cEnd = nuclei[n + 1][0];
      const cluster = w.slice(cStart, cEnd);
      const clen = cluster.length;

      let splitAt = -1;
      if (clen === 0) {
        // Hiatus between two distinct vowels ("Be-am-te", "Muse-um")
        splitAt = cStart;
      } else if (clen === 1) {
        // Single consonant goes to next syllable ("Va-ter", "Stra-ße")
        splitAt = cStart;
      } else if (clen === 2) {
        if (INDIVISIBLE_2.has(cluster)) {
          // ch, ck, ph, th, rh, qu stay together in the onset (1996 reform: Zu-cker, ma-chen)
          // except ng ("fin-ger" -> Fin-ger splits n-g!)
          splitAt = cluster === 'ng' ? cStart + 1 : cStart;
        } else if (cluster[0] === cluster[1]) {
          // Geminates always split ("kom-men", "Was-ser", "Bür-ger")
          splitAt = cStart + 1;
        } else if (LEGAL_ONSET_2.has(cluster) && cluster !== 'st' && cluster !== 'sp' && cluster !== 'pf') {
          // True liquid/rhotic onsets ("re-geln" -> no, "ta-feln", "A-pril", "Ma-tri-ze")
          splitAt = cStart;
        } else {
          // Default 1996 rule: last consonant moves to onset ("Wes-te", "Knos-pe", "Kat-ze")
          splitAt = cStart + 1;
        }
      } else {
        // 3+ consonants: find maximal legal onset at the end of the cluster
        if (clen >= 4 && LEGAL_ONSET_4.has(cluster.slice(clen - 4))) {
          splitAt = cEnd - 4;
        } else if (LEGAL_ONSET_3.has(cluster.slice(clen - 3))) {
          splitAt = cEnd - 3;
        } else if (INDIVISIBLE_3.has(cluster.slice(clen - 3))) {
          splitAt = cEnd - 3;
        } else if (INDIVISIBLE_2.has(cluster.slice(clen - 2)) && cluster.slice(clen - 2) !== 'ng') {
          splitAt = cEnd - 2;
        } else if (LEGAL_ONSET_2.has(cluster.slice(clen - 2)) && cluster.slice(clen - 2) !== 'st' && cluster.slice(clen - 2) !== 'sp') {
          splitAt = cEnd - 2;
        } else {
          splitAt = cEnd - 1;
        }
        // Guard against splitting inside an indivisible digraph at splitAt
        if (splitAt > cStart && splitAt < cEnd) {
          if (INDIVISIBLE_2.has(w.slice(splitAt - 1, splitAt + 1)) && w.slice(splitAt - 1, splitAt + 1) !== 'ng') {
            splitAt--;
          } else if (splitAt >= cStart + 1 && w.slice(splitAt - 1, splitAt + 2) === 'sch') {
            splitAt--;
          } else if (splitAt >= cStart + 2 && w.slice(splitAt - 2, splitAt + 1) === 'sch') {
            splitAt -= 2;
          }
        }
      }

      if (splitAt >= 2 && splitAt <= L - 2 && hasVowel(w, 0, splitAt) && hasVowel(w, splitAt, L)) {
        cuts.push(splitAt);
      }
    }
    return cuts;
  }

  // Lightweight compound boundary finder using lang.js's existing German word
  // table (with ß -> ss folding) instead of allocating a separate per-frame trie.
  const FUGEN = ['', 's', 'es', 'n', 'en', 'e'];
  function findCompoundBoundaries(word) {
    const L = root.HD_LANG;
    if (!L) return [];
    const n = word.length;
    const minPart = 3;
    const best = new Array(n + 1).fill(null);
    best[n] = { cost: 0, next: -1 };
    for (let i = n - minPart; i >= 0; i--) {
      for (let j = i + minPart; j <= n; j++) {
        if (i === 0 && j === n) continue; // require an interior split
        const part = word.slice(i, j);
        if (!L.german(part.replace(/ß/g, 'ss'))) continue;
        for (let fi = 0; fi < FUGEN.length; fi++) {
          const f = FUGEN[fi];
          const j2 = j + f.length;
          if (f && j2 >= n) continue;
          if (j2 > n || (f && !word.startsWith(f, j))) continue;
          if (!best[j2]) continue;
          const cost = best[j2].cost + 10 + (f ? 1 : 0);
          if (!best[i] || cost < best[i].cost) best[i] = { cost, next: j2 };
        }
      }
    }
    if (!best[0]) return [];
    const bounds = [];
    for (let cur = best[0].next; cur > 0 && cur < n; cur = best[cur].next) bounds.push(cur);
    return bounds;
  }

  // ---------- Full Morphological + Phonotactic + Liang Hyphenator ----------
  // Returns sorted array of valid hyphenation points in `word` (each with a
  // quality tier: 'morph' for compound/prefix breaks, 'syllable' for phonotactic).
  let _cache = null;
  function getCache() {
    if (!_cache) _cache = root.HD_CACHE ? new root.HD_CACHE.S3FIFOCache(12000) : new Map();
    return _cache;
  }

  function hyphenateDetailed(word, { leftMin = 2, rightMin = 2, useCompound = true } = {}) {
    const clean = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    const lead = word.indexOf(clean);
    if (!clean || clean.length < leftMin + rightMin) return [];

    const cache = getCache();
    const key = clean.toLowerCase() + ':' + leftMin + ':' + rightMin + ':' + (useCompound ? 1 : 0);
    let cached = cache.get(key);
    if (!cached) {
      const lower = clean.toLowerCase();
      const L = lower.length;
      const morphBounds = new Set();

      // 1. Explicit internal hyphens (e.g. "E-Mail-Adresse") — already break points
      if (lower.includes('-')) {
        for (let i = 1; i < L - 1; i++) if (lower[i] === '-') morphBounds.add(i + 1);
      }

      // 2. Lexicon compound boundaries (e.g. Fahr|rad, Stra-ßen|bahn, Ver-wal-tungs|rat)
      if (useCompound && L >= 6 && !lower.includes('-')) {
        for (const b of findCompoundBoundaries(lower)) {
          const slicesSch = lower.slice(Math.max(0, b - 1), b + 2) === 'sch' || lower.slice(Math.max(0, b - 2), b + 1) === 'sch';
          const slicesDigraph = INDIVISIBLE_2.has(lower.slice(b - 1, b + 1));
          if (slicesSch || slicesDigraph) continue;
          if (b >= leftMin && b <= L - rightMin && hasVowel(lower, 0, b) && hasVowel(lower, b, L)) {
            morphBounds.add(b);
          }
        }
      }

      // 3. Productive German prefixes (e.g. Ent|scheidung, Ver|waltung)
      for (const pre of PREFIXES) {
        if (lower.startsWith(pre) && L - pre.length >= 3) {
          const b = pre.length;
          const tail = lower.slice(b);
          // Avoid splitting false prefixes like "Veranda" / "Bett" / "Erde" where tail has no vowel
          if (b >= leftMin && b <= L - rightMin && hasVowel(tail, 0, tail.length)) {
            if (pre.length >= 3 || (VOWELS.has(tail[0]) || /^(?:st|sp|sc|pr|tr|gr|kr|br|dr|fr|fl|gl|kl|pl|bl|z|w|m|n|l|r|h|g|k|d|t|f|s|v|b|p)/.test(tail))) {
              if (!(pre === 'be' && lower.startsWith('bei')) && !(pre === 'ge' && lower.startsWith('gei'))) {
                morphBounds.add(b);
                break;
              }
            }
          }
        }
      }

      // 4. Productive German derivational suffixes (never tear "sch" in "-schen"!)
      for (const suf of SUFFIXES) {
        if (lower.endsWith(suf) && L - suf.length >= 3) {
          const b = L - suf.length;
          if (suf === 'chen' && lower[b - 1] === 's') continue;
          if (b >= leftMin && b <= L - rightMin && hasVowel(lower, 0, b)) {
            morphBounds.add(b);
            break;
          }
        }
      }

      // 5. Syllabify each morphological piece independently so phonotactic rules
      //    never bleed across compound or prefix boundaries!
      const sortedMorph = [...morphBounds].sort((a, b) => a - b);
      const segs = [0, ...sortedMorph, L];
      const byPos = new Map();
      for (const b of sortedMorph) byPos.set(b, 'morph');
      const lv = getDefaultTrie().evaluate(lower);

      for (let s = 0; s < segs.length - 1; s++) {
        const a = segs[s], b = segs[s + 1];
        const piece = lower.slice(a, b);
        for (const relCut of syllabifyPiece(piece)) {
          const absCut = a + relCut;
          if (absCut >= leftMin && absCut <= L - rightMin && !byPos.has(absCut)) {
            // Double-check against Liang digraph-forbid rules
            if (lv[absCut] === 0 || (lv[absCut] & 1) === 1 || lv[absCut] < 2) {
              byPos.set(absCut, 'syllable');
            }
          }
        }
      }

      cached = [...byPos.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([at, kind]) => ({ at, kind, penalty: kind === 'morph' ? 35 : 50 }));
      if (!root.HD_CACHE && cache.size > 10000) cache.clear();
      cache.set(key, cached);
    }

    return cached.map(p => ({ at: lead + p.at, kind: p.kind, penalty: p.penalty }));
  }

  function hyphenatePositions(word, opts) {
    return hyphenateDetailed(word, opts).map(p => p.at);
  }

  function hyphenate(word, sep = '\u00AD', opts) {
    const pos = hyphenatePositions(word, opts);
    if (!pos.length) return word;
    let out = '', prev = 0;
    for (const p of pos) { out += word.slice(prev, p) + sep; prev = p; }
    return out + word.slice(prev);
  }

  const api = {
    LiangTrie,
    get defaultTrie() { return getDefaultTrie(); },
    CORE_DE_PATTERNS,
    syllabifyPiece,
    hyphenateDetailed,
    hyphenatePositions,
    hyphenate,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_HYPHEN = api;
})(globalThis);
