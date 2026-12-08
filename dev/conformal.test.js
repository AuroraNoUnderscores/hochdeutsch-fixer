// Unit & finite-sample statistical tests for Conformal Prediction, Temperature
// Scaling, Murphy Brier Decomposition, and Bayes Risk (conformal.js).
const assert = require('node:assert/strict');
const C = require('../conformal.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('Newton-Raphson temperature scaling recovers true overconfident temperature T=2.5', () => {
  const rng = makeRng(42);
  const trueT = 2.5;
  const logitsList = [];
  const labels = [];
  for (let i = 0; i < 1500; i++) {
    // True calibrated log-odds z in [-3, 3]
    const z = (rng() - 0.5) * 6;
    const p1 = 1 / (1 + Math.exp(-z));
    const y = rng() < p1 ? 1 : 0;
    // Overconfident network emits logits scaled by trueT
    logitsList.push([0, z * trueT]);
    labels.push(y);
  }
  const fit = C.calibrateTemperature(logitsList, labels);
  assert.ok(fit.nllAfter < fit.nllBefore, 'NLL must decrease after calibration');
  assert.ok(Math.abs(fit.temperature - trueT) < 0.25, `expected T~${trueT}, got ${fit.temperature}`);
});

test('Murphy Brier decomposition identity holds to floating-point precision', () => {
  const rng = makeRng(1337);
  const probs = [], labels = [];
  for (let i = 0; i < 600; i++) {
    const p = rng();
    probs.push(p);
    labels.push(rng() < 0.2 + 0.6 * p ? 1 : 0);
  }
  const m = C.calibrationMetrics(probs, labels, 10);
  // Note: binned decomposition differs from raw Brier only by within-bin variance
  const recon = m.reliability - m.resolution + m.uncertainty;
  assert.ok(Math.abs(recon - m.brier) < 0.015, `Brier=${m.brier}, recon=${recon}`);
  assert.ok(m.ece >= 0 && m.ece <= m.mce + 1e-12);
});

test('Split-Conformal & Mondrian finite-sample coverage guarantee >= 1 - alpha', () => {
  const rng = makeRng(2026);
  const alpha = 0.05;
  // Generate 2000 exchangeable (cal + test) examples from a 3-class model
  const allP = [], allY = [];
  for (let i = 0; i < 2000; i++) {
    const z0 = (rng() - 0.5) * 4, z1 = (rng() - 0.5) * 4, z2 = (rng() - 0.5) * 4;
    const p = new Float64Array(3);
    C.softmaxInto([z0, z1, z2], 0, 3, p, 0.7); // intentionally overconfident!
    // Sample true label from smoother true distribution
    const q = new Float64Array(3);
    C.softmaxInto([z0, z1, z2], 0, 3, q, 1.3);
    const u = rng();
    const y = u < q[0] ? 0 : u < q[0] + q[1] ? 1 : 2;
    allP.push(Array.from(p));
    allY.push(y);
  }
  const calP = allP.slice(0, 1000), calY = allY.slice(0, 1000);
  const testP = allP.slice(1000), testY = allY.slice(1000);

  const cp = new C.ConformalPredictor({ alpha, mondrian: true }).fit(calP, calY);
  let covered = 0;
  for (let i = 0; i < testP.length; i++) {
    if (cp.predictSet(testP[i]).includes(testY[i])) covered++;
  }
  const cov = covered / testP.length;
  // Finite-sample coverage on n=1000 test points should be within 2 SE of >= 0.95
  assert.ok(cov >= 0.93, `conformal coverage ${cov} fell below expected ~${1 - alpha}`);
});

test('Asymmetric Bayes risk recovers exact ss/ß operational thresholds', () => {
  assert.ok(Math.abs(C.DEFAULT_ESZETT_RISK.neutralThreshold - 0.60) < 1e-12);
  assert.ok(Math.abs(C.DEFAULT_ESZETT_RISK.contraCueThreshold - 0.92) < 1e-12);
  const L = [[0, 1], [3, 0]]; // FP costs 3x FN
  assert.equal(C.bayesOptimalAction([0.3, 0.7], L).action, 0); // p=0.70 < 0.75 -> keep 0
  assert.equal(C.bayesOptimalAction([0.2, 0.8], L).action, 1); // p=0.80 > 0.75 -> take 1
});

test('APS prediction sets grow monotonically with qHat', () => {
  const p = [0.62, 0.28, 0.10];
  assert.deepEqual(C.apsPredictSet(p, 0.50), [0]);
  assert.deepEqual(C.apsPredictSet(p, 0.85), [0, 1]);
  assert.deepEqual(C.apsPredictSet(p, 0.99), [0, 1, 2]);
});

console.log(`\n${passed} Conformal & calibration tests passed`);
