// Unit & mathematical-invariant tests for Hierarchical Bayes & SPRT (bayes.js).
const assert = require('node:assert/strict');
const B = require('../bayes.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('Lanczos logGamma matches exact factorials and Gamma(1/2) = sqrt(pi)', () => {
  assert.ok(Math.abs(Math.exp(B.logGamma(1)) - 1) < 1e-12);
  assert.ok(Math.abs(Math.exp(B.logGamma(6)) - 120) < 1e-10);
  assert.ok(Math.abs(Math.exp(B.logGamma(0.5)) - Math.sqrt(Math.PI)) < 1e-12);
});

test('KL, Jeffreys, and Jensen-Shannon satisfy Gibbs inequality and symmetry', () => {
  const p = [0.7, 0.2, 0.05, 0.05];
  const q = [0.25, 0.25, 0.25, 0.25];
  assert.ok(B.klDivergence(p, p) < 1e-12);
  assert.ok(B.klDivergence(p, q) > 0);
  assert.ok(Math.abs(B.jeffreysDivergence(p, q) - B.jeffreysDivergence(q, p)) < 1e-12);
  const jsd = B.jensenShannon(p, q);
  assert.ok(jsd > 0 && jsd <= Math.LN2 + 1e-12);
  assert.ok(Math.abs(jsd - B.jensenShannon(q, p)) < 1e-12);
});

test('Pitman-Yor probability distribution sums to 1 over observed + unseen mass', () => {
  // Context with total count 10, 3 distinct types (counts 5, 3, 2) over alphabet of 5
  const counts = [5, 3, 2, 0, 0];
  const base = [0.2, 0.2, 0.2, 0.2, 0.2];
  let sum = 0;
  for (let i = 0; i < 5; i++) sum += B.pypProb(counts[i], 10, 3, base[i], 0.72, 1.5);
  assert.ok(Math.abs(sum - 1) < 1e-12, `PYP probabilities must sum to 1, got ${sum}`);
});

test('hierarchicalPrior shrinks short blocks and saturates smoothly at cap', () => {
  const shortP = B.hierarchicalPrior({ de: 0, en: 20 }, 3);
  const longP = B.hierarchicalPrior({ de: 0, en: 20 }, 200);
  assert.ok(Math.abs(shortP.en) < Math.abs(longP.en));
  assert.ok(longP.en <= 3.0 && longP.en > 2.95);
  assert.equal(B.hierarchicalPrior({ de: 0, en: 5 }, 1), null);
});

test('Wald SPRT + Beta-Binomial cleanly separates Swiss, German, and Austrian texts', () => {
  const ch = B.dialectPosterior({ swissLexemes: 2, swissSS: 3, germanEszett: 0, chfSignals: 1, words: 45 });
  assert.equal(ch.decision, 'ch');
  assert.ok(ch.pSwiss > 0.99);

  const de = B.dialectPosterior({ swissLexemes: 0, swissSS: 0, germanEszett: 4, chfSignals: 0, words: 80 });
  assert.equal(de.decision, 'de_at');
  assert.ok(de.pSwiss < 0.01);

  const atText = 'Im Jänner gibt es Erdäpfel, Marillen, Paradeiser und Schlagobers im Beisl.';
  const atMarkers = B.countAustrianMarkers(atText);
  assert.ok(atMarkers >= 4);
  const at = B.dialectPosterior({ swissLexemes: 0, swissSS: 0, germanEszett: 0, austrianLex: atMarkers, words: 12 });
  assert.equal(at.austrian, true);
  assert.equal(at.decision, 'de_at');
});

test('posteriorFromOdds produces normalized simplex and bounded confidence', () => {
  const r = B.posteriorFromOdds({ de: 0, en: -2, fr: -4, it: -5 });
  const sum = Object.values(r.probs).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
  assert.ok(r.probs.de > 0.98);
  assert.ok(r.confidence > 0.85);
});

console.log(`\n${passed} Bayesian inference & SPRT tests passed`);
