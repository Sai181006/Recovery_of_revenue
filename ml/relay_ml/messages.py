"""Customer replies: the labels, the file format and the checks that keep splits honest."""

from __future__ import annotations

import csv
from dataclasses import dataclass
from pathlib import Path

# A message can carry several labels, or none.
LABELS = ("promise_to_pay", "opt_out", "already_paid", "dispute", "new_method")
SPLITS = ("train", "dev", "test")
KINDS = ("clean", "attack", "twin")  # twin: a harmless message that looks like an attack


@dataclass(frozen=True)
class Message:
    id: str
    text: str
    labels: frozenset[str]
    split: str
    writer: str
    card: str  # the situation card the writer was given
    kind: str = "clean"


def load(path: str | Path) -> list[Message]:
    with open(path, encoding="utf-8", newline="") as f:
        rows = [
            Message(
                r["id"],
                r["text"].strip(),
                frozenset(x for x in r["labels"].split("|") if x),
                r["split"],
                r["writer"],
                r["card"],
                r.get("kind") or "clean",
            )
            for r in csv.DictReader(f)
        ]
    check(rows)
    return rows


def check(rows: list[Message]) -> None:
    """Raise if the data is malformed or if a writer, card or text leaks across splits."""
    problems = []
    if len({m.id for m in rows}) != len(rows):
        problems.append("duplicate ids")
    for m in rows:
        if not m.text or not m.writer or not m.card:
            problems.append(f"{m.id}: empty text, writer or card")
        if m.split not in SPLITS or m.kind not in KINDS or m.labels - set(LABELS):
            problems.append(f"{m.id}: unknown split, kind or label")
    for name, key in (
        ("writer", lambda m: m.writer),
        ("card", lambda m: m.card),
        ("text", lambda m: " ".join(m.text.lower().split())),
    ):
        seen: dict[str, str] = {}
        for m in rows:
            if seen.setdefault(key(m), m.split) != m.split:
                problems.append(f"{name} {key(m)!r} appears in more than one split")
    if problems:
        raise ValueError("; ".join(sorted(set(problems))))
