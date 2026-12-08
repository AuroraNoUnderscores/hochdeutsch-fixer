#!/usr/bin/env python3
"""
Frank Liang (1983) PATGEN Multi-Level Hyphenation Pattern Induction Engine
("Word Hy-phen-a-tion by Com-pu-ter", Stanford CS PhD Thesis, STAN-CS-83-977).

Induces alternating odd (hyphens allowed) and even (hyphens inhibited) German
hyphenation patterns directly from the syllabified morphology lexicon
(tools/data/german_morphology_lexicon.tsv) over an 80/20 train/held-out split:

  Level 1 (odd  = 1): broad hyphenating patterns    (len 2..5, g=1, b=2, t=2)
  Level 2 (even = 2): inhibiting exception patterns (len 2..6, g=1, b=1, t=1)
  Level 3 (odd  = 3): finer hyphenating refinements (len 3..7, g=1, b=2, t=2)
  Level 4 (even = 4): final false-hyphen eliminator (len 3..7, g=1, b=1, t=1)

Outputs tools/data/de_1996_hyphen_patterns.tsv with exact Liang pattern syntax
(e.g. ".ab3", "c2h", "s2c2h", "1ß") alongside good/bad support counts and
held-out precision/recall/F1 metrics.
"""

from __future__ import annotations

import hashlib
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEXICON_PATH = ROOT / "tools" / "data" / "german_morphology_lexicon.tsv"
OUT_PATH = ROOT / "tools" / "data" / "de_1996_hyphen_patterns.tsv"

LEFT_MIN = 2
RIGHT_MIN = 2


class PatternTrie:
    """Fast Liang odd/even priority pattern trie."""

    def __init__(self) -> None:
        self.patterns: dict[str, list[int]] = {}
        self.max_len = 0

    def add_pattern(self, letters: str, pos: int, level: int) -> bool:
        """Insert a single-digit pattern (level at offset `pos` inside `letters`)."""
        vec = self.patterns.get(letters)
        if vec is None:
            vec = [0] * (len(letters) + 1)
            self.patterns[letters] = vec
            if len(letters) > self.max_len:
                self.max_len = len(letters)
        if level > vec[pos]:
            vec[pos] = level
            return True
        return False

    def evaluate(self, dotted: str) -> list[int]:
        """Evaluate max priority vector across all matching substrings of `.word.`."""
        n = len(dotted)
        pts = [0] * (n + 1)
        pats = self.patterns
        mlen = self.max_len
        for i in range(n):
            end_lim = min(n, i + mlen)
            for j in range(i + 1, end_lim + 1):
                vec = pats.get(dotted[i:j])
                if vec is not None:
                    for k, lv in enumerate(vec):
                        if lv > pts[i + k]:
                            pts[i + k] = lv
        return pts

    def predict_positions(self, word: str) -> set[int]:
        L = len(word)
        if L < LEFT_MIN + RIGHT_MIN:
            return set()
        pts = self.evaluate("." + word + ".")
        return {i for i in range(LEFT_MIN, L - RIGHT_MIN + 1) if (pts[i + 1] & 1) == 1}

    def format_pattern(self, letters: str, vec: list[int]) -> str:
        out = []
        for i, ch in enumerate(letters):
            if vec[i] > 0:
                out.append(str(vec[i]))
            out.append(ch)
        if vec[-1] > 0:
            out.append(str(vec[-1]))
        return "".join(out)


def load_training_words() -> tuple[list[tuple[str, set[int]]], list[tuple[str, set[int]]]]:
    if not LEXICON_PATH.exists():
        raise FileNotFoundError(f"Missing {LEXICON_PATH}; run training/build_lexicon.py first")
    train: list[tuple[str, set[int]]] = []
    heldout: list[tuple[str, set[int]]] = []
    with LEXICON_PATH.open("r", encoding="utf-8") as fh:
        next(fh)
        for line in fh:
            parts = line.rstrip("\n").split("\t")
            w = parts[0]
            if len(w) < LEFT_MIN + RIGHT_MIN:
                continue
            cut_str = parts[10]
            cuts = set() if cut_str == "-" else {int(x) for x in cut_str.split(",")}
            # Deterministic 80/20 split via MD5 hash of the word
            h = int(hashlib.md5(w.encode("utf-8")).hexdigest()[:8], 16)
            if (h % 5) == 0:
                heldout.append((w, cuts))
            else:
                train.append((w, cuts))
    return train, heldout


def eval_split(trie: PatternTrie, dataset: list[tuple[str, set[int]]]) -> dict[str, float]:
    tp = fp = fn = exact = 0
    for w, gold in dataset:
        pred = trie.predict_positions(w)
        if pred == gold:
            exact += 1
        tp += len(pred & gold)
        fp += len(pred - gold)
        fn += len(gold - pred)
    prec = tp / max(1, tp + fp)
    rec = tp / max(1, tp + fn)
    f1 = 2 * prec * rec / max(1e-12, prec + rec)
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": prec,
        "recall": rec,
        "f1": f1,
        "exact_word": exact / max(1, len(dataset)),
    }


def induce_level(
    trie: PatternTrie,
    train: list[tuple[str, set[int]]],
    level: int,
    min_len: int,
    max_len: int,
    good_wt: int,
    bad_wt: int,
    threshold: int,
    max_add_per_len: int,
    metadata: list[tuple[str, int, int, int, int, int]],
) -> int:
    """
    One Liang PATGEN pass:
      - Odd level (hyphenating):
          good = missed true hyphen (in gold, currently even)
          bad  = non-hyphen currently even (adding would create false hyphen)
      - Even level (inhibiting):
          good = false hyphen currently odd (not in gold, currently odd)
          bad  = true hyphen currently odd (in gold, currently odd)
    """
    is_good_level = (level & 1) == 1
    added_total = 0

    for pat_len in range(min_len, max_len + 1):
        # Compute current errors on training set before scanning patterns of length pat_len
        good_counts: dict[tuple[str, int], int] = defaultdict(int)
        bad_counts: dict[tuple[str, int], int] = defaultdict(int)

        for w, gold in train:
            dotted = "." + w + "."
            L = len(w)
            pts = trie.evaluate(dotted)
            for idx in range(LEFT_MIN, L - RIGHT_MIN + 1):
                dot_pos = idx + 1  # position between dotted[dot_pos-1] and dotted[dot_pos]
                cur_odd = (pts[dot_pos] & 1) == 1
                in_gold = idx in gold

                if is_good_level:
                    if in_gold and not cur_odd:
                        kind = 1  # good target
                    elif not in_gold and not cur_odd:
                        kind = -1  # bad collateral
                    else:
                        continue
                else:
                    if not in_gold and cur_odd:
                        kind = 1  # good target (suppress false hyphen)
                    elif in_gold and cur_odd:
                        kind = -1  # bad collateral (would kill true hyphen)
                    else:
                        continue

                # Enumerate all substrings of length `pat_len` strictly straddling dot_pos
                start_lo = max(0, dot_pos - pat_len + 1)
                start_hi = min(dot_pos - 1, len(dotted) - pat_len)
                for s in range(start_lo, start_hi + 1):
                    sub = dotted[s:s + pat_len]
                    rel_pos = dot_pos - s
                    if kind == 1:
                        good_counts[(sub, rel_pos)] += 1
                    else:
                        bad_counts[(sub, rel_pos)] += 1

        # Select patterns maximizing Liang's weighted score g*good - b*bad >= threshold
        candidates = []
        for key, g in good_counts.items():
            b = bad_counts.get(key, 0)
            score = good_wt * g - bad_wt * b
            if score >= threshold:
                candidates.append((score, g, -b, key))
        candidates.sort(reverse=True)

        added = 0
        for score, g, neg_b, (sub, rel_pos) in candidates:
            if added >= max_add_per_len:
                break
            b = -neg_b
            if trie.add_pattern(sub, rel_pos, level):
                added += 1
                added_total += 1
                pat_str = sub[:rel_pos] + str(level) + sub[rel_pos:]
                metadata.append((pat_str, level, g, b, score, len(sub)))

    return added_total


def main() -> None:
    train, heldout = load_training_words()
    print(f"Loaded {len(train):,} train / {len(heldout):,} held-out German words")

    trie = PatternTrie()
    metadata: list[tuple[str, int, int, int, int, int]] = []

    # Classic 4-level Liang schedule tuned for German de-1996 high precision
    schedule = [
        # (level, min_len, max_len, good_wt, bad_wt, threshold, max_per_len)
        (1, 2, 5, 1, 2, 2, 1800),
        (2, 2, 6, 1, 1, 1, 1600),
        (3, 3, 7, 1, 2, 2, 1600),
        (4, 3, 7, 1, 1, 1, 1500),
    ]

    for level, lo, hi, gw, bw, thr, cap in schedule:
        n_add = induce_level(trie, train, level, lo, hi, gw, bw, thr, cap, metadata)
        m_tr = eval_split(trie, train)
        m_ho = eval_split(trie, heldout)
        print(
            f"Level {level} (+{n_add:5d} pats, total={len(metadata):5d}) | "
            f"train P={m_tr['precision']:.4f} R={m_tr['recall']:.4f} F1={m_tr['f1']:.4f} | "
            f"heldout P={m_ho['precision']:.4f} R={m_ho['recall']:.4f} F1={m_ho['f1']:.4f} "
            f"(exact={m_ho['exact_word']:.3f})"
        )

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    lines = ["pattern\tlevel\tgood_hits\tbad_hits\tliang_score\tlength"]
    for pat_str, lv, g, b, sc, ln in metadata:
        lines.append(f"{pat_str}\t{lv}\t{g}\t{b}\t{sc}\t{ln}")
    OUT_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {len(metadata):,} induced Liang patterns -> {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
