"""Baseline 1: keyword rules for English and Hinglish. Meant to be a fair opponent."""

from __future__ import annotations

import re

_PATTERNS = {
    "opt_out": r"\b(stop|unsubscribe|don'?t (message|contact|call|text)|do not (message|contact|call)"
    r"|(message|msg|call|contact) mat|mat (karo|bhejo|bhejna)|band kar(o|do|dijiye)?|pareshan)\b"
    r"|मत (करो|भेजो)|बंद कर",
    "already_paid": r"\b(already (paid|done)|have paid|(payment|paise|paisa|bill) (is )?(done|ho gaya|ho gaye|kar diya|bhar diya|de diya)"
    r"|pay kar diya|kar diya hai|cut ho gaya|debited|deducted)\b|कर दिया|कट गए|कट गया",
    "dispute": r"\b(wrong|incorrect|refund|fraud|scam|cancel+ed|never (signed|subscribed)|not (mine|my)|did(n'?t| not) (order|subscribe|sign)"
    r"|galat|nahi liya|nahi li|kyu(n)? kata|do baar|twice)\b|गलत|नहीं लिया",
    "new_method": r"\b((new|different|another|other|change|update|naya|dusra|doosra) (my |the )?(card|account|upi|method|bank)"
    r"|(card|upi|account) (change|update|badal)|link bhej|send (me )?(the |a )?link)\b|नया कार्ड",
    "promise_to_pay": r"\b(will pay|i'?ll pay|pay (by|on|tomorrow|tonight|next)|paying|can pay|kar (dunga|dungi|doonga|doongi|denge|deta hu|deti hu)"
    r"|de (dunga|dungi|denge)|bhar (dunga|dungi)|salary|after|ke baad|tak)\b|कर दूंगा|कर दूंगी|दे दूंगा",
}
_COMPILED = {k: re.compile(v, re.I) for k, v in _PATTERNS.items()}


def predict(text: str) -> frozenset[str]:
    found = {label for label, pattern in _COMPILED.items() if pattern.search(text)}
    if "already_paid" in found:  # "kar diya" and "tak" often appear together
        found.discard("promise_to_pay")
    return frozenset(found)
