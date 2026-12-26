# Relay ML: reading customer replies

Python part of Relay. Read [PLAN.md](PLAN.md) for the question, models and stop rules.

```sh
cd ml
python -m venv .venv && . .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m pytest -q
```

## Status

| Part                                                   | State                                  |
| ------------------------------------------------------ | -------------------------------------- |
| Labels, file format, leak checks, metrics              | Done                                   |
| Keyword and TF-IDF baselines                           | Code done, not scored: no dev data yet |
| Hinglish date finding on public human-annotated data   | Done, results below                    |
| Messages written and labelled by other people          | Not started                            |
| Fine-tuned model on date finding                       | Done, results below; not in Relay      |
| Fine-tuned model on replies, LLM, cascade, attack test | Not started                            |
| Connection to Relay                                    | Keyword and date rules, no model yet   |

## Result: finding dates in Hinglish

Trained on 2,993 sentences and tested on 5,907 from
[Hinglish-TOP](https://github.com/google-research-datasets/Hinglish-TOP-Dataset) (Apache 2.0),
after removing 606 test sentences that also appear in training. A date counts only if every word
of it is found.

| Method                                 | Precision | Recall | F1        |
| -------------------------------------- | --------- | ------ | --------- |
| Word list                              | 0.253     | 0.342  | 0.291     |
| Logistic regression on nearby words    | 0.521     | 0.612  | 0.563     |
| Fine-tuned HingRoBERTa, mean of 3 runs | 0.770     | 0.781  | **0.776** |

These are voice-assistant requests such as setting alarms, not payment replies. The word list is
a simple one, so the gap says little about better rules. The three fine-tuned runs scored
0.770 to 0.784, so even the weakest is about 0.21 above logistic regression. It still gets the
dates wrong in about 12% of sentences, against 25% for logistic regression. Relay uses its own date
rules, which have not been scored on this data, so this does not show they are worse.

Reproduce with the two commands at the top of `relay_ml/date_spans.py`.

## Repeat the fine-tuning run

Open [`train_dates.ipynb`](https://colab.research.google.com/github/Sai181006/Recovery_of_revenue/blob/main/ml/notebooks/train_dates.ipynb)
in Colab or Kaggle, turn on a GPU (and Internet on Kaggle) and run every cell. It downloads its own data and trains
[HingRoBERTa-mixed](https://huggingface.co/l3cube-pune/hing-roberta-mixed) (CC BY 4.0, Nayak and
Joshi, 2022) three times with different seeds. The epoch is chosen on dev. Report the mean and
range of the three test scores, not the best one, and do not change settings after seeing them.
