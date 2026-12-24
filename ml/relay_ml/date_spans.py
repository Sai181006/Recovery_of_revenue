"""Find the words that give a date or time in Hinglish, on real human-annotated data.

Data: Hinglish-TOP (Agarwal et al., 2022, Apache 2.0), human-annotated part only.
These are voice-assistant requests, not payment replies, so the scores show how well
Hinglish dates can be found, not how well Relay reads customers.

    git clone --depth 1 https://github.com/google-research-datasets/Hinglish-TOP-Dataset ml/downloads/hinglish-top
    python -m relay_ml.date_spans downloads/hinglish-top
"""

from __future__ import annotations

import csv
import json
import re
import sys
from pathlib import Path

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline

Sentence = tuple[list[str], list[int]]  # words, and 1 where a word is part of a date or time

_RULE = re.compile(
    r"^(\d{1,2}([:.]\d{2})?|\d{1,2}(st|nd|rd|th)|am|pm|a\.m\.?|p\.m\.?|baje|noon|midnight|today|tonight|tomorrow|aaj|kal|parso"
    r"|subah|shaam|sham|raat|dopahar|morning|evening|afternoon|night|week|weekend|month|year|hafte|mahine|saal|din|day|days"
    r"|hour|hours|ghante|minute|minutes|next|agle|"
    r"(mon|tues|wednes|thurs|fri|satur|sun)days?|january|february|march|april|may|june|july|august|september|october|november|december)$",
    re.I,
)


def parse(tree: str) -> Sentence:
    """Read words and date marks from a bracketed parse such as [IN:X [SL:DATE_TIME kal ] ... ]."""
    words, marks, stack = [], [], []
    for token in tree.split():
        if token.startswith("["):
            stack.append(token == "[SL:DATE_TIME")
        elif token == "]":
            stack.pop()
        else:
            words.append(token)
            marks.append(int(any(stack)))
    if stack:
        raise ValueError(f"unbalanced parse: {tree}")
    return words, marks


def load(folder: Path, split: str) -> list[Sentence]:
    path = folder / "Dataset" / "Human Annotated Data" / f"{split}.tsv"
    with open(path, encoding="utf-8") as f:
        rows = csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE)
        return [parse(row["cs_parse"]) for row in rows]


def features(words: list[str], i: int) -> dict[str, float]:
    out: dict[str, float] = {"bias": 1.0}
    for offset in (-2, -1, 0, 1, 2):
        w = words[i + offset].lower() if 0 <= i + offset < len(words) else "<edge>"
        out[f"{offset}:{re.sub(r'[0-9]', '0', w)}"] = 1.0
        if offset == 0:
            for n in (2, 3):
                out.update({f"start:{w[:n]}": 1.0, f"end:{w[-n:]}": 1.0})
    return out


def spans(marks: list[int]) -> set[tuple[int, int]]:
    out, start = set(), None
    for i, mark in enumerate([*marks, 0]):
        if mark and start is None:
            start = i
        elif not mark and start is not None:
            out.add((start, i))
            start = None
    return out


def score(gold: list[Sentence], predicted: list[list[int]]) -> dict[str, float]:
    tp = fp = fn = right = 0
    for (_, marks), pred in zip(gold, predicted, strict=True):
        g, p = spans(marks), spans(pred)
        tp, fp, fn = tp + len(g & p), fp + len(p - g), fn + len(g - p)
        right += g == p
    return {
        "precision": round(tp / (tp + fp), 4) if tp + fp else 0.0,
        "recall": round(tp / (tp + fn), 4) if tp + fn else 0.0,
        "span_f1": round(2 * tp / (2 * tp + fp + fn), 4) if tp + fp + fn else 0.0,
        "sentences_fully_right": round(right / len(gold), 4),
    }


def without_seen(test: list[Sentence], train: list[Sentence]) -> list[Sentence]:
    """Drop test sentences that also appear in training."""
    seen = {" ".join(words).lower() for words, _ in train}
    return [s for s in test if " ".join(s[0]).lower() not in seen]


def run(folder: Path) -> dict:
    train, dev, test = (load(folder, s) for s in ("train", "validation", "test"))
    unseen = without_seen(test, train)
    x = [features(w, i) for w, _ in train for i in range(len(w))]
    y = np.array([m for _, marks in train for m in marks])
    best = None
    for c in (0.3, 1, 3, 10):  # chosen on dev only
        model = make_pipeline(DictVectorizer(), LogisticRegression(C=c, max_iter=3000)).fit(x, y)
        f1 = score(dev, predict(model, dev))["span_f1"]
        if best is None or f1 > best[0]:
            best = (f1, c, model)
    _, c, model = best
    rule = [[int(bool(_RULE.match(w))) for w in words] for words, _ in unseen]
    return {
        "data": "Hinglish-TOP, human-annotated part; voice-assistant requests, not payment replies",
        "sentences": {
            "train": len(train),
            "dev": len(dev),
            "test": len(unseen),
            "test_dropped_as_seen_in_train": len(test) - len(unseen),
        },
        "metric": "exact span match; a date counts only if every word of it is found",
        "word_list": score(unseen, rule),
        "logistic_regression": {"C": c, **score(unseen, predict(model, unseen))},
    }


def predict(model, sentences: list[Sentence]) -> list[list[int]]:
    flat = model.predict([features(w, i) for w, _ in sentences for i in range(len(w))])
    out, at = [], 0
    for words, _ in sentences:
        out.append([int(v) for v in flat[at : at + len(words)]])
        at += len(words)
    return out


if __name__ == "__main__":
    report = run(Path(sys.argv[1]))
    path = Path(__file__).parents[1] / "reports" / "date_spans.json"
    path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
