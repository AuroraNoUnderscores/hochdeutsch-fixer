// Knuth-Plass (1981) Optimal Paragraph Line-Breaking and Exact KKT Convex
// Quadratic Micro-Typography Justification Solver for PDF paragraph reflow.
//
// Mathematical formulations:
//   1. Knuth-Plass Dynamic Programming (Software: Practice and Experience, 1981):
//      Minimizes total paragraph demerits over a Box-Glue-Penalty stream:
//        r(i, j)  = (L_line - W_ij) / Y_ij   if W_ij <= L_line   (stretch ratio)
//                   (L_line - W_ij) / Z_ij   if W_ij >  L_line   (shrink ratio >= -1)
//        b(r)     = min(10000, floor(100 * |r|^3 + 0.5))         (cubic badness)
//        d(i, j)  = (l + b)^2 + p^2  (p >= 0), (l + b)^2 - p^2 (p < 0)
//                   + alpha_flagged (two consecutive hyphens)
//                   + gamma_fitness (|fitness(prev) - fitness(cur)| > 1)
//      Bellman optimality over active breakpoints yields the global minimum.
//
//   2. Exact Convex L2 Inter-Word Space Redistribution (KKT Water-Filling):
//        min_{g in R^k}  (1/2) sum_i (g_i - s_i)^2 / w_i
//        subject to      sum_i g_i = T,   l_i <= g_i <= u_i.
//      By Karush-Kuhn-Tucker conditions, the unique primal optimum is
//        g_i(lambda) = clip(s_i + w_i * lambda, l_i, u_i).
//      Because Phi(lambda) = sum_i g_i(lambda) is continuous, piecewise-linear,
//      and strictly increasing on the active set, sorting the 2k breakpoints
//      {(l_i - s_i)/w_i, (u_i - s_i)/w_i} finds the exact Lagrange multiplier
//      lambda* in O(k log k) time with machine-precision KKT certification.
(function (root) {
  'use strict';

  const INF_PENALTY = 10000;
  const FORCED_BREAK = -10000;

  // ---------- 1. Exact KKT Water-Filling Simplex Projection ----------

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
  // inter-sentence punctuation spaces absorb slightly more stretch cleanly than
  // tight intra-clause spaces.
  function opticalGapWeights(words) {
    const k = Math.max(0, words.length - 1);
    const w = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      const prev = words[i];
      if (/[.!?»“”)]$/.test(prev)) w[i] = 1.35;
      else if (/[,;:–—]$/.test(prev)) w[i] = 1.15;
      else w[i] = 1.0;
    }
    return w;
  }

  // ---------- 2. Knuth-Plass (1981) Box-Glue-Penalty Line Breaker ----------

  const box = (width, payload) => ({ kind: 'box', width, stretch: 0, shrink: 0, payload });
  const glue = (width, stretch, shrink) => ({ kind: 'glue', width, stretch, shrink });
  const penalty = (width, cost, flagged = false, payload = null) => ({
    kind: 'penalty', width, cost, flagged, payload,
  });

  function fitnessClass(r) {
    if (r < -0.5) return 0;      // tight
    if (r <= 0.5) return 1;      // normal
    if (r <= 1.0) return 2;      // loose
    return 3;                    // very loose
  }

  function badness(r) {
    if (r < -1) return INF_PENALTY;
    const b = Math.floor(100 * Math.abs(r) * Math.abs(r) * Math.abs(r) + 0.5);
    return b > INF_PENALTY ? INF_PENALTY : b;
  }

  // Build a GBP node stream from words, widthFn, spaceWidth, and optional
  // hyphenation break lists (per word: [{ at, penalty }]).
  function buildStream(words, widthFn, spaceWidth, options = {}) {
    const stretchFactor = options.stretchFactor ?? 0.5;
    const shrinkFactor = options.shrinkFactor ?? 0.3333;
    const ragged = !!options.ragged;
    const splits = options.splits || null; // per-word array of { at, penalty }
    const hyphenWidth = widthFn('-');
    const nodes = [];

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const wordSplits = splits && splits[i] && splits[i].length ? splits[i] : null;
      if (!wordSplits) {
        nodes.push(box(widthFn(w), { wordIdx: i, a: 0, b: w.length }));
      } else {
        let prev = 0;
        for (let s = 0; s < wordSplits.length; s++) {
          const sp = wordSplits[s];
          if (sp.at <= prev || sp.at >= w.length) continue;
          nodes.push(box(widthFn(w.slice(prev, sp.at)), { wordIdx: i, a: prev, b: sp.at }));
          nodes.push(penalty(hyphenWidth, sp.penalty ?? 50, true, { wordIdx: i, at: sp.at }));
          prev = sp.at;
        }
        nodes.push(box(widthFn(w.slice(prev)), { wordIdx: i, a: prev, b: w.length }));
      }
      if (i < words.length - 1) {
        if (ragged) {
          // Ragged-right TeX stream: flexible glue after penalty 0
          nodes.push(glue(0, spaceWidth * 6, 0));
          nodes.push(penalty(0, 0, false, { wordIdx: i, endWord: true }));
          nodes.push(glue(spaceWidth, -spaceWidth * 6, 0));
        } else {
          const prev = words[i];
          const sf = /[.!?]$/.test(prev) ? 1.35 : /[,;:]$/.test(prev) ? 1.15 : 1.0;
          nodes.push(glue(spaceWidth, spaceWidth * stretchFactor * sf, spaceWidth * shrinkFactor / sf));
        }
      }
    }
    // Paragraph finisher: infinite finishing glue + forced break penalty (-INF)
    nodes.push(glue(0, 1e9, 0));
    nodes.push(penalty(0, FORCED_BREAK, false, { endParagraph: true }));
    return nodes;
  }

  // Exact Knuth-Plass DP solver over GBP nodes with variable per-line widths.
  // Returns { breaks, lines, totalDemerits, pass } where breaks are node indices
  // and lines are structured { startNode, endNode, ratio, badness, fitness, hyphenated }.
  function breakLines(nodes, lineWidths, options = {}) {
    const linePenalty = options.linePenalty ?? 10;
    const flaggedDemerit = options.flaggedDemerit ?? 3000;
    const fitnessDemerit = options.fitnessDemerit ?? 100;
    const tolerances = options.tolerances || [1.5, 4.0, 10.0, Infinity];
    const lineWidthAt = n => (Array.isArray(lineWidths)
      ? lineWidths[Math.min(n, lineWidths.length - 1)]
      : lineWidths);

    // Precompute prefix sums of width (W), stretch (Y), shrink (Z) over nodes
    const N = nodes.length;
    const sumW = new Float64Array(N + 1);
    const sumY = new Float64Array(N + 1);
    const sumZ = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const nd = nodes[i];
      sumW[i + 1] = sumW[i] + (nd.kind === 'penalty' ? 0 : nd.width);
      sumY[i + 1] = sumY[i] + (nd.kind === 'glue' ? nd.stretch : 0);
      sumZ[i + 1] = sumZ[i] + (nd.kind === 'glue' ? nd.shrink : 0);
    }

    // Index after a break at node `b` skipping any immediately following glue
    // and non-forced penalties (standard TeX glue-discard at start of new line).
    const afterBreak = new Int32Array(N + 1);
    for (let b = 0; b < N; b++) {
      let k = b + 1;
      while (k < N && (nodes[k].kind === 'glue' || (nodes[k].kind === 'penalty' && nodes[k].cost > FORCED_BREAK))) {
        k++;
      }
      afterBreak[b] = k;
    }

    const isFeasibleBreak = i => {
      const nd = nodes[i];
      if (nd.kind === 'penalty') return nd.cost < INF_PENALTY;
      if (nd.kind === 'glue') return i > 0 && nodes[i - 1].kind === 'box';
      return false;
    };

    for (let pass = 0; pass < tolerances.length; pass++) {
      const tol = tolerances[pass];
      const emergency = pass === tolerances.length - 1;
      // Active nodes: { pos, line, fitness, demerits, prev, ratio, badness, flagged }
      const active = [{ pos: -1, line: 0, fitness: 1, demerits: 0, prev: null, ratio: 0, badness: 0, flagged: false }];

      for (let b = 0; b < N; b++) {
        if (!isFeasibleBreak(b)) continue;
        const nd = nodes[b];
        const addW = nd.kind === 'penalty' ? nd.width : 0;

        // Best candidate reaching break `b` for each of the 4 fitness classes
        const bestByFit = [null, null, null, null];
        const nextActive = [];

        for (let aIdx = 0; aIdx < active.length; aIdx++) {
          const a = active[aIdx];
          const start = a.pos < 0 ? 0 : afterBreak[a.pos];
          const lineW = sumW[b] - sumW[start] + addW;
          const lineY = sumY[b] - sumY[start];
          const lineZ = sumZ[b] - sumZ[start];
          const targetW = lineWidthAt(a.line);

          let r;
          if (lineW < targetW) {
            r = lineY > 0 ? (targetW - lineW) / lineY : INF_PENALTY;
          } else if (lineW > targetW) {
            r = lineZ > 0 ? (targetW - lineW) / lineZ : -INF_PENALTY;
          } else {
            r = 0;
          }

          // Prune active node once even maximum shrink can no longer fit on a line
          // (or when encountering a forced break).
          const tooLong = r < -1 || nd.cost === FORCED_BREAK;
          if (!tooLong) nextActive.push(a);

          // In emergency pass, allow overfull single-box or forced lines cleanly
          const ok = (r >= -1 && r <= tol) || (emergency && (r >= -1 || start === b || nd.cost === FORCED_BREAK));
          if (!ok) continue;

          const clampedR = Math.max(-1, Math.min(100, r));
          const bad = r < -1 ? INF_PENALTY : badness(clampedR);
          const p = nd.kind === 'penalty' ? nd.cost : 0;
          let d;
          if (p >= 0) d = (linePenalty + bad) * (linePenalty + bad) + p * p;
          else if (p > FORCED_BREAK) d = (linePenalty + bad) * (linePenalty + bad) - p * p;
          else d = (linePenalty + bad) * (linePenalty + bad);

          const isFlagged = nd.kind === 'penalty' && nd.flagged;
          if (isFlagged && a.flagged) d += flaggedDemerit;
          const fit = fitnessClass(clampedR);
          if (Math.abs(fit - a.fitness) > 1) d += fitnessDemerit;

          // Optional bonus for resyncing on a target original-PDF line-start word
          if (options.anchorBonus && nd.kind === 'glue') {
            const nextNode = nodes[afterBreak[b]];
            if (nextNode?.kind === 'box' && options.anchorWordSet?.has(nextNode.payload?.wordIdx)) {
              d = Math.max(0, d - options.anchorBonus);
            }
          }

          const totalD = a.demerits + d;
          if (!bestByFit[fit] || totalD < bestByFit[fit].demerits) {
            bestByFit[fit] = {
              pos: b,
              line: a.line + 1,
              fitness: fit,
              demerits: totalD,
              prev: a,
              ratio: r,
              badness: bad,
              flagged: isFlagged,
            };
          }
        }

        // Replace active list with surviving nodes + new optimal endpoints
        active.length = 0;
        for (let i = 0; i < nextActive.length; i++) active.push(nextActive[i]);
        for (let f = 0; f < 4; f++) if (bestByFit[f]) active.push(bestByFit[f]);
      }

      // Extract global optimal endpoint at the final forced break node (N - 1)
      let bestEnd = null;
      for (const a of active) {
        if (a.pos === N - 1 && (!bestEnd || a.demerits < bestEnd.demerits)) bestEnd = a;
      }
      if (bestEnd) {
        const chain = [];
        for (let cur = bestEnd; cur && cur.pos >= 0; cur = cur.prev) chain.push(cur);
        chain.reverse();
        const lines = chain.map((c, idx) => {
          const startNode = idx === 0 ? 0 : afterBreak[chain[idx - 1].pos];
          return {
            startNode,
            endNode: c.pos,
            ratio: c.ratio,
            badness: c.badness,
            fitness: c.fitness,
            hyphenated: c.flagged,
          };
        });
        return {
          breaks: chain.map(c => c.pos),
          lines,
          totalDemerits: bestEnd.demerits,
          pass,
        };
      }
    }
    return null;
  }

  // Convert Knuth-Plass line breaks back into pdftext.js piece arrays:
  //   each line -> [{ n: wordIdx, a: startChar, b: endChar, hy?: true }, ...]
  function extractPieces(nodes, kpResult, words) {
    if (!kpResult) return null;
    return kpResult.lines.map(line => {
      const pieces = [];
      for (let i = line.startNode; i < line.endNode; i++) {
        const nd = nodes[i];
        if (nd.kind !== 'box') continue;
        const p = nd.payload;
        const last = pieces[pieces.length - 1];
        if (last && last.n === p.wordIdx && last.b === p.a) {
          last.b = p.b; // merge contiguous syllable boxes of the same word on one line
        } else {
          pieces.push({ n: p.wordIdx, a: p.a, b: p.b });
        }
      }
      if (line.hyphenated && pieces.length) {
        pieces[pieces.length - 1].hy = true;
      }
      return { pieces, ratio: line.ratio, badness: line.badness, hyphenated: line.hyphenated };
    });
  }

  // High-level optimal paragraph typesetter combining Knuth-Plass DP + optional
  // German Liang/WFST hyphenator + KKT micro-typography justification.
  function typesetParagraph(words, widthFn, spaceWidth, lineWidths, options = {}) {
    const hyphenator = options.hyphenator ?? root.HD_HYPHEN;
    const origSplits = options.origSplits || null;
    const allowAutoHyphen = options.autoHyphen !== false && !!hyphenator;

    const splits = words.map((w, idx) => {
      const map = new Map();
      // Preserve original PDF hyphenation points with lowest penalty (20)
      if (origSplits && origSplits[idx]) {
        for (const at of origSplits[idx]) map.set(at, 20);
      }
      if (allowAutoHyphen && w.length >= 6) {
        for (const pt of hyphenator.hyphenateDetailed(w)) {
          const pen = pt.kind === 'morph' ? 45 : 65;
          if (!map.has(pt.at) || pen < map.get(pt.at)) map.set(pt.at, pen);
        }
      }
      return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([at, penalty]) => ({ at, penalty }));
    });

    const nodes = buildStream(words, widthFn, spaceWidth, { ...options, splits });
    const res = breakLines(nodes, lineWidths, options);
    if (!res) return null;
    return {
      ...res,
      lines: extractPieces(nodes, res, words),
    };
  }

  const api = {
    projectBoxSimplex,
    opticalGapWeights,
    box,
    glue,
    penalty,
    badness,
    fitnessClass,
    buildStream,
    breakLines,
    extractPieces,
    typesetParagraph,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HD_TYPESET = api;
})(globalThis);
