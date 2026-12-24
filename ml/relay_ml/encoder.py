"""Fine-tune a Hinglish model to find dates, on the same split and score as the baselines.

    pip install -r requirements-train.txt
    python -m relay_ml.encoder downloads/hinglish-top

Needs a GPU for the real model; a free Colab GPU is enough. The number to beat is the
logistic regression in reports/date_spans.json.
"""

from __future__ import annotations

import argparse
import copy
import json
import random
import statistics
import time
from pathlib import Path

import numpy as np
import torch
from transformers import (
    AutoModelForTokenClassification,
    AutoTokenizer,
    get_linear_schedule_with_warmup,
)

from .date_spans import Sentence, load, score, without_seen

MODEL = "l3cube-pune/hing-roberta-mixed"  # CC BY 4.0, Nayak and Joshi (2022)
REVISION = "52fe19a4ed4407d490bbbf49eaaec4e3c7d3503b"  # fixed, so reruns use the same weights
IGNORE = -100  # PyTorch's cross-entropy skips this label


def encode(tokenizer, sentences: list[Sentence]):
    """Split words into pieces. Only a word's first piece carries its label."""
    batch = tokenizer(
        [words for words, _ in sentences],
        is_split_into_words=True,
        padding=True,
        truncation=True,
        max_length=128,
        return_tensors="pt",
    )
    labels = torch.full(batch["input_ids"].shape, IGNORE)
    for row, (_, marks) in enumerate(sentences):
        previous = None
        for column, word in enumerate(batch.word_ids(row)):
            if word is not None and word != previous:
                labels[row, column] = marks[word]
            previous = word
    return batch, labels


@torch.inference_mode()
def predict(model, tokenizer, sentences: list[Sentence], size: int = 64) -> list[list[int]]:
    model.eval()
    out = []
    for start in range(0, len(sentences), size):
        part = sentences[start : start + size]
        batch, _ = encode(tokenizer, part)
        logits = model(**batch.to(model.device)).logits.argmax(-1).cpu()
        for row, (words, _) in enumerate(part):
            marks = [0] * len(words)  # a word cut off by max_length stays "not a date"
            previous = None
            for column, word in enumerate(batch.word_ids(row)):
                if word is not None and word != previous:
                    marks[word] = int(logits[row, column])
                previous = word
            out.append(marks)
    return out


def train(name: str, data, seed: int, epochs: int, rate: float, size: int, device: str):
    """Train once and keep the epoch that did best on dev. The test split is not seen here."""
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    train_set, dev_set = data
    pin = {"revision": REVISION} if name == MODEL else {}
    tokenizer = AutoTokenizer.from_pretrained(name, **pin)
    model = AutoModelForTokenClassification.from_pretrained(name, num_labels=2, **pin).to(device)
    steps = epochs * -(-len(train_set) // size)
    optimiser = torch.optim.AdamW(model.parameters(), lr=rate, weight_decay=0.01)
    schedule = get_linear_schedule_with_warmup(optimiser, steps // 10, steps)
    best_f1, best = -1.0, None
    for epoch in range(1, epochs + 1):
        model.train()
        order = random.sample(range(len(train_set)), len(train_set))
        losses = []
        for start in range(0, len(order), size):
            batch, labels = encode(tokenizer, [train_set[i] for i in order[start : start + size]])
            loss = model(**batch.to(device), labels=labels.to(device)).loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimiser.step()
            schedule.step()
            optimiser.zero_grad()
            losses.append(loss.item())
        f1 = score(dev_set, predict(model, tokenizer, dev_set))["span_f1"]
        print(f"seed {seed} epoch {epoch}: loss {np.mean(losses):.4f}, dev span F1 {f1:.4f}")
        if f1 > best_f1:
            best_f1, best = f1, copy.deepcopy(
                {k: v.cpu() for k, v in model.state_dict().items()}
            )
    model.load_state_dict(best)
    return model, tokenizer, best_f1


def run(folder: Path, name: str, seeds: list[int], epochs: int, rate: float, size: int) -> dict:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    train_set, dev_set, test_set = (load(folder, s) for s in ("train", "validation", "test"))
    test_set = without_seen(test_set, train_set)
    runs = []
    for seed in seeds:
        model, tokenizer, dev_f1 = train(
            name, (train_set, dev_set), seed, epochs, rate, size, device
        )
        start = time.perf_counter()
        marks = predict(model, tokenizer, test_set)
        taken = time.perf_counter() - start
        runs.append(
            {
                "seed": seed,
                "dev_span_f1": dev_f1,
                **score(test_set, marks),
                "ms_per_sentence": round(1000 * taken / len(test_set), 3),
            }
        )
        del model
    f1 = [r["span_f1"] for r in runs]
    return {
        "model": name,
        "device": torch.cuda.get_device_name() if device == "cuda" else "cpu",
        "settings": {"epochs": epochs, "learning_rate": rate, "batch_size": size},
        "test_sentences": len(test_set),
        "test_span_f1_mean": round(statistics.mean(f1), 4),
        "test_span_f1_range": [min(f1), max(f1)],
        "runs": runs,
    }


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("folder", type=Path)
    args.add_argument("--model", default=MODEL)
    args.add_argument("--seeds", type=int, nargs="+", default=[1, 2, 3])
    args.add_argument("--epochs", type=int, default=5)
    args.add_argument("--rate", type=float, default=2e-5)
    args.add_argument("--batch", type=int, default=16)
    args.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).parents[1] / "reports" / "date_spans_encoder.json",
    )
    o = args.parse_args()
    report = run(o.folder, o.model, o.seeds, o.epochs, o.rate, o.batch)
    o.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
