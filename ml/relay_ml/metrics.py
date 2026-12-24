"""Scores that match what the system does with an answer, with honest uncertainty."""

from __future__ import annotations

from collections.abc import Hashable, Sequence

import numpy as np

Labels = Sequence[frozenset[str]]


def all_right(gold: Labels, pred: Labels) -> np.ndarray:
    """1 where every label on the message is right. One wrong label can contact the wrong person."""
    return np.array([g == p for g, p in zip(gold, pred, strict=True)], dtype=float)


def per_label(gold: Labels, pred: Labels, labels: Sequence[str]) -> dict[str, dict[str, float]]:
    out = {}
    for label in labels:
        tp = sum(label in g and label in p for g, p in zip(gold, pred, strict=True))
        fp = sum(label not in g and label in p for g, p in zip(gold, pred, strict=True))
        fn = sum(label in g and label not in p for g, p in zip(gold, pred, strict=True))
        out[label] = {
            "precision": tp / (tp + fp) if tp + fp else 0.0,
            "recall": tp / (tp + fn) if tp + fn else 0.0,
            "f1": 2 * tp / (2 * tp + fp + fn) if tp + fp + fn else 0.0,
            "positives": tp + fn,
        }
    return out


def paired_difference(
    a: np.ndarray, b: np.ndarray, groups: Sequence[Hashable], repeats: int = 10_000, seed: int = 0
) -> dict[str, float]:
    """Mean of a minus b, with a 95% interval and p-value that treat each writer as one unit.

    One person's messages resemble each other, so resampling single messages would
    make the interval too narrow.
    """
    rng = np.random.default_rng(seed)
    diff = np.asarray(a, float) - np.asarray(b, float)
    names = sorted(set(groups), key=str)
    index = np.array([names.index(g) for g in groups])
    total = np.bincount(index, diff, len(names))
    count = np.bincount(index, minlength=len(names))
    pick = rng.integers(0, len(names), (repeats, len(names)))
    boot = total[pick].sum(1) / count[pick].sum(1)
    signs = rng.choice([-1.0, 1.0], (repeats, len(names)))
    extreme = np.abs((signs * total).sum(1)) >= abs(total.sum()) - 1e-12
    low, high = np.percentile(boot, [2.5, 97.5])
    return {
        "difference": float(diff.mean()),
        "low": float(low),
        "high": float(high),
        "p": float((extreme.sum() + 1) / (repeats + 1)),
    }


def error_by_coverage(confidence: np.ndarray, right: np.ndarray, steps: Sequence[float]) -> list[dict]:
    """Error on the most confident share of messages; the rest would go to a person."""
    order = np.argsort(-np.asarray(confidence), kind="stable")
    out = []
    for share in steps:
        kept = order[: max(1, round(share * len(order)))]
        out.append({"coverage": share, "error": float(1 - np.asarray(right)[kept].mean())})
    return out


def zero_failures_upper(n: int, confidence: float = 0.95) -> float:
    """Highest true failure rate still consistent with 0 failures in n independent tries."""
    return 1 - (1 - confidence) ** (1 / n)


def kappa(a: Sequence[bool], b: Sequence[bool]) -> float:
    """Agreement between two labellers beyond chance, for one label."""
    x, y = np.asarray(a, bool), np.asarray(b, bool)
    observed = (x == y).mean()
    chance = x.mean() * y.mean() + (1 - x.mean()) * (1 - y.mean())
    return 1.0 if chance == 1 else float((observed - chance) / (1 - chance))
