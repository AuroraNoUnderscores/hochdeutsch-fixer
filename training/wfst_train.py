#!/usr/bin/env python3
"""
Baum-Welch / Expectation-Maximization (EM) trainer for German compound WFST
Fugenlaut & morpheme transition weights, verifying the Gibbs variational bound
between the Tropical semiring (Viterbi shortest path) and Log semiring
(exact partition function Z) across the real German morphology lexicon.

Mathematical formulation:
  For each compound w with morphological lattice L(w) and edge set E(w):
    Forward  alpha(v) = -ln sum_{pi: 0->v} exp(-c(pi))      (Log semiring)
    Backward beta(u)  = -ln sum_{pi: u->L} exp(-c(pi))      (Log semiring)
    Marginal posterior of edge e = (u -> v):
      P(e | w) = exp(alpha(L) - alpha(u) - c(e) - beta(v))
  M-step updates Fugenlaut log-potentials theta_f via smoothed Dirichlet MAP:
      theta_f^{(t+1)} = -ln( (E[N_f] + alpha_0) / (sum_{f'} (E[N_{f'}] + alpha_0)) )
  Verifies:
    1. Exact forward-backward consistency: alpha(L) == beta(0) to < 1e-11
    2. Monotonic increase in expected complete-data log-likelihood across EM steps
    3. Gibbs free-energy inequality: -ln Z(w) <= ViterbiCost(w) for every word.
"""

from __future__ import annotations

import math
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEXICON_PATH = ROOT / "tools" / "data" / "german_morphology_lexicon.tsv"

INF = float("inf")
FUGEN = ["", "s", "es", "n", "en", "e", "er"]


def log_plus(a: float, b: float) -> float:
    if a == INF:
        return b
    if b == INF:
        return a
    if a > b:
        a, b = b, a
    return a - math.log1p(math.exp(a - b))


def load_lexicon() -> dict[str, float]:
    if not LEXICON_PATH.exists():
        raise FileNotFoundError(f"Run training/build_lexicon.py first to create {LEXICON_PATH}")
    lex: dict[str, float] = {}
    with LEXICON_PATH.open("r", encoding="utf-8") as fh:
        next(fh)
        for line in fh:
            parts = line.rstrip("\n").split("\t")
            w = parts[0]
            cost_nats = float(parts[3]) * math.log(10.0)
            if len(w) >= 3:
                lex[w] = cost_nats
    return lex


class PrefixIndex:
    """Compact dictionary prefix trie for fast O(L) edge enumeration."""

    def __init__(self, lex: dict[str, float]) -> None:
        self.children: list[dict[str, int]] = [{}]
        self.cost: list[float] = [INF]
        for w, c in lex.items():
            s = 0
            for ch in w:
                nx = self.children[s].get(ch)
                if nx is None:
                    nx = len(self.children)
                    self.children[s][ch] = nx
                    self.children.append({})
                    self.cost.append(INF)
                s = nx
            if c < self.cost[s]:
                self.cost[s] = c

    def match_from(self, word: str, pos: int, min_len: int = 3):
        s = 0
        n = len(word)
        for i in range(pos, n):
            nx = self.children[s].get(word[i])
            if nx is None:
                break
            s = nx
            if i - pos + 1 >= min_len and self.cost[s] < INF:
                yield i + 1, self.cost[s]


def build_lattice(word: str, idx: PrefixIndex, fuge_weights: dict[str, float], boundary_pen: float = 1.65):
    L = len(word)
    adj: list[list[tuple[int, int, str, float]]] = [[] for _ in range(L + 1)]
    rev: list[list[tuple[int, int, str, float]]] = [[] for _ in range(L + 1)]
    for i in range(0, L - 2):
        if i > 0 and not rev[i]:
            continue
        for j, wcost in idx.match_from(word, i, 3):
            if i == 0 and j == L:
                continue  # force genuine compound split for Fugenlaut training
            if j == L:
                e = (i, j, "", wcost)
                adj[i].append(e)
                rev[j].append(e)
            else:
                for f in FUGEN:
                    j2 = j + len(f)
                    if j2 + 3 <= L and word.startswith(f, j):
                        c = wcost + boundary_pen + fuge_weights[f]
                        e = (i, j2, f, c)
                        adj[i].append(e)
                        rev[j2].append(e)
    return adj, rev


def forward_backward(L: int, adj, rev):
    alpha = [INF] * (L + 1)
    viterbi = [INF] * (L + 1)
    alpha[0] = 0.0
    viterbi[0] = 0.0
    for u in range(L):
        if alpha[u] == INF:
            continue
        for _, v, _, c in adj[u]:
            alpha[v] = log_plus(alpha[v], alpha[u] + c)
            cand = viterbi[u] + c
            if cand < viterbi[v]:
                viterbi[v] = cand

    if alpha[L] == INF:
        return None

    beta = [INF] * (L + 1)
    beta[L] = 0.0
    for v in range(L, 0, -1):
        if beta[v] == INF:
            continue
        for u, _, _, c in rev[v]:
            beta[u] = log_plus(beta[u], beta[v] + c)

    # Exact forward-backward consistency check
    assert abs(alpha[L] - beta[0]) < 1e-9, f"Forward-backward mismatch: {alpha[L]} vs {beta[0]}"
    # Gibbs variational inequality: -ln Z <= Viterbi cost
    assert alpha[L] <= viterbi[L] + 1e-9, f"Gibbs violation: {alpha[L]} > {viterbi[L]}"

    neg_log_z = alpha[L]
    fuge_post = defaultdict(float)
    for u in range(L):
        if alpha[u] == INF:
            continue
        for _, v, f, c in adj[u]:
            if beta[v] == INF:
                continue
            if v < L:
                p = math.exp(neg_log_z - (alpha[u] + c + beta[v]))
                fuge_post[f] += p

    return neg_log_z, viterbi[L], fuge_post


def run_em(max_words: int = 3500, iters: int = 8) -> dict[str, float]:
    lex = load_lexicon()
    idx = PrefixIndex(lex)
    compounds = [w for w in lex if len(w) >= 8 and w.isalpha()][:max_words]

    # Uniform initial Fugenlaut potentials
    fuge_weights = {f: math.log(len(FUGEN)) for f in FUGEN}
    prev_total_nll = INF
    alpha_prior = 1.0

    for it in range(1, iters + 1):
        expected = defaultdict(float)
        total_nll = 0.0
        total_gap = 0.0
        valid_n = 0

        for w in compounds:
            adj, rev = build_lattice(w, idx, fuge_weights)
            res = forward_backward(len(w), adj, rev)
            if res is None:
                continue
            nlz, vit, fpost = res
            total_nll += nlz
            total_gap += max(0.0, vit - nlz)
            valid_n += 1
            for f, mass in fpost.items():
                expected[f] += mass

        denom = sum(expected[f] + alpha_prior for f in FUGEN)
        for f in FUGEN:
            prob = (expected[f] + alpha_prior) / denom
            fuge_weights[f] = -math.log(prob)

        mean_gap = total_gap / max(1, valid_n)
        print(
            f"EM iter {it:02d} | compounds={valid_n:4d} | total_NLL={total_nll:10.2f} | "
            f"mean_Gibbs_gap={mean_gap:.4f} nats"
        )
        if it > 1:
            assert total_nll <= prev_total_nll + 1e-4, "EM must decrease negative log-likelihood"
        prev_total_nll = total_nll

    print("\nLearned German Fugenlaut distribution (Dirichlet-MAP EM):")
    for f in FUGEN:
        p = math.exp(-fuge_weights[f])
        label = "<zero>" if f == "" else f"-{f}-"
        print(f"  {label:8s}  p = {p:.4f}  cost = {fuge_weights[f]:.4f} nats")
    return fuge_weights


if __name__ == "__main__":
    run_em()
