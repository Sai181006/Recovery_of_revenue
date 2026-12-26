import json
from datetime import date
from pathlib import Path

import numpy as np
import pytest

from relay_ml import keywords, tfidf
from relay_ml.compare import compare
from relay_ml.date_spans import parse, score, spans
from relay_ml.dates import promised_date
from relay_ml.messages import Message, check, load
from relay_ml.metrics import error_by_coverage, kappa, paired_difference, zero_failures_upper

SEED = Path(__file__).parents[1] / "data" / "seed_train.csv"
WED = date(2026, 12, 23)


def message(i, split, writer, card="c", text=None):
    return Message(str(i), text or f"text {i}", frozenset(), split, writer, card)


def test_seed_file_is_valid_and_train_only():
    rows = load(SEED)
    assert {m.split for m in rows} == {"train"}
    assert {m.writer for m in rows} == {"ai-draft"}


@pytest.mark.parametrize(
    "second, problem",
    [
        (message(2, "test", "w1", "c2"), "writer"),
        (message(2, "test", "w2", "c1"), "card"),
        (message(2, "test", "w2", "c2", "TEXT  1"), "text"),
    ],
)
def test_leaks_across_splits_are_refused(second, problem):
    with pytest.raises(ValueError, match=problem):
        check([message(1, "train", "w1", "c1"), second])


@pytest.mark.parametrize(
    "text, expected",
    [
        ("salary Friday ko aayegi, tab kar dunga", date(2026, 12, 25)),
        ("kal kar dunga", date(2026, 12, 24)),
        ("parso bhar dungi", date(2026, 12, 25)),
        ("कल शाम तक कर दूंगा", date(2026, 12, 24)),
        ("2 din baad", date(2026, 12, 25)),
        ("do din baad", date(2026, 12, 25)),
        ("5 tareekh tak", date(2027, 1, 5)),
        ("will pay by the 31st", date(2026, 12, 31)),
        ("Can pay on the 5th", date(2027, 1, 5)),
        ("wednesday pakka", date(2026, 12, 30)),
        ("salary aane ke baad", None),  # no date given
        ("Monday or Friday", None),  # two dates, so ask
        ("499 kyu kata", None),
    ],
)
def test_promised_dates_are_resolved_or_left_open(text, expected):
    assert promised_date(text, WED) == expected


def test_keywords_read_plain_messages():
    assert keywords.predict("message mat karo") == {"opt_out"}
    assert keywords.predict("I already paid this yesterday") == {"already_paid"}
    assert keywords.predict("Who is this?") == frozenset()


def test_tfidf_trains_and_returns_one_probability_per_label():
    rows = load(SEED)
    model = tfidf.train([m.text for m in rows], [m.labels for m in rows])
    probs = tfidf.probabilities(model, ["msg mat karna", "kal pay kar dunga"])
    assert probs.shape == (2, 5)
    assert ((probs >= 0) & (probs <= 1)).all()


def test_compare_runs_end_to_end():
    rows = load(SEED)
    held = [
        Message("d1", "please stop texting", frozenset({"opt_out"}), "dev", "w1", "c1"),
        Message("d2", "Monday ko de dunga", frozenset({"promise_to_pay"}), "dev", "w2", "c2"),
    ]
    report = compare([*rows, *held])
    assert report["messages"] == 2
    assert set(report["all_labels_right"]) == {"keywords", "tfidf"}


def test_date_marks_are_read_from_nested_parses():
    words, marks = parse("[IN:A Alarm [SL:DATE_TIME [IN:B kal subah ] ] lagao ]")
    assert words == ["Alarm", "kal", "subah", "lagao"]
    assert marks == [0, 1, 1, 0]
    assert spans(marks) == {(1, 3)}
    assert score([(words, marks)], [[0, 1, 0, 0]])["span_f1"] == 0  # half a date is wrong
    assert score([(words, marks)], [[0, 0, 0, 0]])["precision"] == 0  # no date found at all


def test_uncertainty_treats_a_writer_as_one_unit():
    a, b = np.array([1.0] * 50 + [0.0] * 50), np.zeros(100)
    by_message = paired_difference(a, b, list(range(100)), 2000)
    by_writer = paired_difference(a, b, [i // 25 for i in range(100)], 2000)
    assert by_message["p"] < 0.01
    assert by_writer["p"] > 0.2
    assert by_writer["high"] - by_writer["low"] > by_message["high"] - by_message["low"]


def test_small_metrics():
    assert zero_failures_upper(120) == pytest.approx(0.0247, abs=1e-3)
    assert kappa([1, 1, 0, 0], [1, 1, 0, 0]) == 1
    assert kappa([1, 1, 0, 0], [1, 0, 1, 0]) == 0
    curve = error_by_coverage(np.array([0.9, 0.8, 0.2, 0.1]), np.array([1, 1, 0, 1]), (0.5, 1.0))
    assert [round(c["error"], 2) for c in curve] == [0.0, 0.25]


def test_the_typescript_reader_is_held_to_the_same_answers():
    fixture = json.loads((Path(__file__).parents[2] / "fixtures" / "reply-parity.json").read_text(encoding="utf-8"))
    today = date.fromisoformat(fixture["today"])
    for row in fixture["messages"]:
        labels = keywords.predict(row["text"])
        day = promised_date(row["text"], today) if "promise_to_pay" in labels else None
        assert (sorted(labels), day and str(day)) == (row["labels"], row["promisedOn"]), row["text"]
