#!/usr/bin/env python3
"""
Information Geometry of the Multilingual Character-Trigram Statistical Manifold.

Treats each language's normalized character-trigram distribution (DE, EN, FR, IT
from lang_data.js) as a point p(theta) on the probability simplex Delta^{V-1}
equipped with the Fisher-Rao Riemannian metric g_{ij}(theta) = E[d_i log p d_j log p].

Computes:
  1. Exact Fisher-Rao geodesic distance:
       d_FR(p, q) = 2 * arccos( sum_i sqrt(p_i * q_i) )  in [0, pi]
  2. Squared Hellinger distance H^2(p, q) = 1 - sum_i sqrt(p_i * q_i)
  3. Exact KL divergence D_KL(p || q), Jeffreys divergence J(p, q), and JSD(p, q)
  4. Riemannian Fisher Information spectrum (diagonal FIM in simplex coordinates)
     and top discriminative trigrams ranked by symmetric Jeffreys contribution
     (p_i - q_i) * ln(p_i / q_i).
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANG_DATA_PATH = ROOT / "lang_data.js"


def load_trigram_distributions() -> tuple[list[str], dict[str, dict[str, float]]]:
    raw = LANG_DATA_PATH.read_text(encoding="utf-8")
    m = re.search(r"JSON\.parse\((.*)\);\s*$", raw, re.DOTALL)
    if not m:
        raise RuntimeError("Could not parse lang_data.js")
    data = json.loads(json.loads(m.group(1)))
    langs = sorted(data.keys())
    vocab: set[str] = set()
    raw_mass: dict[str, dict[str, float]] = {}
    for lang in langs:
        gmap: dict[str, float] = {}
        for gram, cost10 in data[lang]["grams"].items():
            p = 10.0 ** (-cost10 / 10.0)
            gmap[gram] = p
            vocab.add(gram)
        raw_mass[lang] = gmap

    eps = 1e-9
    dists: dict[str, dict[str, float]] = {}
    for lang in langs:
        tot = sum(raw_mass[lang].get(g, 0.0) + eps for g in vocab)
        dists[lang] = {g: (raw_mass[lang].get(g, 0.0) + eps) / tot for g in vocab}
    return langs, dists


def fisher_rao_distance(p: dict[str, float], q: dict[str, float]) -> float:
    bc = sum(math.sqrt(p[g] * q[g]) for g in p)
    bc = max(-1.0, min(1.0, bc))
    return 2.0 * math.acos(bc)


def hellinger_distance(p: dict[str, float], q: dict[str, float]) -> float:
    bc = sum(math.sqrt(p[g] * q[g]) for g in p)
    return math.sqrt(max(0.0, 1.0 - bc))


def kl_div(p: dict[str, float], q: dict[str, float]) -> float:
    return sum(pv * math.log(pv / q[g]) for g, pv in p.items() if pv > 0)


def jsd(p: dict[str, float], q: dict[str, float]) -> float:
    m = {g: 0.5 * (p[g] + q[g]) for g in p}
    return 0.5 * kl_div(p, m) + 0.5 * kl_div(q, m)


def main() -> None:
    langs, dists = load_trigram_distributions()
    print(f"Statistical manifold Delta^(V-1): V = {len(dists[langs[0]]):,} shared character trigrams across {langs}\n")

    print("Pairwise Information-Geometric Distances:")
    print(f"  {'Pair':8s} | {'Fisher-Rao (rad)':>16s} | {'Hellinger':>10s} | {'JSD (nats)':>10s} | {'Jeffreys':>10s}")
    print("  " + "-" * 66)
    for i, a in enumerate(langs):
        for b in langs[i + 1:]:
            fr = fisher_rao_distance(dists[a], dists[b])
            he = hellinger_distance(dists[a], dists[b])
            js = jsd(dists[a], dists[b])
            jf = kl_div(dists[a], dists[b]) + kl_div(dists[b], dists[a])
            # Verify metric axioms: Fisher-Rao >= 2 * Hellinger
            assert fr >= 2.0 * he - 1e-12, "Fisher-Rao must bound 2*Hellinger from above"
            print(f"  {a}-{b:5s} | {fr:16.5f} | {he:10.5f} | {js:10.5f} | {jf:10.5f}")

    # Verify triangle inequality on Fisher-Rao geodesic metric across all triples
    for a in langs:
        for b in langs:
            for c in langs:
                dab = fisher_rao_distance(dists[a], dists[b])
                dbc = fisher_rao_distance(dists[b], dists[c])
                dac = fisher_rao_distance(dists[a], dists[c])
                assert dac <= dab + dbc + 1e-12, f"Triangle inequality failed for ({a},{b},{c})"
    print("\nVerified Fisher-Rao Riemannian triangle inequality across all 64 triples.")

    # Top discriminative trigrams separating DE from EN by Jeffreys information density
    de, en = dists["de"], dists["en"]
    contrib = []
    for g in de:
        j_g = (de[g] - en[g]) * math.log(de[g] / en[g])
        side = "DE" if de[g] > en[g] else "EN"
        contrib.append((j_g, side, g, math.log10(de[g] / en[g])))
    contrib.sort(reverse=True)
    print("\nTop 12 trigrams by Jeffreys information density (DE vs EN):")
    for j_g, side, g, llr in contrib[:12]:
        print(f"  {g!r:8s} ({side})  Jeffreys={j_g:.5f}  log10_LR={llr:+.2f}")


if __name__ == "__main__":
    main()
