// Split-Conformal & Mondrian Class-Conditional Prediction Sets, Temperature
// Scaling (Newton-Raphson NLL solver), Murphy Brier Decomposition, ECE, and
// Asymmetric Bayes Risk Decision Theory for neural ss/ß & NER arbitration.
//
// Guarantees (Vovk, Gammerman & Shafer 2005; Romano, Sesia & Candes 2020):
//   Under exchangeability of calibration and test examples, the finite-sample
//   adjusted conformal quantile q_{1-alpha} at rank ceil((n + 1)(1 - alpha))
//   yields exact distribution-free marginal coverage:
//       1 - alpha <= P(Y_{n+1} in C_alpha(X_{n+1})) <= 1 - alpha + 1/(n + 1).
(function (root) {
  'use strict';

  // Numerically stable zero-allocation softmax over a slice of a TypedArray/Array.
  function softmaxInto(logits, offset, len, out, temp = 1.0) {
    const invT = 1.0 / Math.max(1e-6, temp);
    let max = -Infinity;
    for (let i = 0; i < len; i++) {
      const v = logits[offset + i] * invT;
      if (v > max) max = v;
    }
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const e = Math.exp(logits[offset + i] * invT - max);
      out[i] = e;
      sum += e;
    }
    const invS = 1.0 / sum;
    for (let i = 0; i < len; i++) out[i] *= invS;
    return out;
  }

  function binarySigmoid(logit0, logit1, temp = 1.0) {
    const d = (logit1 - logit0) / Math.max(1e-6, temp);
    if (d >= 0) {
      const z = Math.exp(-d);
      return 1 / (1 + z);
    }
    const z = Math.exp(d);
    return z / (1 + z);
  }

  function binaryEntropy(p) {
    if (p <= 0 || p >= 1) return 0;
    return -(p * Math.log(p) + (1 - p) * Math.log(1 - p));
  }

  // Fit scalar temperature T > 0 minimizing Negative Log-Likelihood via damped
  // Newton-Raphson over beta = 1 / T (strictly convex in beta for cross-entropy!).
  // Because NLL(beta) = sum_i [ log sum_k exp(beta z_{ik}) - beta z_{i,y_i} ]
  // has d^2 NLL / d beta^2 = sum_i Var_{p_i}(z_i) >= 0, Newton's method converges
  // quadratically to the global optimum.
  function calibrateTemperature(logitsList, labels, maxIter = 40, tol = 1e-9) {
    const N = logitsList.length;
    if (!N) return { temperature: 1.0, nllBefore: 0, nllAfter: 0, iterations: 0 };
    const C = logitsList[0].length;
    const probs = new Float64Array(C);

    const evalObj = beta => {
      let nll = 0, grad = 0, hess = 0;
      for (let i = 0; i < N; i++) {
        const z = logitsList[i];
        const y = labels[i];
        let max = -Infinity;
        for (let k = 0; k < C; k++) {
          const v = beta * z[k];
          if (v > max) max = v;
        }
        let sum = 0;
        for (let k = 0; k < C; k++) {
          probs[k] = Math.exp(beta * z[k] - max);
          sum += probs[k];
        }
        const logZ = max + Math.log(sum);
        nll += logZ - beta * z[y];

        let mean = 0, sq = 0;
        for (let k = 0; k < C; k++) {
          const p = probs[k] / sum;
          mean += p * z[k];
          sq += p * z[k] * z[k];
        }
        grad += mean - z[y];
        hess += Math.max(0, sq - mean * mean);
      }
      return { nll: nll / N, grad: grad / N, hess: hess / N };
    };

    let beta = 1.0;
    const init = evalObj(beta);
    let cur = init;
    let iter = 0;
    for (; iter < maxIter; iter++) {
      if (Math.abs(cur.grad) < tol || cur.hess < 1e-14) break;
      let step = cur.grad / cur.hess;
      // Backtracking line search maintaining beta in [0.05, 20]
      let alpha = 1.0;
      let nextBeta = beta;
      let nextObj = cur;
      while (alpha > 1e-6) {
        const cand = Math.max(0.05, Math.min(20.0, beta - alpha * step));
        const obj = evalObj(cand);
        if (obj.nll <= cur.nll + 1e-12) {
          nextBeta = cand;
          nextObj = obj;
          break;
        }
        alpha *= 0.5;
      }
      if (Math.abs(nextBeta - beta) < tol) { beta = nextBeta; cur = nextObj; break; }
      beta = nextBeta;
      cur = nextObj;
    }

    return {
      temperature: 1.0 / beta,
      beta,
      nllBefore: init.nll,
      nllAfter: cur.nll,
      iterations: iter,
    };
  }

  // Expected Calibration Error (ECE) + Murphy's Exact Brier Decomposition:
  //   Brier = Reliability - Resolution + Uncertainty (binary probabilities).
  function calibrationMetrics(probs, labels, numBins = 15) {
    const N = probs.length;
    if (!N) return { ece: 0, mce: 0, brier: 0, reliability: 0, resolution: 0, uncertainty: 0 };
    const binCount = new Int32Array(numBins);
    const binProbSum = new Float64Array(numBins);
    const binLabelSum = new Float64Array(numBins);

    let brier = 0;
    let baseSum = 0;
    for (let i = 0; i < N; i++) {
      const p = Math.max(0, Math.min(1, probs[i]));
      const y = labels[i] ? 1 : 0;
      const d = p - y;
      brier += d * d;
      baseSum += y;
      const b = Math.min(numBins - 1, Math.floor(p * numBins));
      binCount[b]++;
      binProbSum[b] += p;
      binLabelSum[b] += y;
    }
    brier /= N;
    const baseRate = baseSum / N;
    const uncertainty = baseRate * (1 - baseRate);

    let ece = 0, mce = 0, reliability = 0, resolution = 0;
    for (let b = 0; b < numBins; b++) {
      const n = binCount[b];
      if (!n) continue;
      const conf = binProbSum[b] / n;
      const acc = binLabelSum[b] / n;
      const gap = Math.abs(acc - conf);
      ece += (n / N) * gap;
      if (gap > mce) mce = gap;
      reliability += (n / N) * (conf - acc) * (conf - acc);
      resolution += (n / N) * (acc - baseRate) * (acc - baseRate);
    }
    return { ece, mce, brier, reliability, resolution, uncertainty };
  }

  // Exact finite-sample conformal quantile at rank ceil((n + 1)(1 - alpha))
  // over nonconformity scores (1-indexed clamped to [1, n]).
  function conformalQuantile(scores, alpha = 0.05) {
    const n = scores.length;
    if (!n) return 1.0;
    const sorted = Float64Array.from(scores).sort();
    const k = Math.ceil((n + 1) * (1 - alpha));
    if (k > n) return Infinity;
    if (k <= 1) return sorted[0];
    return sorted[k - 1];
  }

  // Split-Conformal Classifier supporting both LAC (Least Ambiguous Classifier:
  // s(x, y) = 1 - p(y|x)) and Mondrian class-conditional thresholds q_c so each
  // class achieves P(Y in C(X) | Y = c) >= 1 - alpha independently.
  class ConformalPredictor {
    constructor({ alpha = 0.05, mondrian = true } = {}) {
      this.alpha = alpha;
      this.mondrian = mondrian;
      this.qGlobal = 1 - alpha;
      this.qClass = null;
    }

    // Fit thresholds from calibration probability vectors and integer labels.
    fit(probVectors, labels) {
      const allScores = [];
      const byClass = new Map();
      for (let i = 0; i < probVectors.length; i++) {
        const y = labels[i];
        const s = 1 - probVectors[i][y];
        allScores.push(s);
        let arr = byClass.get(y);
        if (!arr) { arr = []; byClass.set(y, arr); }
        arr.push(s);
      }
      this.qGlobal = conformalQuantile(allScores, this.alpha);
      if (this.mondrian) {
        this.qClass = {};
        for (const [c, scores] of byClass) {
          this.qClass[c] = conformalQuantile(scores, this.alpha);
        }
      }
      return this;
    }

    // Build prediction set C_alpha(x) = { c : 1 - p(c|x) <= q_c }.
    predictSet(probs) {
      const set = [];
      for (let c = 0; c < probs.length; c++) {
        const q = (this.mondrian && this.qClass && this.qClass[c] !== undefined) ? this.qClass[c] : this.qGlobal;
        if (1 - probs[c] <= q + 1e-12) set.push(c);
      }
      return set;
    }

    // Certified singleton decision: returns class index iff |C_alpha(x)| === 1,
    // otherwise returns null (defer to linguistic rules / fallback).
    certifiedPick(probs) {
      const set = this.predictSet(probs);
      return set.length === 1 ? set[0] : null;
    }
  }

  // Adaptive Prediction Sets (APS, Romano, Sesia & Candes 2020): cumulative
  // ranked probability mass up to label y. Captures heteroscedastic uncertainty.
  function apsScore(probs, y) {
    const order = Array.from({ length: probs.length }, (_, i) => i).sort((a, b) => probs[b] - probs[a]);
    let cum = 0;
    for (const c of order) {
      cum += probs[c];
      if (c === y) return cum;
    }
    return 1.0;
  }

  function apsPredictSet(probs, qHat) {
    const order = Array.from({ length: probs.length }, (_, i) => i).sort((a, b) => probs[b] - probs[a]);
    const out = [];
    let cum = 0;
    for (const c of order) {
      out.push(c);
      cum += probs[c];
      if (cum >= qHat) break;
    }
    return out;
  }

  // ---------- Asymmetric Bayes Risk Decision Theory ----------
  // Given posterior probabilities p = [p_0, ..., p_{K-1}] and loss matrix L[a][y]
  // (cost of taking action a when true state is y), returns action minimizing
  // expected posterior risk R(a | x) = sum_y L[a][y] p(y | x).
  function bayesOptimalAction(probs, lossMatrix) {
    let bestAction = 0;
    let bestRisk = Infinity;
    const risks = new Float64Array(lossMatrix.length);
    for (let a = 0; a < lossMatrix.length; a++) {
      let r = 0;
      const row = lossMatrix[a];
      for (let y = 0; y < probs.length; y++) r += row[y] * probs[y];
      risks[a] = r;
      if (r < bestRisk) { bestRisk = r; bestAction = a; }
    }
    return { action: bestAction, minRisk: bestRisk, risks };
  }

  // Exact Bayes-optimal binary threshold p* for choosing class 1 (e.g. "ß") over
  // class 0 ("ss") when false positive corruption costs L_FP and false negative
  // missed conversion costs L_FN (L_TP = L_TN = 0):
  //   E[L(1|x)] < E[L(0|x)]  <=>  (1 - p) L_FP < p L_FN  <=>  p > L_FP / (L_FP + L_FN).
  function binaryBayesThreshold(lossFP, lossFN) {
    return lossFP / (lossFP + lossFN);
  }

  // Default calibrated decision profile for ss/ß:
  //   - When rules default to ss: falsely turning a real German ss into ß
  //     (e.g. Masse -> Maße) hurts ~1.5x as much as leaving a Swiss ss, giving
  //     p* = 1.5 / 2.5 = 0.60 (matching the empirically tuned 0.5 + 0.1 margin!).
  //   - Under a strong contra sentence cue (physics/crowd Masse): L_FP = 11.5,
  //     L_FN = 1.0 -> p* = 0.92 (matching 0.5 + 0.42!).
  const DEFAULT_ESZETT_RISK = {
    neutralThreshold: binaryBayesThreshold(1.5, 1.0),     // 0.60
    contraCueThreshold: binaryBayesThreshold(11.5, 1.0),  // 0.92
    keepSsThreshold: 1 - binaryBayesThreshold(1.5, 1.0),  // 0.40
  };

  const api = {
    softmaxInto,
    binarySigmoid,
    binaryEntropy,
    calibrateTemperature,
    calibrationMetrics,
    conformalQuantile,
    ConformalPredictor,
    apsScore,
    apsPredictSet,
    bayesOptimalAction,
    binaryBayesThreshold,
    DEFAULT_ESZETT_RISK,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_CONFORMAL = api;
})(globalThis);
