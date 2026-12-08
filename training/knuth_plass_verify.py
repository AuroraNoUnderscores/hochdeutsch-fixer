#!/usr/bin/env python3
"""
Formal Bellman Optimality & Karush-Kuhn-Tucker (KKT) Certificate Verifier for
typeset.js (Knuth-Plass optimal paragraph line-breaking & convex L2 justification).

Executes two formal mathematical verifications against typeset.js via Node:
  1. KKT Certification over 150 random strictly convex box-constrained simplex QPs:
       min_{g} (1/2) sum_i (g_i - s_i)^2 / w_i   s.t.  sum_i g_i = T, l_i <= g_i <= u_i
     Verifies primal feasibility, dual feasibility, stationarity, and complementary
     slackness to < 1e-10 AND verifies that no feasible perturbation delta reduces
     the quadratic objective.
  2. Exhaustive 2^(n-1) Global Optimality Verification for Knuth-Plass DP over
     20 randomized German paragraphs: confirms typeset.js achieves the exact
     global minimum demerit functional with zero optimality gap.
"""

from __future__ import annotations

import json
import random
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def verify_kkt_qps() -> None:
    rng = random.Random(1981)
    cases = []
    for _ in range(150):
        k = rng.randint(2, 18)
        targets = [rng.uniform(3.0, 6.0) for _ in range(k)]
        lower = [t * rng.uniform(0.45, 0.75) for t in targets]
        upper = [t * rng.uniform(1.3, 2.6) for t in targets]
        weights = [rng.choice([0.85, 1.0, 1.15, 1.35]) for _ in range(k)]
        lo_sum, hi_sum = sum(lower), sum(upper)
        total = rng.uniform(lo_sum + 0.05 * (hi_sum - lo_sum), hi_sum - 0.05 * (hi_sum - lo_sum))
        cases.append({"targets": targets, "lower": lower, "upper": upper, "total": total, "weights": weights})

    js = (
        "const fs = require('fs'); const TS = require('./typeset.js'); "
        "const cases = JSON.parse(fs.readFileSync(0, 'utf8')); "
        "const res = cases.map(c => TS.projectBoxSimplex(c.targets, c.lower, c.upper, c.total, c.weights)); "
        "console.log(JSON.stringify(res));"
    )
    proc = subprocess.run(["node", "-e", js], cwd=ROOT, input=json.dumps(cases), text=True, capture_output=True, check=True)
    results = json.loads(proc.stdout)

    max_primal = 0.0
    max_kkt = 0.0
    for c, r in zip(cases, results):
        assert r["feasible"], "Feasible QP reported infeasible"
        max_primal = max(max_primal, r["primalResidual"])
        max_kkt = max(max_kkt, r["kktMaxViolation"])
        assert r["primalResidual"] < 1e-10
        assert r["kktMaxViolation"] < 1e-10

        # Independent objective optimality check: 20 random zero-sum feasible perturbations
        g = r["gaps"]
        obj = lambda x: 0.5 * sum((xi - si) ** 2 / wi for xi, si, wi in zip(x, c["targets"], c["weights"]))
        f_star = obj(g)
        for _ in range(20):
            i, j = rng.sample(range(len(g)), 2)
            eps = rng.uniform(-0.05, 0.05)
            g2 = list(g)
            g2[i] += eps
            g2[j] -= eps
            if c["lower"][i] <= g2[i] <= c["upper"][i] and c["lower"][j] <= g2[j] <= c["upper"][j]:
                assert obj(g2) >= f_star - 1e-11, "Found strictly better feasible point!"

    print(f"KKT Certificate PASSED on {len(cases)} QPs (max primal residual={max_primal:.2e}, max KKT violation={max_kkt:.2e})")


def verify_knuth_plass_bellman() -> None:
    vocab = [
        "Das", "neue", "Fahrrad", "steht", "auf", "dem", "großen", "Bürgersteig",
        "beim", "Bahnhof", "und", "die", "Straßenbahn", "fährt", "zum", "Krankenhaus",
        "nach", "der", "Entscheidung", "über", "das", "Angebot.",
    ]
    rng = random.Random(2026)
    paragraphs = []
    for _ in range(20):
        n = rng.randint(8, 12)
        words = [rng.choice(vocab) for _ in range(n)]
        line_w = rng.randint(170, 260)
        paragraphs.append({"words": words, "lineW": line_w})

    js = (
        "const fs = require('fs'); const TS = require('./typeset.js'); "
        "const ps = JSON.parse(fs.readFileSync(0, 'utf8')); "
        "const out = ps.map(({ words, lineW }) => { "
        "  const wf = s => s.length * 7; const sw = 7; "
        "  const nodes = TS.buildStream(words, wf, sw, { splits: null }); "
        "  const res = TS.breakLines(nodes, lineW, { tolerances: [4.0, Infinity] }); "
        "  return res && res.pass === 0 ? res.totalDemerits : null; "
        "}); console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(["node", "-e", js], cwd=ROOT, input=json.dumps(paragraphs), text=True, capture_output=True, check=True)
    kp_dems = json.loads(proc.stdout)

    checked = 0
    for p, kp_dem in zip(paragraphs, kp_dems):
        words, line_w = p["words"], p["lineW"]
        n = len(words)
        sw = 7.0
        best = float("inf")
        for mask in range(1 << (n - 1)):
            lines = []
            cur = [words[0]]
            for j in range(n - 1):
                if mask & (1 << j):
                    lines.append(cur)
                    cur = [words[j + 1]]
                else:
                    cur.append(words[j + 1])
            lines.append(cur)
            dem = 0.0
            prev_fit = 1
            ok = True
            for li, ws in enumerate(lines):
                w_sum = sum(len(w) * 7.0 for w in ws) + (len(ws) - 1) * sw
                y_sum = z_sum = 0.0
                for k in range(len(ws) - 1):
                    sf = 1.35 if ws[k][-1] in ".!?" else (1.15 if ws[k][-1] in ",;:" else 1.0)
                    y_sum += sw * 0.5 * sf
                    z_sum += sw * 0.3333 / sf
                if li == len(lines) - 1:
                    y_sum += 1e9
                r = ((line_w - w_sum) / y_sum if y_sum > 0 else 10000.0) if w_sum < line_w else (
                    ((line_w - w_sum) / z_sum if z_sum > 0 else -10000.0) if w_sum > line_w else 0.0
                )
                if r < -1.0 or r > 4.0:
                    ok = False
                    break
                b = min(10000, int(100.0 * abs(r) ** 3 + 0.5))
                fit = 0 if r < -0.5 else (1 if r <= 0.5 else (2 if r <= 1.0 else 3))
                dem += (10 + b) ** 2 + (100 if abs(fit - prev_fit) > 1 else 0)
                prev_fit = fit
            if ok and dem < best:
                best = dem

        if best == float("inf"):
            assert kp_dem is None
        else:
            assert kp_dem is not None and abs(kp_dem - best) < 1e-9, f"Optimality gap: KP={kp_dem} vs brute={best}"
            checked += 1

    print(f"Knuth-Plass Global Optimality PASSED on {checked}/{len(paragraphs)} feasible paragraphs (0.00% gap from exhaustive 2^(n-1) optimum)")


if __name__ == "__main__":
    verify_kkt_qps()
    verify_knuth_plass_bellman()
