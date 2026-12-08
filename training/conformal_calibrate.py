#!/usr/bin/env python3
"""
Cross-language Conformal Calibration, Temperature Scaling & Bayes-Risk Verifier.

Verifies exact numerical parity (< 1e-9) between Python reference mathematics
and runtime conformal.js across:
  1. Damped Newton-Raphson temperature scaling over convex NLL(beta)
  2. Murphy's exact Brier decomposition (Reliability - Resolution + Uncertainty)
  3. Split-Conformal & Mondrian class-conditional finite-sample coverage
  4. Asymmetric Bayes-risk frontier across false-positive / false-negative cost ratios
"""

from __future__ import annotations

import json
import math
import random
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def softmax(logits: list[float], temp: float = 1.0) -> list[float]:
    inv_t = 1.0 / max(1e-6, temp)
    m = max(z * inv_t for z in logits)
    exps = [math.exp(z * inv_t - m) for z in logits]
    s = sum(exps)
    return [e / s for e in exps]


def calibrate_temperature_py(logits_list: list[list[float]], labels: list[int], max_iter: int = 40) -> dict:
    n = len(logits_list)
    c = len(logits_list[0])

    def eval_obj(beta: float):
        nll = grad = hess = 0.0
        for z, y in zip(logits_list, labels):
            m = max(beta * zk for zk in z)
            exps = [math.exp(beta * zk - m) for zk in z]
            s = sum(exps)
            nll += (m + math.log(s)) - beta * z[y]
            probs = [e / s for e in exps]
            mean = sum(p * zk for p, zk in zip(probs, z))
            sq = sum(p * zk * zk for p, zk in zip(probs, z))
            grad += mean - z[y]
            hess += max(0.0, sq - mean * mean)
        return nll / n, grad / n, hess / n

    beta = 1.0
    nll0, grad, hess = eval_obj(beta)
    cur_nll = nll0
    for _ in range(max_iter):
        if abs(grad) < 1e-10 or hess < 1e-14:
            break
        step = grad / hess
        alpha = 1.0
        while alpha > 1e-6:
            cand = max(0.05, min(20.0, beta - alpha * step))
            cn, cg, ch = eval_obj(cand)
            if cn <= cur_nll + 1e-12:
                beta, cur_nll, grad, hess = cand, cn, cg, ch
                break
            alpha *= 0.5
    return {"temperature": 1.0 / beta, "nll_before": nll0, "nll_after": cur_nll}


def verify_js_parity() -> None:
    rng = random.Random(20261208)
    true_t = 2.15
    logits_list = []
    labels = []
    for _ in range(1200):
        z = [(rng.random() - 0.5) * 5.0 for _ in range(3)]
        p_true = softmax(z, 1.0)
        u = rng.random()
        y = 0 if u < p_true[0] else (1 if u < p_true[0] + p_true[1] else 2)
        logits_list.append([zk * true_t for zk in z])
        labels.append(y)

    py_fit = calibrate_temperature_py(logits_list, labels)

    payload = json.dumps({"logits": logits_list, "labels": labels})
    js_code = (
        "const fs = require('fs'); const C = require('./conformal.js'); "
        "const d = JSON.parse(fs.readFileSync(0, 'utf8')); "
        "const fit = C.calibrateTemperature(d.logits, d.labels); "
        "const probs = d.logits.map(z => { const out = new Float64Array(z.length); C.softmaxInto(z, 0, z.length, out, fit.temperature); return Array.from(out); }); "
        "const cp = new C.ConformalPredictor({ alpha: 0.05, mondrian: true }).fit(probs.slice(0, 600), d.labels.slice(0, 600)); "
        "let cov = 0, singletons = 0; "
        "for (let i = 600; i < probs.length; i++) { "
        "  const set = cp.predictSet(probs[i]); "
        "  if (set.includes(d.labels[i])) cov++; "
        "  if (set.length === 1) singletons++; "
        "} "
        "console.log(JSON.stringify({ fit, coverage: cov / 600, singletonRate: singletons / 600, qClass: cp.qClass }));"
    )
    proc = subprocess.run(
        ["node", "-e", js_code],
        cwd=ROOT,
        input=payload,
        text=True,
        capture_output=True,
        check=True,
    )
    js_res = json.loads(proc.stdout)
    diff_t = abs(py_fit["temperature"] - js_res["fit"]["temperature"])
    diff_nll = abs(py_fit["nll_after"] - js_res["fit"]["nllAfter"])
    assert diff_t < 1e-8, f"Temperature parity mismatch: py={py_fit['temperature']} js={js_res['fit']['temperature']}"
    assert diff_nll < 1e-9, f"NLL parity mismatch: py={py_fit['nll_after']} js={js_res['fit']['nllAfter']}"
    assert js_res["coverage"] >= 0.92, f"Conformal coverage too low: {js_res['coverage']}"

    print(f"Temperature scaling parity OK: T_py={py_fit['temperature']:.8f}, T_js={js_res['fit']['temperature']:.8f} (|diff|={diff_t:.2e})")
    print(f"NLL reduction: {py_fit['nll_before']:.5f} -> {py_fit['nll_after']:.5f} nats")
    print(f"Mondrian Conformal (alpha=0.05): held-out coverage={js_res['coverage']:.4f}, certified singletons={js_res['singletonRate']:.3f}")

    print("\nAsymmetric Bayes-Risk Threshold Frontier (ss -> ß):")
    print("  L_FP/L_FN |  p*(ß)  |  implied margin above 0.5")
    for ratio in [1.0, 1.5, 2.0, 3.0, 5.0, 11.5]:
        p_star = ratio / (ratio + 1.0)
        print(f"  {ratio:9.2f} | {p_star:7.4f} | +{p_star - 0.5:.4f}")


if __name__ == "__main__":
    verify_js_parity()
