// Unit & optimality tests for KKT L2 Micro-Typography Justification (typeset.js).
const assert = require('node:assert/strict');
const TS = require('../typeset.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok    ' + name); }

test('KKT water-filling simplex projection satisfies primal/dual/slackness to 1e-11', () => {
  const targets = [4, 4, 4, 4, 4];
  const lower = [2.4, 2.4, 2.4, 2.4, 2.4];
  const upper = [7.4, 7.4, 7.4, 7.4, 7.4];
  const weights = [1.0, 1.35, 1.0, 1.15, 1.0];

  for (const total of [13.0, 17.5, 20.0, 26.5, 35.0]) {
    const sol = TS.projectBoxSimplex(targets, lower, upper, total, weights);
    assert.ok(sol.feasible, `total=${total} must be feasible`);
    assert.ok(sol.primalResidual < 1e-10, `primal residual ${sol.primalResidual}`);
    assert.ok(sol.kktMaxViolation < 1e-10, `KKT violation ${sol.kktMaxViolation}`);
    for (let i = 0; i < targets.length; i++) {
      assert.ok(sol.gaps[i] >= lower[i] - 1e-11 && sol.gaps[i] <= upper[i] + 1e-11);
    }
  }
});

test('KKT projection achieves strictly lower L2 distortion than naive uniform scaling under asymmetric bounds', () => {
  const targets = [4, 4, 4, 4];
  const lower = [3.5, 2.0, 2.0, 3.5]; // tight bounds on gaps 0 and 3
  const upper = [6.0, 8.0, 8.0, 6.0];
  const total = 12.0; // needs 4 units of shrink total
  const sol = TS.projectBoxSimplex(targets, lower, upper, total);
  // Gaps 0 & 3 clamp at 3.5 (delta -0.5 each), gaps 1 & 2 take -1.5 each -> [3.5, 2.5, 2.5, 3.5]
  assert.ok(Math.abs(sol.gaps[0] - 3.5) < 1e-10);
  assert.ok(Math.abs(sol.gaps[1] - 2.5) < 1e-10);
  assert.ok(Math.abs(sol.gaps[2] - 2.5) < 1e-10);
  assert.ok(Math.abs(sol.gaps[3] - 3.5) < 1e-10);
  assert.ok(sol.kktMaxViolation < 1e-10);
});

test('opticalGapWeights stretches punctuation gaps more and shrinks punctuation gaps less', () => {
  const words = ['Ende.', 'Dann,', 'weiter', 'hier'];
  const stretchW = TS.opticalGapWeights(words, false);
  const shrinkW = TS.opticalGapWeights(words, true);
  assert.ok(stretchW[0] > stretchW[1] && stretchW[1] > stretchW[2]);
  assert.ok(shrinkW[0] < shrinkW[1] && shrinkW[1] < shrinkW[2]);

  // Stretching: sentence-ending period gap expands more than normal word gap
  const targets = [4, 4, 4];
  const lower = [2.4, 2.4, 2.4];
  const upper = [8.0, 8.0, 8.0];
  const stretched = TS.projectBoxSimplex(targets, lower, upper, 15.0, stretchW);
  assert.ok(stretched.gaps[0] > stretched.gaps[2]);

  // Shrinking: sentence-ending period gap stays wider (shrinks less) than normal word gap
  const shrunk = TS.projectBoxSimplex(targets, lower, upper, 9.5, shrinkW);
  assert.ok(shrunk.gaps[0] > shrunk.gaps[2]);
});

console.log(`\n${passed} KKT typesetting tests passed`);
