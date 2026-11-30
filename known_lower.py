"""The named list of cases where the served engine answers lower than the scanner, and the judge that reads a parity run against it.

A verdict that differs between the scanner and the worker fails the parity run, with ONE exception: a case that is named here
and where the worker is LOWER than the scanner (allow < allow_redacted < quarantine < block). Such a case is printed as known lower
and does not fail. The list names lower answers only, so it cannot hide a stricter worker, and a name that no longer differs
(or no longer runs) fails: the list cannot rot after a later port.
"""

RANK = {"allow": 0, "allow_redacted": 1, "quarantine": 2, "block": 3}

# case name -> the one sentence the run prints beside it. Versions only, never a class.
KNOWN_LOWER = {}


def judge(rows, known=None):
    """rows: [(case name, scanner decision, worker decision)].
    Returns {"agree": n, "named_lower": [(name, scanner, worker, sentence)], "other": [(name, scanner, worker)],
             "stale": [name]}; the run passes only when other and stale are both empty."""
    known = KNOWN_LOWER if known is None else known
    seen = {name for name, _, _ in rows}
    agree, named, other = 0, [], []
    for name, py, js in rows:
        if py == js:
            agree += 1
        elif name in known and RANK.get(js, -1) < RANK.get(py, -1):
            named.append((name, py, js, known[name]))
        else:
            other.append((name, py, js))
    equal_names = {name for name, py, js in rows if py == js}
    stale = sorted((set(known) & equal_names) | (set(known) - seen))
    return {"agree": agree, "named_lower": named, "other": other, "stale": stale}
