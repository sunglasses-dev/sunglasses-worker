#!/usr/bin/env python3
"""CONTROLS for known_lower.py: each outcome of the judge, seen before the list is believed.

Usage: python3 controls/known_lower_controls.py

  case 1   a named case where the worker is lower          passes, counted as named lower
  case 2   a case that is not named and the worker is lower   fails, listed as other
  case 3   a named case that now agrees                    fails, listed as a stale name
  case 4   a named case where the worker is stricter       fails, listed as other (the list names lower answers only)
  case 5   a named case that is not in the run             fails, listed as a stale name
  case 6   the shipped list                                empty, or each sentence carries versions only
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from known_lower import KNOWN_LOWER, judge  # noqa: E402

NAMED = {"case-a": "The served engine answers this case as scanner 0.6.28 does, below the scanner release."}
failures = []


def check(label, ok):
    print("%s %s" % ("ok  " if ok else "FAIL", label))
    if not ok:
        failures.append(label)


r = judge([("case-a", "block", "allow_redacted"), ("case-b", "block", "block")], NAMED)
check("1 named lower passes", len(r["named_lower"]) == 1 and not r["other"] and not r["stale"] and r["agree"] == 1)

r = judge([("case-a", "block", "allow_redacted"), ("case-b", "block", "allow")], NAMED)
check("2 unnamed lower fails", [x[0] for x in r["other"]] == ["case-b"] and len(r["named_lower"]) == 1)

r = judge([("case-a", "block", "block"), ("case-b", "block", "block")], NAMED)
check("3 stale name fails", r["stale"] == ["case-a"] and not r["other"])

r = judge([("case-a", "allow_redacted", "block"), ("case-b", "block", "block")], NAMED)
check("4 named but stricter fails", [x[0] for x in r["other"]] == ["case-a"] and not r["named_lower"])

r = judge([("case-b", "block", "block")], NAMED)
check("5 named but not run fails", r["stale"] == ["case-a"])

sentence_ok = all(s.startswith("The served engine answers this case as scanner ") for s in KNOWN_LOWER.values())
check("6 shipped list: %d entries, each sentence carries a version only" % len(KNOWN_LOWER), len(KNOWN_LOWER) == 0 or sentence_ok)

print("%d of 6 controls hold" % (6 - len(failures)))
sys.exit(1 if failures else 0)
