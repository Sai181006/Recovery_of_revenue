"""Compare the two baselines on a message file: python -m relay_ml.compare FILE --split dev

Prints numbers only. Use dev while building; run test once, after PLAN.md is frozen.
"""

from __future__ import annotations

import argparse
import json

import numpy as np

from . import keywords, tfidf
from .messages import LABELS, load
from .metrics import all_right, error_by_coverage, paired_difference, per_label


def compare(rows, split: str = "dev") -> dict:
    train = [m for m in rows if m.split == "train"]
    held = [m for m in rows if m.split == split]
    if not train or not held:
        raise SystemExit(f"need messages in both train and {split}")
    model = tfidf.train([m.text for m in train], [m.labels for m in train])
    probs = tfidf.probabilities(model, [m.text for m in held])
    gold = [m.labels for m in held]
    predictions = {
        "keywords": [keywords.predict(m.text) for m in held],
        "tfidf": tfidf.decide(probs),
    }
    right = {name: all_right(gold, p) for name, p in predictions.items()}
    # Confidence in the whole answer: the least certain of its five yes/no choices.
    confidence = np.maximum(probs, 1 - probs).min(axis=1)
    return {
        "split": split,
        "messages": len(held),
        "writers": len({m.writer for m in held}),
        "all_labels_right": {name: float(r.mean()) for name, r in right.items()},
        "per_label": {name: per_label(gold, p, LABELS) for name, p in predictions.items()},
        "tfidf_minus_keywords": paired_difference(
            right["tfidf"], right["keywords"], [m.writer for m in held]
        ),
        "tfidf_error_by_coverage": error_by_coverage(
            confidence, right["tfidf"], (0.25, 0.5, 0.75, 1.0)
        ),
    }


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("file")
    args.add_argument("--split", choices=("dev", "test"), default="dev")
    options = args.parse_args()
    print(json.dumps(compare(load(options.file), options.split), indent=2))
