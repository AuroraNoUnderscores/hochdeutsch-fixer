// Discourse helpers used by engine.js:
//   - Possessive determiner transfer (sein-* <-> ihr-*) after gender shifts
//   - Exponential-kernel multi-cue discourse disambiguation
(function (root) {
  'use strict';

  // ---------- Possessive Determiner Transfer (sein-* <-> ihr-*) ----------
  // In German, third-person singular possessive determiners agree with the
  // possessor's grammatical gender:
  //   m / n possessor -> sein, seine, seinen, seinem, seiner, seines
  //   f     possessor -> ihr,  ihre,  ihren,  ihrem,  ihrer,  ihres
  // The inflectional ending depends only on the possessed noun, so transferring
  // a possessive after a possessor gender change swaps only the stem.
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

  // ---------- Exponential-Kernel Multi-Cue Discourse Disambiguator ----------
  // Scores competing semantic topic cues (pro vs contra) around a target word
  // offset using a Laplace / exponential proximity kernel K(d) = exp(-d / tau):
  //   score = sum_{x in pro} exp(-|x - at| / tau) - sum_{y in contra} exp(-|y - at| / tau)
  const globalReCache = new WeakMap();
  function toGlobalRe(re) {
    if (re.flags.includes('g')) return re;
    let g = globalReCache.get(re);
    if (!g) {
      g = new RegExp(re.source, re.flags + 'g');
      globalReCache.set(re, g);
    }
    return g;
  }

  function kernelCueScore(haystack, proRe, contraRe, word, tau = 55) {
    const at = haystack.indexOf(word);
    const scan = re => {
      if (!re) return { count: 0, energy: 0, minDist: Infinity };
      const g = toGlobalRe(re);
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
    possessiveMap,
    kernelCueScore,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_DISCOURSE = api;
})(globalThis);
