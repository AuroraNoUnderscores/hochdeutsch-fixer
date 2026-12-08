// Exact KKT Convex Quadratic Micro-Typography Justification Solver for PDF reflow.
//
// Exact Convex L2 Inter-Word Space Redistribution (KKT Water-Filling):
//   min_{g in R^k}  (1/2) sum_i (g_i - s_i)^2 / w_i
//   subject to      sum_i g_i = T,   l_i <= g_i <= u_i.
// By Karush-Kuhn-Tucker conditions, the unique primal optimum is
//   g_i(lambda) = clip(s_i + w_i * lambda, l_i, u_i).
// Because Phi(lambda) = sum_i g_i(lambda) is continuous, piecewise-linear,
// and strictly increasing on the active set, sorting the 2k breakpoints
// {(l_i - s_i)/w_i, (u_i - s_i)/w_i} finds the exact Lagrange multiplier
// lambda* in O(k log k) time with machine-precision KKT certification.
(function (root) {
  'use strict';

  function projectBoxSimplex(targets, lower, upper, total, weights = null) {
    const k = targets.length;
    if (k === 0) {
      return { gaps: [], lambda: 0, feasible: Math.abs(total) < 1e-9, primalResidual: Math.abs(total), kktMaxViolation: 0 };
    }
    const w = weights || new Float64Array(k).fill(1.0);
    let sumLo = 0, sumHi = 0;
    for (let i = 0; i < k; i++) {
      sumLo += lower[i];
      sumHi += upper[i];
    }

    // Clamp infeasible totals cleanly to boundary while reporting feasibility flag
    if (total <= sumLo + 1e-12) {
      const gaps = Array.from(lower);
      return { gaps, lambda: -Infinity, feasible: total >= sumLo - 1e-9, primalResidual: Math.abs(sumLo - total), kktMaxViolation: 0 };
    }
    if (total >= sumHi - 1e-12) {
      const gaps = Array.from(upper);
      return { gaps, lambda: Infinity, feasible: total <= sumHi + 1e-9, primalResidual: Math.abs(sumHi - total), kktMaxViolation: 0 };
    }

    // Breakpoints where each coordinate transitions:
    //   at bpLo = (l_i - s_i)/w_i: slope increases by +w_i (leaves lower bound)
    //   at bpHi = (u_i - s_i)/w_i: slope decreases by -w_i (hits upper bound)
    const events = new Array(2 * k);
    for (let i = 0; i < k; i++) {
      const wi = Math.max(1e-12, w[i]);
      events[2 * i] = { lam: (lower[i] - targets[i]) / wi, dSlope: wi };
      events[2 * i + 1] = { lam: (upper[i] - targets[i]) / wi, dSlope: -wi };
    }
    events.sort((a, b) => a.lam - b.lam);

    let val = sumLo;
    let slope = 0;
    let prevLam = events[0].lam;
    let lamStar = prevLam;

    let idx = 0;
    while (idx < events.length) {
      const curLam = events[idx].lam;
      const nextVal = val + slope * (curLam - prevLam);
      if (nextVal >= total - 1e-13 && slope > 0) {
        lamStar = prevLam + (total - val) / slope;
        break;
      }
      val = nextVal;
      prevLam = curLam;
      while (idx < events.length && events[idx].lam === curLam) {
        slope += events[idx].dSlope;
        idx++;
      }
    }

    const gaps = new Array(k);
    let sumG = 0;
    let kktMax = 0;
    for (let i = 0; i < k; i++) {
      const wi = Math.max(1e-12, w[i]);
      const raw = targets[i] + wi * lamStar;
      let g = raw;
      if (g < lower[i]) g = lower[i];
      else if (g > upper[i]) g = upper[i];
      gaps[i] = g;
      sumG += g;

      // Verify KKT stationarity & complementary slackness:
      //   grad_i = (g_i - s_i)/w_i - lamStar
      //   interior: grad_i == 0; at lower: grad_i >= 0; at upper: grad_i <= 0.
      const grad = (g - targets[i]) / wi - lamStar;
      let viol = 0;
      if (g > lower[i] + 1e-10 && g < upper[i] - 1e-10) viol = Math.abs(grad);
      else if (g <= lower[i] + 1e-10 && grad < -1e-10) viol = -grad;
      else if (g >= upper[i] - 1e-10 && grad > 1e-10) viol = grad;
      if (viol > kktMax) kktMax = viol;
    }

    return {
      gaps,
      lambda: lamStar,
      feasible: true,
      primalResidual: Math.abs(sumG - total),
      kktMaxViolation: kktMax,
    };
  }

  // Optical glue elasticity weights for German micro-typography (TeX \sfcode):
  // When stretching, punctuation spaces absorb slightly more extra width (1.35 / 1.15);
  // when shrinking, punctuation spaces resist compression (1 / 1.35, 1 / 1.15).
  function opticalGapWeights(words, shrinking = false) {
    const k = Math.max(0, words.length - 1);
    const w = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      const prev = words[i];
      const sf = /[.!?»“”)]$/.test(prev) ? 1.35 : /[,;:–—]$/.test(prev) ? 1.15 : 1.0;
      w[i] = shrinking ? 1.0 / sf : sf;
    }
    return w;
  }

  const api = {
    projectBoxSimplex,
    opticalGapWeights,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_TYPESET = api;
})(globalThis);
