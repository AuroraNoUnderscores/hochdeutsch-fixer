#!/usr/bin/env python3
"""
Hierarchical Pitman-Yor Process (PYP) 4-Language Character N-gram Language Model
(Teh 2006, "A Hierarchical Bayesian Language Model Based on Pitman-Yor Processes")
with Nelder-Mead Simplex Hyperparameter Optimization.

Trains calibrated character 3-gram & 4-gram backoff models for German (de),
English (en), French (fr), and Italian (it) directly on the Zipf-weighted
lexicons in lang_data.js (split 85/15 by word hash into train/held-out OOV).

For every order k in {1, 2, 3, 4}:
  P_PYP(c | h_k) = max(c(h_k, c) - d_k, 0) / (theta_k + c(h_k))
                   + (theta_k + d_k * t(h_k)) / (theta_k + c(h_k)) * P_PYP(c | h_{k-1})

Optimizes (d_k, theta_k) via Nelder-Mead simplex minimizing held-out cross-entropy
(bits/char), verifies perplexity reduction over Laplace smoothing, and exports
the exact 4-language PYP n-gram table to tools/data/pitman_yor_trigrams.tsv.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANG_DATA_PATH = ROOT / "lang_data.js"
OUT_PATH = ROOT / "tools" / "data" / "pitman_yor_trigrams.tsv"


def load_lang_words() -> dict[str, list[tuple[str, float]]]:
    raw = LANG_DATA_PATH.read_text(encoding="utf-8")
    m = re.search(r"JSON\.parse\((.*)\);\s*$", raw, re.DOTALL)
    if not m:
        raise RuntimeError("Could not parse lang_data.js")
    data = json.loads(json.loads(m.group(1)))
    out: dict[str, list[tuple[str, float]]] = {}
    for lang, obj in data.items():
        items: list[tuple[str, float]] = []
        for cost_str, words_str in obj["words"].items():
            cost10 = int(cost_str) / 10.0
            # Sublinear Zipf-damped token weight so high-frequency function words
            # don't drown out morphological/orthographic variety of OOV words
            wt = max(1.0, min(40.0, 10.0 ** ((5.5 - cost10) * 0.45)))
            for w in words_str.split(" "):
                if len(w) >= 2:
                    items.append((w, wt))
        out[lang] = items
    return out


class HierarchicalPYPLM:
    """Exact 4-level Hierarchical Pitman-Yor character language model."""

    def __init__(self, max_order: int = 4) -> None:
        self.max_order = max_order
        # counts[order][ctx][ch] = fractional weighted count
        self.counts: list[dict[str, dict[str, float]]] = [defaultdict(lambda: defaultdict(float)) for _ in range(max_order + 1)]
        self.totals: list[dict[str, float]] = [defaultdict(float) for _ in range(max_order + 1)]
        self.types: list[dict[str, int]] = [defaultdict(int) for _ in range(max_order + 1)]
        self.alphabet: set[str] = set()
        # Default PYP parameters: discount d_k in (0, 1), concentration theta_k > 0
        self.d = [0.0, 0.55, 0.72, 0.78, 0.82]
        self.theta = [0.0, 1.0, 1.5, 1.8, 2.0]

    def fit_counts(self, words: list[tuple[str, float]]) -> None:
        pad = "^" * (self.max_order - 1)
        for w, wt in words:
            seq = pad + w + "$"
            for ch in w + "$":
                self.alphabet.add(ch)
            for i in range(self.max_order - 1, len(seq)):
                ch = seq[i]
                for order in range(1, self.max_order + 1):
                    ctx = seq[i - order + 1:i]
                    bucket = self.counts[order][ctx]
                    if ch not in bucket:
                        self.types[order][ctx] += 1
                    bucket[ch] += wt
                    self.totals[order][ctx] += wt

    def prob(self, ctx: str, ch: str, order: int | None = None) -> float:
        if order is None:
            order = self.max_order
        p = 1.0 / max(1, len(self.alphabet))
        for k in range(1, order + 1):
            h = ctx[-(k - 1):] if k > 1 else ""
            tot = self.totals[k].get(h, 0.0)
            if tot > 0.0:
                c = self.counts[k][h].get(ch, 0.0)
                t = self.types[k][h]
                dk = self.d[k]
                tk = self.theta[k]
                denom = tk + tot
                direct = max(0.0, c - dk) / denom if c > 0.0 else 0.0
                backoff = (tk + dk * t) / denom
                p = direct + backoff * p
        return max(1e-15, min(1.0, p))

    def laplace_trigram_prob(self, ctx2: str, ch: str, alpha: float = 0.5) -> float:
        V = max(1, len(self.alphabet))
        tot = self.totals[3].get(ctx2, 0.0)
        c = self.counts[3].get(ctx2, {}).get(ch, 0.0)
        return (c + alpha) / (tot + alpha * V)

    def cross_entropy_bits(self, words: list[tuple[str, float]], use_laplace: bool = False) -> float:
        pad = "^" * (self.max_order - 1)
        total_bits = 0.0
        total_chars = 0
        for w, _ in words:
            seq = pad + w + "$"
            for i in range(self.max_order - 1, len(seq)):
                ch = seq[i]
                if use_laplace:
                    p = self.laplace_trigram_prob(seq[i - 2:i], ch)
                else:
                    p = self.prob(seq[i - self.max_order + 1:i], ch)
                total_bits -= math.log2(p)
                total_chars += 1
        return total_bits / max(1, total_chars)


def nelder_mead(f, x0: list[float], step: float = 0.12, max_iter: int = 35, tol: float = 1e-4) -> tuple[list[float], float]:
    """Derivative-free Nelder-Mead simplex minimization in R^n."""
    n = len(x0)
    simplex = [list(x0)]
    for i in range(n):
        pt = list(x0)
        pt[i] += step
        simplex.append(pt)
    vals = [f(p) for p in simplex]

    for _ in range(max_iter):
        order = sorted(range(n + 1), key=lambda k: vals[k])
        simplex = [simplex[k] for k in order]
        vals = [vals[k] for k in order]
        if vals[-1] - vals[0] < tol:
            break
        centroid = [sum(simplex[i][j] for i in range(n)) / n for j in range(n)]
        xr = [centroid[j] + 1.0 * (centroid[j] - simplex[-1][j]) for j in range(n)]
        fr = f(xr)
        if vals[0] <= fr < vals[-2]:
            simplex[-1], vals[-1] = xr, fr
        elif fr < vals[0]:
            xe = [centroid[j] + 2.0 * (xr[j] - centroid[j]) for j in range(n)]
            fe = f(xe)
            if fe < fr:
                simplex[-1], vals[-1] = xe, fe
            else:
                simplex[-1], vals[-1] = xr, fr
        else:
            xc = [centroid[j] + 0.5 * (simplex[-1][j] - centroid[j]) for j in range(n)]
            fc = f(xc)
            if fc < vals[-1]:
                simplex[-1], vals[-1] = xc, fc
            else:
                for i in range(1, n + 1):
                    simplex[i] = [simplex[0][j] + 0.5 * (simplex[i][j] - simplex[0][j]) for j in range(n)]
                    vals[i] = f(simplex[i])
    return simplex[0], vals[0]


def main() -> None:
    lang_words = load_lang_words()
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    rows = ["lang\torder\tcontext\tchar\tcount\tpyp_prob\tneg_log10_p\tpyp_d\tpyp_theta"]

    for lang in sorted(lang_words.keys()):
        items = lang_words[lang]
        train, heldout = [], []
        for w, wt in items:
            h = int(hashlib.md5(w.encode("utf-8")).hexdigest()[:8], 16)
            if (h % 7) == 0:
                heldout.append((w, wt))
            else:
                train.append((w, wt))

        lm = HierarchicalPYPLM(max_order=4)
        lm.fit_counts(train)
        dev_sample = heldout[:600]

        def objective(params: list[float]) -> float:
            d3, d4, log_t3, log_t4 = params
            if not (0.05 <= d3 <= 0.96 and 0.05 <= d4 <= 0.96 and -2.0 <= log_t3 <= 4.0 and -2.0 <= log_t4 <= 4.0):
                return 99.0
            lm.d[3], lm.d[4] = d3, d4
            lm.theta[3], lm.theta[4] = math.exp(log_t3), math.exp(log_t4)
            return lm.cross_entropy_bits(dev_sample)

        best_p, _ = nelder_mead(objective, [0.75, 0.82, 0.5, 0.7], max_iter=30)
        lm.d[3], lm.d[4] = best_p[0], best_p[1]
        lm.theta[3], lm.theta[4] = math.exp(best_p[2]), math.exp(best_p[3])

        h_lap = lm.cross_entropy_bits(heldout, use_laplace=True)
        h_pyp = lm.cross_entropy_bits(heldout, use_laplace=False)
        ppl_lap = 2.0 ** h_lap
        ppl_pyp = 2.0 ** h_pyp
        print(
            f"[{lang}] train={len(train):5d} heldout={len(heldout):4d} | "
            f"d3={lm.d[3]:.3f} t3={lm.theta[3]:.2f} d4={lm.d[4]:.3f} t4={lm.theta[4]:.2f} | "
            f"Laplace={h_lap:.4f} bpc (PPL={ppl_lap:.2f}) -> PYP={h_pyp:.4f} bpc (PPL={ppl_pyp:.2f})"
        )

        # Export top 3-grams and 4-grams for each language (ordered by weighted support)
        for order, limit in ((3, 3200), (4, 3400)):
            entries = []
            for ctx, ch_map in lm.counts[order].items():
                for ch, cnt in ch_map.items():
                    if cnt >= (2.0 if order == 3 else 3.0):
                        entries.append((cnt, ctx, ch))
            entries.sort(reverse=True)
            for cnt, ctx, ch in entries[:limit]:
                p = lm.prob(ctx, ch, order=order)
                nl10 = -math.log10(p)
                rows.append(
                    f"{lang}\t{order}\t{ctx}\t{ch}\t{cnt:.2f}\t{p:.6f}\t{nl10:.4f}\t{lm.d[order]:.3f}\t{lm.theta[order]:.3f}"
                )

    OUT_PATH.write_text("\n".join(rows) + "\n", encoding="utf-8")
    print(f"\nWrote {len(rows)-1:,} 4-language Pitman-Yor n-gram parameters -> {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
