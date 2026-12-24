"""Baseline 2: character n-grams and logistic regression.

Character n-grams cope with Hinglish spelling ("kar dunga", "krdunga", "kar doonga").
"""

from __future__ import annotations

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.multiclass import OneVsRestClassifier
from sklearn.pipeline import Pipeline, make_pipeline

from .messages import LABELS


def train(texts: list[str], labels: list[frozenset[str]]) -> Pipeline:
    y = np.array([[label in row for label in LABELS] for row in labels], dtype=int)
    model = make_pipeline(
        TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), sublinear_tf=True, lowercase=True),
        OneVsRestClassifier(LogisticRegression(C=10, class_weight="balanced", max_iter=2000)),
    )
    return model.fit(texts, y)


def probabilities(model: Pipeline, texts: list[str]) -> np.ndarray:
    """One column per label, in LABELS order."""
    return model.predict_proba(texts)


def decide(probs: np.ndarray, threshold: float = 0.5) -> list[frozenset[str]]:
    return [frozenset(l for l, p in zip(LABELS, row) if p >= threshold) for row in probs]
