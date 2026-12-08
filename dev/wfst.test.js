// Unit & algebraic-law tests for Tropical/Log/Expectation Semiring WFST (wfst.js).
const assert = require('node:assert/strict');
require('../lang_data.js');
const W = require('../wfst.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('Tropical semiring axioms (associativity, commutativity, distributivity, identities)', () => {
  const S = W.TROPICAL;
  const approx = (x, y) => x === y || Math.abs(x - y) < 1e-12;
  const vals = [0, 0.5, 2.3, 10, Infinity];
  for (const a of vals) {
    assert.equal(S.plus(a, S.zero), a);
    assert.equal(S.times(a, S.one), a);
    assert.equal(S.times(a, S.zero), S.zero);
    for (const b of vals) {
      assert.equal(S.plus(a, b), S.plus(b, a));
      for (const c of vals) {
        assert.ok(approx(S.plus(S.plus(a, b), c), S.plus(a, S.plus(b, c))));
        assert.ok(approx(S.times(S.times(a, b), c), S.times(a, S.times(b, c))));
        assert.ok(approx(S.times(a, S.plus(b, c)), S.plus(S.times(a, b), S.times(a, c))));
      }
    }
  }
});

test('Log semiring axioms and exact Gibbs free-energy inequality (Viterbi >= -ln Z)', () => {
  const S = W.LOG;
  const approx = (x, y, eps = 1e-10) => Math.abs(x - y) < eps;
  const vals = [0.2, 1.5, 4.7, 12.1];
  for (const a of vals) for (const b of vals) for (const c of vals) {
    assert.ok(approx(S.plus(S.plus(a, b), c), S.plus(a, S.plus(b, c))));
    assert.ok(approx(S.times(a, S.plus(b, c)), S.plus(S.times(a, b), S.times(a, c))));
    assert.ok(S.plus(a, b) <= Math.min(a, b) + 1e-12);
  }
});

test('Expectation semiring matches exact brute-force Shannon entropy over all DAG paths', () => {
  // Construct a synthetic 4-node DAG with multiple overlapping paths
  const lattice = {
    word: 'abcd',
    length: 4,
    adj: [
      [{ from: 0, to: 1, part: 'a', fuge: '', cost: 1.0 }, { from: 0, to: 2, part: 'ab', fuge: '', cost: 2.2 }],
      [{ from: 1, to: 3, part: 'bc', fuge: '', cost: 1.5 }, { from: 1, to: 4, part: 'bcd', fuge: '', cost: 3.1 }],
      [{ from: 2, to: 4, part: 'cd', fuge: '', cost: 1.3 }],
      [{ from: 3, to: 4, part: 'd', fuge: '', cost: 0.9 }],
      [],
    ],
    rev: [[], [], [], [], []],
  };
  for (const list of lattice.adj) for (const e of list) lattice.rev[e.to].push(e);

  const res = W.solveLattice(lattice);
  // Brute force all 3 paths:
  // p1: 0->1->3->4 cost = 1.0 + 1.5 + 0.9 = 3.4
  // p2: 0->1->4    cost = 1.0 + 3.1 = 4.1
  // p3: 0->2->4    cost = 2.2 + 1.3 = 3.5
  const costs = [3.4, 4.1, 3.5];
  const Z = costs.reduce((s, c) => s + Math.exp(-c), 0);
  const probs = costs.map(c => Math.exp(-c) / Z);
  const exactH = -probs.reduce((s, p) => s + p * Math.log(p), 0);

  assert.ok(Math.abs(res.viterbiCost - 3.4) < 1e-12);
  assert.ok(Math.abs(res.negLogZ - (-Math.log(Z))) < 1e-12);
  assert.ok(Math.abs(res.entropyNats - exactH) < 1e-12, `got ${res.entropyNats}, want ${exactH}`);
  assert.ok(Math.abs(res.posteriorTop - probs[0]) < 1e-12);
});

test('German compound decomposition finds valid morphemes & rejects non-German words', () => {
  const r1 = W.decompose('wegnetz');
  assert.ok(r1.valid);
  assert.deepEqual(r1.parts, ['weg', 'netz']);

  const r2 = W.decompose('enanfrage', { allowLeadingFuge: true });
  assert.ok(r2.valid);
  assert.ok(r2.parts.includes('anfrage'));

  const r3 = W.decompose('verwaltungsrat', { forceSplit: true });
  assert.ok(r3.valid);
  assert.deepEqual(r3.parts, ['verwaltung', 'rat']);
  assert.equal(r3.fugen[0], 's');

  const bad = W.decompose('ory');
  assert.equal(bad.valid, false);
  const bad2 = W.decompose('orium');
  assert.equal(bad2.valid, false);
});

test('K-best shortest paths returns paths in exact non-decreasing cost order', () => {
  const paths = W.decomposeKBest('autobahnnetz', 4);
  assert.ok(paths.length >= 1);
  for (let i = 1; i < paths.length; i++) {
    assert.ok(paths[i].cost >= paths[i - 1].cost - 1e-12);
  }
});

test('Phonological Fugenlaut constraints forbid *s after sibilants and favour -ung+s', () => {
  assert.equal(W.fugeCost('haus', 's', 'tür'), Infinity);
  assert.ok(W.fugeCost('verwaltung', 's', 'rat') < W.fugeCost('verwaltung', '', 'rat'));
  assert.ok(W.fugeCost('straße', 'n', 'bahn') < 0.5);
});

test('Swiss Fugenlaut transducer converts Zugsverbindung and Rindsfilet cleanly', () => {
  const z = W.transduceSwissFuge('Zugsverbindung');
  assert.ok(z && z.word === 'Zugverbindung', JSON.stringify(z));
  const r = W.transduceSwissFuge('Rindsfilet');
  assert.ok(r && r.word === 'Rinderfilet', JSON.stringify(r));
  const b = W.transduceSwissFuge('Bestandesaufnahme');
  assert.ok(b && b.word === 'Bestandsaufnahme', JSON.stringify(b));
});

console.log(`\n${passed} WFST morphology tests passed`);
