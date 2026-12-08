// Weighted Finite-State Transducer (WFST) for German compound morphology,
// phonologically conditioned Fugenlaute, and exact lattice entropy computation.
//
// Algebraic foundations:
//   - Tropical semiring:    (R U {+inf}, min, +, +inf, 0)       -> Viterbi best path
//   - Log semiring:         (R U {+inf}, -log(e^-a + e^-b), +)  -> exact partition function Z
//   - Expectation semiring: (Eisner 2002) lifted to log-space   -> exact Shannon entropy
//     H(Pi | w) = ln(Z) + E_Pi[cost(Pi)] in a single forward pass over the DAG!
//   - Prefix-indexed lexicon trie (compressed transition maps)  -> O(L) morpheme lookup
//   - K-best shortest paths over the morphological DAG          -> ranked compound splits
(function (root) {
  'use strict';

  if (!root.HD_LANG_DATA && typeof require === 'function') {
    try { require('./lang_data.js'); } catch {}
  }

  // ---------- Semiring definitions ----------

  const INF = Infinity;

  function logPlus(a, b) {
    if (a === INF) return b;
    if (b === INF) return a;
    if (a > b) { const t = a; a = b; b = t; }
    // -log(e^-a + e^-b) = a - log1p(e^(a - b))
    return a - Math.log1p(Math.exp(a - b));
  }

  const TROPICAL = {
    zero: INF,
    one: 0,
    plus: (a, b) => (a < b ? a : b),
    times: (a, b) => (a === INF || b === INF ? INF : a + b),
  };

  const LOG = {
    zero: INF,
    one: 0,
    plus: logPlus,
    times: (a, b) => (a === INF || b === INF ? INF : a + b),
  };

  // Log-space Expectation Semiring (Li & Eisner 2009):
  // Elements are pairs [nll, expectedWeightedCost] where:
  //   nll = -ln(p)  (negative log unnormalized probability)
  //   r   = E_unnorm[v] / p  (conditional expected cost under the sub-distribution)
  // This representation avoids underflow/overflow even for very long German compounds.
  const EXPECTATION = {
    zero: [INF, 0],
    one: [0, 0],
    plus(a, b) {
      if (a[0] === INF) return b;
      if (b[0] === INF) return a;
      const nll = logPlus(a[0], b[0]);
      // Weights wA = exp(nll - a[0]), wB = exp(nll - b[0]) sum to 1
      const wA = Math.exp(nll - a[0]);
      const wB = Math.exp(nll - b[0]);
      return [nll, wA * a[1] + wB * b[1]];
    },
    times(a, b) {
      if (a[0] === INF || b[0] === INF) return [INF, 0];
      return [a[0] + b[0], a[1] + b[1]];
    },
    // Lift a single arc cost c (in nats) into the expectation semiring:
    // probability mass = exp(-c), value = c -> conditional expectation = c.
    lift(cost) {
      return cost === INF ? [INF, 0] : [cost, cost];
    },
  };

  // ---------- German phonological Fugenlaut (linking morpheme) model ----------
  // Conditioned on the phonological/morphological tail of the left constituent
  // (following Fuhrhop 1998 & Duden Grammatik): returns penalty in nats.
  const S_DERIV = /(?:ung|heit|keit|schaft|ion|tät|tum|ling|ment|at|ität|schaft)$/;
  const SIBILANT = /(?:s|ß|ss|z|tz|x|sch)$/;
  const FEM_E = /[bcdfghjklmnpqrstvwxyzß]e$/;
  const FUGEN = ['', 's', 'es', 'n', 'en', 'e', 'er'];

  function fugeCost(leftWord, fuge, rightWord) {
    if (!rightWord || rightWord.length < 3) return INF;
    if (fuge === '') {
      // Bare compounding is default, slightly disfavoured only after mandatory -s- suffixes
      return S_DERIV.test(leftWord) ? 1.8 : 0.15;
    }
    if (fuge === 's') {
      if (SIBILANT.test(leftWord)) return INF; // phonotactically impossible (*Haus-s-tür)
      if (S_DERIV.test(leftWord)) return 0.05; // prototypical Fugen-s (Verwaltungsrat)
      if (/[aeiouäöüy]$/.test(leftWord)) return 2.4;
      return 0.85;
    }
    if (fuge === 'es') {
      if (/[aeiouäöüy]$/.test(leftWord)) return INF;
      if (/(?:d|t|g|k|b|p|nd|ld|rd)$/.test(leftWord)) return 1.1;
      return 2.2;
    }
    if (fuge === 'n') {
      if (FEM_E.test(leftWord) || /(?:el|er)$/.test(leftWord)) return 0.25;
      return 2.6;
    }
    if (fuge === 'en') {
      if (/[aeiouäöüy]$/.test(leftWord)) return INF;
      if (/(?:t|d|n|r|l|k|g|f|b|p|s|ß|ch|sch)$/.test(leftWord)) return 0.9;
      return 2.0;
    }
    if (fuge === 'e') {
      if (/[aeiouäöüy]$/.test(leftWord)) return INF;
      if (/(?:d|t|g|k|f|b|p|l|m|n|r)$/.test(leftWord)) return 1.2;
      return 2.5;
    }
    if (fuge === 'er') {
      if (/[aeiouäöüy]$/.test(leftWord)) return INF;
      if (/(?:d|t|g|k|b|l|n|r|s)$/.test(leftWord)) return 1.35;
      return 2.8;
    }
    return INF;
  }

  // Swiss -> German Fugenlaut divergence transducer table:
  // Swiss Standard German frequently uses Fugen-s / Fugen-e where German Standard
  // uses zero-fuge or -er- (e.g. Zugsverbindung -> Zugverbindung, Rindsfilet -> Rinderfilet).
  const SWISS_FUGE_RULES = [
    { prefix: 'zugs', repl: 'zug', minTail: 4, except: /^zugs(?:t|e$)/ },
    { prefix: 'rinds', repl: 'rinder', minTail: 4, except: null },
    { prefix: 'schweins', repl: 'schweine', minTail: 4, except: null },
    { prefix: 'bestandes', repl: 'bestands', minTail: 4, except: null },
    { prefix: 'produkte', repl: 'produkt', minTail: 4, except: /^produkten/ },
    { prefix: 'spital', repl: 'krankenhaus', minTail: 4, except: null },
    { prefix: 'unterhalts', repl: 'unterhaltungs', minTail: 6, except: /^unterhalts(?:pflicht|kosten|beitrag|zahl|anspruch|berech|werk|arbeit|dienst)/ },
    { prefix: 'gesuchs', repl: 'antrags', minTail: 4, except: null },
    { prefix: 'rekurs', repl: 'beschwerde', minTail: 4, except: /^rekursiv/ },
    { prefix: 'vernehmlassungs', repl: 'anhörungs', minTail: 4, except: null },
    { prefix: 'bewilligungs', repl: 'genehmigungs', minTail: 4, except: null },
  ];

  // ---------- Compact Prefix Trie over the German Lexicon ----------
  // Stores -ln(P(w)) weights in Float32 for fast O(L) prefix scanning from any
  // offset in a candidate compound word.
  const EXTRA_PARTS = [
    'filet', 'filets', 'keule', 'keulen', 'spinat', 'frikassee', 'medaillon', 'medaillons',
    'ragout', 'tatar', 'mousse', 'fond', 'entrecote', 'entrecôte', 'cordonbleu', 'piccata', 'gyros',
    'station', 'weg', 'wege', 'netz', 'tour', 'touren', 'strecke', 'strecken', 'fahrer', 'fahrerin',
    'verleih', 'parkplatz', 'keller', 'ständer', 'helm', 'kette', 'bremse', 'licht', 'tasche',
    'anfrage', 'anfragen', 'nummer', 'nummern', 'tarif', 'tarife', 'abo', 'abos', 'karte', 'karten',
    'verbindung', 'verbindungen', 'komposition', 'personal', 'begleiter', 'ausfall', 'verkehr',
    'braten', 'voressen', 'hack', 'wurst', 'würste', 'schnitzel', 'steak', 'geschnetzeltes',
    'salat', 'suppe', 'sauce', 'soße', 'kuchen', 'torte', 'brot', 'brötchen', 'creme', 'quark',
    'pflicht', 'verfahren', 'gesetz', 'verordnung', 'behörde', 'stelle', 'amt', 'dienst', 'liste',
    'bericht', 'antrag', 'entscheid', 'entscheidung', 'frist', 'dauer', 'kosten', 'gebühr', 'preis',
    'raum', 'zimmer', 'platz', 'haus', 'gebäude', 'anlage', 'betrieb', 'zentrum', 'bereich',
    'lehrgang', 'prüfung', 'zeugnis', 'abschluss', 'studium', 'semester', 'vorlesung', 'übung',
    'freundlich', 'tauglich', 'pflichtig', 'frei', 'fähig', 'sicher', 'gerecht', 'los', 'reich',
  ];

  class LexiconTrie {
    constructor() {
      this.next = [new Map()];
      this.cost = [INF]; // -ln P(word) in nats, or INF if not terminal
      this.count = 0;
    }

    insert(word, nats) {
      let s = 0;
      for (let i = 0; i < word.length; i++) {
        const ch = word.charCodeAt(i);
        let nx = this.next[s].get(ch);
        if (nx === undefined) {
          nx = this.next.length;
          this.next[s].set(ch, nx);
          this.next.push(new Map());
          this.cost.push(INF);
        }
        s = nx;
      }
      if (nats < this.cost[s]) {
        if (this.cost[s] === INF) this.count++;
        this.cost[s] = nats;
      }
    }

    has(word) {
      let s = 0;
      for (let i = 0; i < word.length; i++) {
        const nx = this.next[s].get(word.charCodeAt(i));
        if (nx === undefined) return false;
        s = nx;
      }
      return this.cost[s] < INF;
    }

    // Enumerate all matching dictionary words starting at str[pos..], invoking
    // cb(endIdx, costNats) in ascending length order. Transparently transduces
    // 'ß' -> 'ss' because wordfreq's lang_data.js folds ß to ss during build.
    matchFrom(str, pos, minLen, cb) {
      const n = str.length;
      const step = (state, i, seenLen) => {
        if (i >= n) return;
        const ch = str.charCodeAt(i);
        // Standard transition
        const nx = this.next[state].get(ch);
        if (nx !== undefined) {
          const len = seenLen + 1;
          if (len >= minLen && this.cost[nx] < INF) cb(i + 1, this.cost[nx]);
          step(nx, i + 1, len);
        }
        // Transducer transition: 'ß' (0xDF) -> 's' (115) -> 's' (115)
        if (ch === 0x00DF) {
          const s1 = this.next[state].get(115);
          const s2 = s1 !== undefined ? this.next[s1].get(115) : undefined;
          if (s2 !== undefined) {
            const len = seenLen + 1;
            if (len >= minLen && this.cost[s2] < INF) cb(i + 1, this.cost[s2]);
            step(s2, i + 1, len);
          }
        }
      };
      step(0, pos, 0);
    }
  }

  let sharedTrie = null;
  const LN10 = Math.LN10;

  function getTrie() {
    if (sharedTrie) return sharedTrie;
    const trie = new LexiconTrie();
    const deWords = root.HD_LANG_DATA?.de?.words;
    if (deWords) {
      for (const [cost10, list] of Object.entries(deWords)) {
        const nats = (+cost10 / 10) * LN10;
        const arr = list.split(' ');
        for (let i = 0; i < arr.length; i++) {
          const w = arr[i];
          if (w.length >= 2) trie.insert(w, nats);
        }
      }
    }
    for (const w of EXTRA_PARTS) trie.insert(w, 10.5);
    sharedTrie = trie;
    return trie;
  }

  // ---------- Lattice Construction & Semiring Solvers ----------

  // Build the compound segmentation DAG for a lowercase German string `w`.
  // Nodes: 0..L. Edges: { from, to, part, fuge, cost } where cost is in nats.
  // Each constituent must have length >= minPartLen (default 3) so short
  // function-word noise ("a", "in", "es") cannot spuriously fracture stems.
  function buildCompoundLattice(word, options = {}) {
    const w = word.toLowerCase();
    const L = w.length;
    const minPart = options.minPartLen ?? 3;
    const trie = options.trie || getTrie();
    const adj = Array.from({ length: L + 1 }, () => []);
    const rev = Array.from({ length: L + 1 }, () => []);
    const boundaryPenalty = options.boundaryPenalty ?? 1.65;

    // Optional initial Fugenlaut right after a known external head ("Offert|en|anfrage")
    if (options.allowLeadingFuge) {
      for (const f of ['s', 'es', 'n', 'en', 'e']) {
        if (w.startsWith(f) && L - f.length >= minPart) {
          const edge = { from: 0, to: f.length, part: '', fuge: f, cost: 0.7 };
          adj[0].push(edge);
          rev[f.length].push(edge);
        }
      }
    }

    for (let i = 0; i <= L - minPart; i++) {
      // Only expand reachable positions (node 0, or positions reachable via an edge)
      if (i > 0 && rev[i].length === 0) continue;
      trie.matchFrom(w, i, minPart, (j, wordCost) => {
        if (options.forceSplit && i === 0 && j === L) return;
        const part = w.slice(i, j);
        // Edge directly ending at j (no Fugenlaut after this constituent)
        const isTerminal = j === L;
        // Prefer fewer, longer morphemes via boundaryPenalty on interior splits.
        const stepCost = wordCost + (isTerminal ? 0 : boundaryPenalty);
        const edge = { from: i, to: j, part, fuge: '', cost: stepCost };
        adj[i].push(edge);
        rev[j].push(edge);

        if (!isTerminal) {
          // Also allow phonologically valid Fugenlaute transitioning from j -> j + f.length
          for (let fi = 1; fi < FUGEN.length; fi++) {
            const f = FUGEN[fi];
            const j2 = j + f.length;
            if (j2 + minPart > L || !w.startsWith(f, j)) continue;
            const fc = fugeCost(part, f, w.slice(j2));
            if (fc === INF) continue;
            const fEdge = { from: i, to: j2, part, fuge: f, cost: wordCost + boundaryPenalty + fc };
            adj[i].push(fEdge);
            rev[j2].push(fEdge);
          }
        }
      });
    }

    return { word: w, length: L, adj, rev };
  }

  // Exact single-pass semiring forward-pass on a DAG:
  //   - Tropical semiring -> shortest path cost + backpointers
  //   - Log semiring      -> negative log partition function (-ln Z)
  //   - Expectation       -> exact Shannon entropy H(Pi | w) in nats & bits!
  function solveLattice(lattice) {
    const L = lattice.length;
    const adj = lattice.adj;

    const trop = new Float64Array(L + 1).fill(INF);
    const back = new Array(L + 1).fill(null);
    const logAlpha = new Float64Array(L + 1).fill(INF);
    const expAlpha = Array.from({ length: L + 1 }, () => EXPECTATION.zero);

    trop[0] = TROPICAL.one;
    logAlpha[0] = LOG.one;
    expAlpha[0] = EXPECTATION.one;

    for (let u = 0; u < L; u++) {
      if (trop[u] === INF) continue;
      const edges = adj[u];
      for (let k = 0; k < edges.length; k++) {
        const e = edges[k];
        const v = e.to;
        // Tropical update
        const cand = TROPICAL.times(trop[u], e.cost);
        if (cand < trop[v]) {
          trop[v] = cand;
          back[v] = e;
        }
        // Log semiring update
        logAlpha[v] = LOG.plus(logAlpha[v], LOG.times(logAlpha[u], e.cost));
        // Expectation semiring update
        const lifted = EXPECTATION.lift(e.cost);
        expAlpha[v] = EXPECTATION.plus(expAlpha[v], EXPECTATION.times(expAlpha[u], lifted));
      }
    }

    if (trop[L] === INF) {
      return {
        valid: false,
        viterbiCost: INF,
        negLogZ: INF,
        freeEnergyGap: INF,
        entropyNats: 0,
        entropyBits: 0,
        posteriorTop: 0,
        parts: null,
        fugen: null,
        boundaries: [],
      };
    }

    // Reconstruct Viterbi path
    const edges = [];
    for (let cur = L; cur > 0;) {
      const e = back[cur];
      edges.push(e);
      cur = e.from;
    }
    edges.reverse();

    const parts = [];
    const fugen = [];
    const boundaries = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (e.part) parts.push(e.part);
      fugen.push(e.fuge);
      if (e.to < L) boundaries.push(e.to);
    }

    // Exact Shannon entropy H(Pi | w) = E_Pi[cost(Pi)] - (-ln Z) = expCost - negLogZ
    // Since P(pi) = exp(-cost(pi)) / Z, -sum P(pi) ln P(pi) = sum P(pi)(cost(pi) + ln Z)
    // = E[cost] - (-ln Z). Guaranteed >= 0 up to floating-point epsilon.
    const negLogZ = logAlpha[L];
    const expectedCost = expAlpha[L][1];
    const entropyNats = Math.max(0, expectedCost - negLogZ);
    const posteriorTop = Math.exp(negLogZ - trop[L]); // P(pi* | w) = exp(-c*)/Z

    return {
      valid: true,
      viterbiCost: trop[L],
      negLogZ,
      // Gibbs variational gap: viterbiCost - negLogZ = -ln P(pi* | w) >= 0
      freeEnergyGap: Math.max(0, trop[L] - negLogZ),
      entropyNats,
      entropyBits: entropyNats / Math.LN2,
      posteriorTop: Math.min(1, posteriorTop),
      parts,
      fugen,
      boundaries,
    };
  }

  // Exact K-best shortest paths over the DAG via backwards Dijkstra / A* best-first
  // search with exact remaining-distance heuristic h(u) = beta[u].
  function kBestPaths(lattice, k = 3) {
    const L = lattice.length;
    const adj = lattice.adj;
    const rev = lattice.rev;

    // Exact backward shortest-path potential beta[u] = dist(u -> L)
    const beta = new Float64Array(L + 1).fill(INF);
    beta[L] = 0;
    for (let u = L; u > 0; u--) {
      if (beta[u] === INF) continue;
      for (const e of rev[u]) {
        const cand = e.cost + beta[u];
        if (cand < beta[e.from]) beta[e.from] = cand;
      }
    }
    if (beta[0] === INF) return [];

    // Min-heap of partial paths prioritized by f = g + beta[node]
    const heap = [{ node: 0, g: 0, f: beta[0], edges: [] }];
    const push = item => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >>> 1;
        if (heap[p].f <= heap[i].f) break;
        const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp;
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          let l = 2 * i + 1, r = l + 1, sm = i;
          if (l < heap.length && heap[l].f < heap[sm].f) sm = l;
          if (r < heap.length && heap[r].f < heap[sm].f) sm = r;
          if (sm === i) break;
          const tmp = heap[i]; heap[i] = heap[sm]; heap[sm] = tmp;
          i = sm;
        }
      }
      return top;
    };

    const results = [];
    const maxPops = Math.max(256, k * 64);
    let pops = 0;
    while (heap.length && results.length < k && pops++ < maxPops) {
      const cur = pop();
      if (cur.node === L) {
        results.push({
          cost: cur.g,
          parts: cur.edges.filter(e => e.part).map(e => e.part),
          fugen: cur.edges.map(e => e.fuge),
          boundaries: cur.edges.filter(e => e.to < L).map(e => e.to),
        });
        continue;
      }
      for (const e of adj[cur.node]) {
        if (beta[e.to] === INF) continue;
        const g2 = cur.g + e.cost;
        push({ node: e.to, g: g2, f: g2 + beta[e.to], edges: [...cur.edges, e] });
      }
    }
    return results;
  }

  // High-level compound decomposition API (cached via S3-FIFO when available).
  const decompCache = root.HD_CACHE ? new root.HD_CACHE.S3FIFOCache(8000) : new Map();

  function decompose(word, options = {}) {
    const key = (options.allowLeadingFuge ? '1:' : '0:') + (options.forceSplit ? 'S:' : 'N:') + word.toLowerCase();
    if (!options.trie && decompCache.has(key)) return decompCache.get(key);
    const lattice = buildCompoundLattice(word, options);
    const res = solveLattice(lattice);
    if (!options.trie) {
      if (!root.HD_CACHE && decompCache.size > 5000) decompCache.clear();
      decompCache.set(key, res);
    }
    return res;
  }

  function decomposeKBest(word, k = 3, options = {}) {
    const lattice = buildCompoundLattice(word, options);
    return kBestPaths(lattice, k);
  }

  // Transduce Swiss Fugenlaut compounds (e.g. "Zugsverbindung" -> "Zugverbindung",
  // "Rindsfilet" -> "Rinderfilet") only when the remaining tail is a certified
  // German constituent in the WFST lexicon.
  function transduceSwissFuge(word) {
    if (!word || word.length < 7) return null;
    const lower = word.toLowerCase();
    for (const rule of SWISS_FUGE_RULES) {
      if (!lower.startsWith(rule.prefix)) continue;
      if (rule.except && rule.except.test(lower)) continue;
      const tail = lower.slice(rule.prefix.length);
      if (tail.length < rule.minTail) continue;
      const d = decompose(tail, { allowLeadingFuge: false });
      if (!d.valid) continue;
      const isUpperFirst = word[0] !== word[0].toLowerCase();
      const allCaps = word === word.toUpperCase() && word !== lower;
      const repl = allCaps
        ? rule.repl.toUpperCase() + word.slice(rule.prefix.length)
        : (isUpperFirst ? rule.repl[0].toUpperCase() + rule.repl.slice(1) : rule.repl) + word.slice(rule.prefix.length);
      return { word: repl, rule: rule.prefix + '->' + rule.repl, parts: [rule.repl, ...d.parts], entropyBits: d.entropyBits };
    }
    return null;
  }

  // Exported semirings & WFST operations
  const api = {
    TROPICAL,
    LOG,
    EXPECTATION,
    logPlus,
    fugeCost,
    LexiconTrie,
    getTrie,
    buildCompoundLattice,
    solveLattice,
    kBestPaths,
    decompose,
    decomposeKBest,
    transduceSwissFuge,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_WFST = api;
})(globalThis);
