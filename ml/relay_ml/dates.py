"""Turn a promised day into a date with rules. Returns None instead of guessing."""

from __future__ import annotations

import re
from datetime import date, timedelta

_DAYS = [
    r"mon(day)?|somvaa?r|सोमवार",
    r"tue(s|sday)?|mangalvaa?r|मंगलवार",
    r"wed(nesday)?|budhvaa?r|बुधवार",
    r"thu(rs|rsday)?|guruvaa?r|गुरुवार",
    r"fri(day)?|shukravaa?r|शुक्रवार",
    r"sat(urday)?|shanivaa?r|शनिवार",
    r"sun(day)?|ravivaa?r|itvaa?r|रविवार",
]
_NUMBERS = {"ek": 1, "one": 1, "do": 2, "two": 2, "teen": 3, "three": 3, "char": 4, "four": 4,
            "paanch": 5, "panch": 5, "five": 5}  # fmt: skip
_COUNT = r"(\d{1,2}|" + "|".join(_NUMBERS) + r")"


def _next_day_of_month(today: date, day: int) -> date | None:
    for month_ahead in range(3):
        year, month = divmod(today.year * 12 + today.month - 1 + month_ahead, 12)
        try:
            candidate = date(year, month + 1, day)
        except ValueError:
            continue
        if candidate >= today:
            return candidate
    return None


def promised_date(text: str, today: date) -> date | None:
    """The one future date in a promise. Two different dates, or none, give None.

    "kal" means both tomorrow and yesterday; call this only on a promise to pay,
    where it means tomorrow.
    """
    t = text.lower()
    found: set[date] = set()
    if re.search(r"\b(day after tomorrow|parso|parson)\b|परसों", t):
        found.add(today + timedelta(2))
    elif re.search(r"\b(tomorrow|tmrw|tmr|kal)\b|(?<!\w)कल(?!\w)", t):
        found.add(today + timedelta(1))
    if re.search(r"\b(today|tonight|aaj)\b|आज", t):
        found.add(today)
    for i, pattern in enumerate(_DAYS):
        if re.search(rf"(?<!\w)({pattern})(?!\w)", t):
            found.add(today + timedelta((i - today.weekday() - 1) % 7 + 1))
    for n in re.findall(rf"\b{_COUNT} (?:din|days?)\b", t):
        found.add(today + timedelta(_NUMBERS.get(n) or int(n)))
    for n in re.findall(r"\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:tareekh|tarikh|ko|tak)\b|\b(?:by|on) (?:the )?(\d{1,2})(?:st|nd|rd|th)\b", t):
        day = _next_day_of_month(today, int(n[0] or n[1]))
        if day:
            found.add(day)
    return found.pop() if len(found) == 1 else None
