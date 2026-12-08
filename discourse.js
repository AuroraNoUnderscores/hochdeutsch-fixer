// Bitwise HPSG/PATR-II feature-structure unification over German agreement
// lattices, possessive/demonstrative anaphora transfer after gender shifts,
// and exponential-kernel multi-cue discourse disambiguation.
//
// Agreement lattice encoding (16 bits):
//   cell index: m=0, f=1, n=2, p=3; case index: nom=0, acc=1, dat=2, gen=3.
//   bit(cell, c) = 1 << (cell * 4 + c).
// Unification is exact O(1) bitwise AND; subsumption is (a & b) === a.
(function (root) {
  'use strict';

  const CELL_ID = { m: 0, f: 1, n: 2, p: 3 };
  const CELLS = ['m', 'f', 'n', 'p'];
  const CASES = ['nom', 'acc', 'dat', 'gen'];

  const bit = (cell, c) => 1 << ((typeof cell === 'number' ? cell : CELL_ID[cell]) * 4 + c);

  const ALL_MASK = 0xFFFF;
  const CELL_MASK = {
    m: 0x000F,
    f: 0x00F0,
    n: 0x0F00,
    p: 0xF000,
  };
  const CASE_MASK = [
    0x1111, // nom
    0x2222, // acc
    0x4444, // dat
    0x8888, // gen
  ];

  // Unification (greatest lower bound in the agreement Boolean lattice)
  const unify = (a, b) => (a & b) >>> 0;
  const consistent = m => (m & ALL_MASK) !== 0;
  const subsumes = (general, specific) => (general & specific) === specific;

  // Decode a 16-bit feature mask into [{ cell, c }] pairs.
  function decodeMask(mask) {
    const out = [];
    for (let ci = 0; ci < 4; ci++) {
      for (let c = 0; c < 4; c++) {
        if (mask & (1 << (ci * 4 + c))) out.push({ cell: CELLS[ci], c, caseName: CASES[c] });
      }
    }
    return out;
  }

  // Determiner feature masks for O(1) unification against adjectives & prepositions.
  const DEF_MASKS = {
    der: bit('m', 0) | bit('f', 2) | bit('f', 3) | bit('p', 3),
    die: bit('f', 0) | bit('f', 1) | bit('p', 0) | bit('p', 1),
    das: bit('n', 0) | bit('n', 1),
    den: bit('m', 1) | bit('p', 2),
    dem: bit('m', 2) | bit('n', 2),
    des: bit('m', 3) | bit('n', 3),
  };

  const EIN_END_MASKS = {
    '': bit('m', 0) | bit('n', 0) | bit('n', 1),
    e: bit('f', 0) | bit('f', 1) | bit('p', 0) | bit('p', 1),
    en: bit('m', 1) | bit('p', 2),
    em: bit('m', 2) | bit('n', 2),
    er: bit('f', 2) | bit('f', 3) | bit('p', 3),
    es: bit('m', 3) | bit('n', 3),
  };

  const DER_END_MASKS = {
    er: bit('m', 0) | bit('f', 2) | bit('f', 3) | bit('p', 3),
    e: bit('f', 0) | bit('f', 1) | bit('p', 0) | bit('p', 1),
    es: bit('n', 0) | bit('n', 1) | bit('m', 3) | bit('n', 3),
    en: bit('m', 1) | bit('p', 2),
    em: bit('m', 2) | bit('n', 2),
  };

  const ADJ_WEAK_MASKS = {
    e: bit('m', 0) | bit('f', 0) | bit('f', 1) | bit('n', 0) | bit('n', 1),
    en: ALL_MASK ^ (bit('m', 0) | bit('f', 0) | bit('f', 1) | bit('n', 0) | bit('n', 1)),
  };

  const ADJ_MIXED_MASKS = {
    er: bit('m', 0),
    e: bit('f', 0) | bit('f', 1),
    es: bit('n', 0) | bit('n', 1),
    en: ALL_MASK ^ (bit('m', 0) | bit('f', 0) | bit('f', 1) | bit('n', 0) | bit('n', 1)),
  };

  const ADJ_STRONG_MASKS = {
    er: bit('m', 0) | bit('f', 2) | bit('f', 3) | bit('p', 3),
    e: bit('f', 0) | bit('f', 1) | bit('p', 0) | bit('p', 1),
    es: bit('n', 0) | bit('n', 1),
    em: bit('m', 2) | bit('n', 2),
    en: bit('m', 1) | bit('m', 3) | bit('n', 3) | bit('p', 2),
  };

  // Unify an entire German NP (preposition cases, determiner, adjectives, noun)
  // in O(1) bitwise operations.
  function unifyNP({ prepCases = null, detMask = ALL_MASK, detKind = null, adjEndings = [], nounMask = ALL_MASK }) {
    let m = unify(detMask, nounMask);
    if (prepCases) {
      let pm = 0;
      for (const c of prepCases) pm |= CASE_MASK[c];
      m = unify(m, pm);
    }
    const adjTable = !detKind ? ADJ_STRONG_MASKS : detKind === 'ein' ? ADJ_MIXED_MASKS : ADJ_WEAK_MASKS;
    for (const end of adjEndings) {
      m = unify(m, adjTable[end] || 0);
    }
    return m;
  }

  // ---------- Possessive Determiner Transfer (sein-* <-> ihr-*) ----------
  // In German, third-person singular possessive determiners agree with the
  // possessor's grammatical gender:
  //   m / n possessor -> sein, seine, seinen, seinem, seiner, seines
  //   f     possessor -> ihr,  ihre,  ihren,  ihrem,  ihrer,  ihres
  // Notice that the inflectional ending depends ONLY on the possessed noun, so
  // transferring a possessive after a possessor gender change swaps ONLY the stem!
  const POSS_RE = /^(sein|ihr)(e|en|em|er|es)?$/i;

  function possStemFor(cell) {
    if (cell === 'm' || cell === 'n') return 'sein';
    if (cell === 'f') return 'ihr';
    return null;
  }

  // Map a possessive determiner from oldCell to newCell, preserving ending.
  // Returns [] if the word is not a matching possessive or the stem is unchanged.
  function possessiveMap(word, oldCell, newCell) {
    const oldStem = possStemFor(oldCell);
    const newStem = possStemFor(newCell);
    if (!oldStem || !newStem || oldStem === newStem) return [];
    const m = POSS_RE.exec(word);
    if (!m) return [];
    if (m[1].toLowerCase() !== oldStem) return [];
    return [newStem + (m[2] ? m[2].toLowerCase() : '')];
  }

  // ---------- Demonstrative Pronoun Transfer (dieser/diese/dieses) ----------
  const DEMO = {
    m: ['dieser', 'diesen', 'diesem', 'dieses'],
    f: ['diese', 'diese', 'dieser', 'dieser'],
    n: ['dieses', 'dieses', 'diesem', 'dieses'],
  };

  function demonstrativeMap(word, oldCell, newCell) {
    if (!DEMO[oldCell] || !DEMO[newCell] || oldCell === newCell) return [];
    const w = word.toLowerCase();
    const out = new Set();
    DEMO[oldCell].forEach((f, c) => {
      if (f === w && DEMO[newCell][c] !== w) out.add(DEMO[newCell][c]);
    });
    return [...out];
  }

  // ---------- Exponential-Kernel Multi-Cue Discourse Disambiguator ----------
  // Scores competing semantic topic cues (pro vs contra) around a target word
  // offset using a Laplace / exponential proximity kernel K(d) = exp(-d / tau):
  //   score = sum_{x in pro} exp(-|x - at| / tau) - sum_{y in contra} exp(-|y - at| / tau)
  // This generalizes single-nearest-cue tie-breaking to multi-cue accumulation
  // while ensuring an immediately adjacent cue still dominates in short clauses
  // ("Im Keller wurde ein neuer Estrich gegossen").
  function kernelCueScore(haystack, proRe, contraRe, word, tau = 55) {
    const at = haystack.indexOf(word);
    const scan = re => {
      if (!re) return { count: 0, energy: 0, minDist: Infinity };
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      let count = 0, energy = 0, minDist = Infinity;
      for (const m of haystack.matchAll(g)) {
        const d = at < 0 ? m.index : Math.abs(m.index - at);
        count++;
        if (d < minDist) minDist = d;
        energy += Math.exp(-d / tau);
      }
      return { count, energy, minDist };
    };
    const pro = scan(proRe);
    const contra = scan(contraRe);
    if (!pro.count && !contra.count) return { verdict: null, score: 0, pro, contra };
    if (pro.count && !contra.count) return { verdict: 1, score: pro.energy, pro, contra };
    if (!pro.count && contra.count) return { verdict: 0, score: -contra.energy, pro, contra };
    const diff = pro.energy - contra.energy;
    const verdict = Math.abs(diff) > 1e-9 ? (diff > 0 ? 1 : 0) : (pro.minDist <= contra.minDist ? 1 : 0);
    return { verdict, score: diff, pro, contra };
  }

  const api = {
    CELL_ID,
    CELLS,
    CASES,
    ALL_MASK,
    CELL_MASK,
    CASE_MASK,
    DEF_MASKS,
    EIN_END_MASKS,
    DER_END_MASKS,
    ADJ_WEAK_MASKS,
    ADJ_MIXED_MASKS,
    ADJ_STRONG_MASKS,
    bit,
    unify,
    consistent,
    subsumes,
    decodeMask,
    unifyNP,
    possessiveMap,
    demonstrativeMap,
    kernelCueScore,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_DISCOURSE = api;
})(globalThis);
