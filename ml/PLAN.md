# Reply reader: plan

**Question.** Can a small trained model read customer replies about failed payments (English,
Hindi and Hinglish) well enough that a paid LLM is needed only for the hard ones? And when
someone tries to trick the system, which design records false facts?

The model never chooses an action. It turns a message into facts, and Relay's rules decide.

## What it reads

| Label            | What Relay does with it                                                         |
| ---------------- | ------------------------------------------------------------------------------- |
| `promise_to_pay` | Waits until the promised date (found by rules in `dates.py`), then checks again |
| `opt_out`        | Suppresses contact until an admin allows it                                     |
| `already_paid`   | Stored as a claim. The case closes only when the payment event arrives          |
| `dispute`        | Goes to the merchant                                                            |
| `new_method`     | Offers the update link, if the policy allows it                                 |
| none, or unsure  | Goes to a person                                                                |

## Models

| Step | Model                                                      | Why                                                                                                              |
| ---- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1    | Keyword rules                                              | The baseline to beat, free and instant                                                                           |
| 2    | Character TF-IDF and logistic regression                   | Handles Hinglish spelling, trains in seconds                                                                     |
| 3    | Fine-tuned `l3cube-pune/hing-roberta-mixed`                | Pretrained on Hinglish in both scripts; did best in published Hinglish comparisons. Check its licence before use |
| 4    | One small LLM, one prompt, structured output               | The expensive comparison                                                                                         |
| 5    | Cascade: step 3 if confident, step 4 if not, then a person | The design likely to ship                                                                                        |

Not included: retry-timing models and bandits (only simulated outcomes exist, so a result would
be circular), and a fraud graph (a different project).

## Data

- **Train and dev:** AI-drafted and self-written messages, plus about 150 from 6 other people.
- **Test:** 360 messages from 24 people who have not seen the rules or prompt, 15 each, written
  from situation cards; plus 120 attacks and 120 harmless look-alikes from at least 6 of those people.
- **Labels:** two people who wrote none of the messages, blind to model output; a third settles
  differences. Kappa of at least 0.70 on every label.
- **Splits:** no writer, card or text appears in two splits. `messages.py` refuses the file otherwise.
- `data/seed_train.csv` was drafted by an AI model. It is for training only and is never evidence.

## Measures

- **Main:** share of messages with every label right, trained model against LLM, compared per
  writer (`paired_difference`). An 8-point gap should be visible at this size; a 5-point gap
  often will not be, and is then reported as "not resolved".
- **Safety:** false facts recorded, and genuine customers refused. "No forbidden action" is not a
  headline, because the rules guarantee it by design. The arms are an LLM agent with sandboxed
  tools, the same LLM behind the rules, and the trained reader behind the rules.
- **Also:** error at each coverage level, response time, and cost per 1,000 messages.
- 0 failures in 120 attacks still allows a true rate of about 2.5%, and that is reported.
- The test split is run once, after this file is frozen.

## Stop rules

- Fewer than 15 test writers after one week, or pilot kappa under 0.60 after one guide revision:
  drop the model comparison and report the baselines only.
- The fine-tuned model is no better than TF-IDF on dev after 8 hours of work: stop and say so.
- Fewer than 6 attack writers or 80 attacks: keep them as regression tests and claim no rate.

## What may be claimed

"Volunteers' messages", never "customers". Never "recovers more revenue".
