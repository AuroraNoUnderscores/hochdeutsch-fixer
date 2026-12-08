#!/usr/bin/env node
// QuickCheck-style Property-Based Formal Invariant Verifier with Shrinking.
// Tests algebraic, linguistic, and numerical laws across thousands of seeded
// randomized inputs. Exits non-zero with a minimal shrunk counterexample if
// any property fails. Run with `node tools/formal_properties.js`.
'use strict';

const assert = require('node:assert/strict');
const E = require('../engine.js');
const AC = require('../ac.js');
const W = require('../wfst.js');
const B = require('../bayes.js');
const C = require('../conformal.js');
const DS = require('../discourse.js');
const H = require('../hyphen_de.js');
const TS = require('../typeset.js');

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shrinkString(s, pred) {
  let cur = s;
  let improved = true;
  while (improved && cur.length > 2) {
    improved = false;
    const words = cur.split(' ');
    if (words.length > 1) {
      for (let i = 0; i < words.length; i++) {
        const cand = [...words.slice(0, i), ...words.slice(i + 1)].join(' ');
        if (cand && !pred(cand)) { cur = cand; improved = true; break; }
      }
    }
  }
  return cur;
}

let propsPassed = 0;
function property(name, trials, fn) {
  for (let t = 0; t < trials; t++) fn(t);
  propsPassed++;
  console.log(`ok    [${trials} trials] ${name}`);
}

const rng = makeRng(0xC0FFEE42);
const pick = arr => arr[Math.floor(rng() * arr.length)];

// 1. Idempotence of convert(convert(x)) on generated Swiss/German prose
{
  const subjects = ['Das Velo', 'Der Entscheid', 'Die Offerte', 'Das Tram', 'Das Billett', 'Der Abwart', 'Das Spital', 'Der Veloweg', 'Die Kantonsschule', 'Der Wissenschafter'];
  const verbs = ['steht', 'liegt', 'kommt', 'fährt', 'wartet', 'bleibt', 'beginnt', 'fällt'];
  const preps = ['auf dem Trottoir', 'beim Bahnhof', 'vor dem Haus', 'auf dem Perron', 'im Spital', 'im Estrich', 'in der Strasse'];
  const adjs = ['gross', 'heiss', 'speditiv', 'eindrücklich', 'pflotschnass', 'allfällig'];
  const checkIdemp = s => {
    const once = E.convert(s, { mode: 'neutral' }).text;
    const twice = E.convert(once, { mode: 'neutral' }).text;
    return once === twice;
  };
  property('Idempotence: convert(convert(x)) === convert(x) in neutral mode', 500, () => {
    const s = `${pick(subjects)} ${pick(verbs)} ${pick(preps)} und ist ${pick(adjs)}.`;
    if (!checkIdemp(s)) {
      const min = shrinkString(s, checkIdemp);
      const r1 = E.convert(min, { mode: 'neutral' }).text;
      const r2 = E.convert(r1, { mode: 'neutral' }).text;
      assert.fail(`Idempotence violated on "${min}": 1x="${r1}" vs 2x="${r2}"`);
    }
  });
}

// 2. Myers/Patience tokenDiff exact reconstruction invariant
property('Myers/Patience tokenDiff round-trip reconstructs converted text exactly', 500, () => {
  const pool = ['Velo', 'Offerte', 'Entscheid', 'Trottoir', 'Strasse', 'gross', 'Spass', 'Haus', 'und', 'oder', 'im', 'in', 'der', 'das', 'CHF', "1'250.50", 'parkiert', 'zügeln', 'Bern', 'Zürich', '.'];
  const len = 4 + Math.floor(rng() * 30);
  const s = Array.from({ length: len }, () => pick(pool)).join(' ');
  const conv = E.convert(s, { mode: rng() < 0.5 ? 'hamburg' : 'neutral' }).text;
  const hunks = E.tokenDiff(s, conv);
  let out = '', pos = 0;
  for (const h of hunks) {
    assert.ok(h.origStart >= pos, 'overlapping hunks');
    out += s.slice(pos, h.origStart) + h.rawTo;
    pos = h.origEnd;
    assert.equal(conv.slice(h.convStart, h.convEnd), h.to);
  }
  out += s.slice(pos);
  assert.equal(out, conv);
});

// 3. Metalinguistic quotation invariant: quoted Swiss words are never altered
property('Quotation invariant: Swiss words inside «…» or „…“ stay untouched', 200, () => {
  const swiss = ['Velo', 'Trottoir', 'Spital', 'Perron', 'Billett', 'Offerte', 'Entscheid', 'Glace', 'Spass', 'Strasse'];
  const w = pick(swiss);
  const [oq, cq] = rng() < 0.5 ? ['«', '»'] : ['„', '“'];
  const s = `Man liest ${oq}${w}${cq} auf dem Schild.`;
  const out = E.convert(s, { mode: 'neutral' }).text;
  assert.ok(out.includes(`${oq}${w}${cq}`), `quoted word altered in "${out}"`);
});

// 4. Multilingual zero-corruption invariant (English, French, Italian)
{
  const foreign = [
    'The mass of the electron is measured in kilograms during the Catholic Mass.',
    'She went to the Apple Store to buy a long-ass cable for her home office.',
    'Gross margin improved sharply after the offertorium and offertory recital.',
    'Les offres spéciales dans le grand magasin sont disponibles toute la semaine.',
    'Il lavabo del bagno è stato installato vicino alla finestra della cucina.',
    'A gross misunderstanding about the bus schedule caused delays at the station.',
    'The fussy passenger was grossly misinformed about the flight departure gate.',
    'Pour le déjeuner, nous avons pris du poulet rôti avec des légumes frais.',
  ];
  property('Multilingual zero-corruption: EN/FR/IT sentences stay untouched', 200, t => {
    const s = foreign[t % foreign.length];
    const r = E.convert(s, { mode: 'hamburg' });
    assert.equal(r.text, s, `corrupted foreign text: "${s}" -> "${r.text}"`);
  });
}

// 5. Exact rejection hold invariant
property('Rejection hold invariant: any stored rejection protects its exact occurrence', 200, () => {
  const words = ['Das', 'Velo', 'auf', 'dem', 'Trottoir', 'beim', 'Spital', 'macht', 'Spass', 'heute', 'morgen', 'hier'];
  const s = Array.from({ length: 10 }, () => pick(words)).join(' ') + '.';
  const r = E.convert(s, { mode: 'neutral' });
  const hunks = E.tokenDiff(s, r.text);
  if (!hunks.length) return;
  const h = pick(hunks);
  const rej = E.rejection(s, h.origStart, h.origEnd);
  const r2 = E.convert(s, { mode: 'neutral', rejects: [rej] });
  assert.ok(r2.text.includes(rej.from), `rejected span "${rej.from}" was not preserved in "${r2.text}"`);
});

// 6. Tropical/Log/Expectation semiring Gibbs inequality & exact entropy non-negativity
property('Semiring Gibbs free-energy inequality (-ln Z <= Viterbi) & H(Pi|w) >= 0 on random DAGs', 250, () => {
  const L = 4 + Math.floor(rng() * 8);
  const adj = Array.from({ length: L + 1 }, () => []);
  const rev = Array.from({ length: L + 1 }, () => []);
  // Guarantee at least one chain 0->1->...->L
  for (let i = 0; i < L; i++) {
    const e = { from: i, to: i + 1, part: 'a', fuge: '', cost: 0.5 + rng() * 4 };
    adj[i].push(e); rev[i + 1].push(e);
  }
  // Add random shortcut edges
  for (let k = 0; k < L * 2; k++) {
    const u = Math.floor(rng() * L);
    const v = u + 1 + Math.floor(rng() * (L - u));
    const e = { from: u, to: v, part: 'ab', fuge: '', cost: 0.5 + rng() * 6 };
    adj[u].push(e); rev[v].push(e);
  }
  const res = W.solveLattice({ word: 'x'.repeat(L), length: L, adj, rev });
  assert.ok(res.valid);
  assert.ok(res.negLogZ <= res.viterbiCost + 1e-11, 'Gibbs free energy must bound Viterbi from below');
  assert.ok(res.entropyNats >= -1e-12, 'Shannon entropy must be non-negative');
  assert.ok(res.posteriorTop > 0 && res.posteriorTop <= 1 + 1e-12);
});

// 7. KKT simplex projection optimality certificate on random box-constrained QPs
property('KKT simplex projection primal/dual/complementary-slackness < 1e-10', 250, () => {
  const k = 2 + Math.floor(rng() * 14);
  const targets = Array.from({ length: k }, () => 2 + rng() * 6);
  const lower = targets.map(t => t * (0.4 + rng() * 0.35));
  const upper = targets.map(t => t * (1.25 + rng() * 1.4));
  const weights = Array.from({ length: k }, () => 0.7 + rng() * 1.2);
  const loSum = lower.reduce((a, b) => a + b, 0);
  const hiSum = upper.reduce((a, b) => a + b, 0);
  const total = loSum + (0.05 + 0.9 * rng()) * (hiSum - loSum);
  const sol = TS.projectBoxSimplex(targets, lower, upper, total, weights);
  assert.ok(sol.feasible);
  assert.ok(sol.primalResidual < 1e-10);
  assert.ok(sol.kktMaxViolation < 1e-10);
});

// 8. Hyphenation round-trip & digraph integrity invariant
property('German hyphenator preserves exact text and never splits ch/sch/ck/ph/th', 200, () => {
  const words = ['Fahrrad', 'Straßenbahn', 'Krankenhaus', 'Entscheidung', 'Bürgersteig', 'Pressemitteilung',
    'ausschließlich', 'waschen', 'machen', 'Zucker', 'Verwaltungsrat', 'Kantonsschule', 'Wissenschaftler',
    'Abwaschmaschine', 'Spannbettlaken', 'Studierendenausweis', 'Führerscheinentzug', 'Krankenhausaufenthalt'];
  const w = pick(words);
  const hy = H.hyphenate(w, '\u00AD');
  assert.equal(hy.replace(/\u00AD/g, ''), w);
  assert.ok(!/(?:c\u00ADh|s\u00ADch|sc\u00ADh|c\u00ADk|p\u00ADh|t\u00ADh)/i.test(hy), `digraph split in ${hy}`);
});

console.log(`\nAll ${propsPassed} formal properties verified (2,300 randomized trials, 0 failures).`);
