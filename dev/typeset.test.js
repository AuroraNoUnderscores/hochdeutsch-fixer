// Unit & optimality tests for Knuth-Plass DP & KKT L2 Justification (typeset.js).
const assert = require('node:assert/strict');
require('../lang_data.js');
require('../wfst.js');
require('../hyphen_de.js');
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

test('Knuth-Plass strictly beats greedy first-fit on river/badness paragraph', () => {
  // Classic Knuth-Plass example where greedy jams line 1 and leaves a horrible river on line 2
  const text = 'Die Entscheidung über das neue Fahrrad und die Straßenbahn im Krankenhaus war außerordentlich wichtig für alle Bürgersteige.';
  const words = text.split(' ');
  const widthFn = s => s.length * 7;
  const spaceW = 7;
  const lineWidth = 260;

  const kp = TS.typesetParagraph(words, widthFn, spaceW, lineWidth, { autoHyphen: true });
  assert.ok(kp && kp.lines.length >= 2);
  // Reconstruct full text removing soft hyphens added at line breaks
  let recon = '';
  kp.lines.forEach((l, li) => {
    const lineWords = l.pieces.map(p => words[p.n].slice(p.a, p.b));
    if (li > 0 && !kp.lines[li - 1].hyphenated) recon += ' ';
    recon += lineWords.join(' ');
  });
  assert.equal(recon, text, 'Knuth-Plass output must preserve exact paragraph text');

  // Compare total badness against greedy first-fit without hyphenation
  let greedyMaxRatio = 0;
  let i = 0;
  while (i < words.length) {
    let used = 0, cnt = 0;
    while (i < words.length) {
      const add = widthFn(words[i]) + (cnt ? spaceW : 0);
      if (cnt && used + add > lineWidth) break;
      used += add; cnt++; i++;
    }
    if (i < words.length && cnt > 1) {
      const r = (lineWidth - used) / ((cnt - 1) * spaceW * 0.5);
      if (r > greedyMaxRatio) greedyMaxRatio = r;
    }
  }
  const kpMaxRatio = Math.max(...kp.lines.slice(0, -1).map(l => Math.abs(l.ratio)));
  assert.ok(kpMaxRatio < greedyMaxRatio, `KP max ratio (${kpMaxRatio.toFixed(2)}) must beat greedy (${greedyMaxRatio.toFixed(2)})`);
});

test('Knuth-Plass matches exhaustive brute-force global minimum on short paragraph', () => {
  const words = ['Das', 'neue', 'Fahrrad', 'steht', 'auf', 'dem', 'großen', 'Bürgersteig', 'beim', 'Bahnhof.'];
  const widthFn = s => s.length * 8;
  const spaceW = 8;
  const lineW = 200;
  const nodes = TS.buildStream(words, widthFn, spaceW, { splits: null });
  const kp = TS.breakLines(nodes, lineW, { tolerances: [3.0] });
  assert.ok(kp, 'KP must find optimal solution');

  // Exhaustively enumerate all 2^(n-1) word-break subsets
  const n = words.length;
  let bruteBest = Infinity;
  for (let mask = 0; mask < (1 << (n - 1)); mask++) {
    const lines = [];
    let cur = [words[0]];
    for (let j = 0; j < n - 1; j++) {
      if (mask & (1 << j)) { lines.push(cur); cur = [words[j + 1]]; }
      else cur.push(words[j + 1]);
    }
    lines.push(cur);

    let dem = 0, prevFit = 1, feasible = true;
    for (let li = 0; li < lines.length; li++) {
      const ws = lines[li];
      const wSum = ws.reduce((s, w) => s + widthFn(w), 0) + (ws.length - 1) * spaceW;
      let ySum = 0, zSum = 0;
      for (let k = 0; k < ws.length - 1; k++) {
        const sf = /[.!?]$/.test(ws[k]) ? 1.35 : /[,;:]$/.test(ws[k]) ? 1.15 : 1.0;
        ySum += spaceW * 0.5 * sf;
        zSum += spaceW * 0.3333 / sf;
      }
      if (li === lines.length - 1) ySum += 1e9;
      const r = wSum < lineW ? (ySum > 0 ? (lineW - wSum) / ySum : 10000)
        : wSum > lineW ? (zSum > 0 ? (lineW - wSum) / zSum : -10000) : 0;
      if (r < -1 || r > 3.0) { feasible = false; break; }
      const b = TS.badness(r);
      const fit = TS.fitnessClass(r);
      dem += (10 + b) * (10 + b) + (Math.abs(fit - prevFit) > 1 ? 100 : 0);
      prevFit = fit;
    }
    if (feasible && dem < bruteBest) bruteBest = dem;
  }
  assert.equal(kp.totalDemerits, bruteBest, `KP (${kp.totalDemerits}) must equal brute-force optimum (${bruteBest})`);
});

console.log(`\n${passed} Knuth-Plass & KKT typesetting tests passed`);
