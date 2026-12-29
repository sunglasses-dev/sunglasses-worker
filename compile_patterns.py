#!/usr/bin/env python3
"""Compile the shipped Sunglasses pattern set (Python regex dialect) into a JS module
for the Cloudflare Worker demo.

Honesty rules:
- EVERY converted regex is validated in Node (syntax) before it ships.
- Patterns whose regexes cannot be converted are listed in the report with reasons —
  never silently dropped, never faked.
- Source of truth = the scanner package on disk (same code as `pip install sunglasses`).

Usage: python3 compile_patterns.py            # writes patterns.js + compile_report.json
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

# The scanner checkout to compile from. Overridable so a release build can bind
# to a PRIVATE checkout of one resolved commit instead of the shared working
# tree. The shared tree is whatever a teammate last checked out, and a build that
# merely verified it a moment ago can still compile from something else: the
# verification and the import are two separate reads of a path someone else owns.
SCANNER = os.path.abspath(os.environ.get(
    "SG_SCANNER_ROOT", os.path.expanduser("~/sunglasses-dev/glasses")))
sys.path.insert(0, SCANNER)
import sunglasses  # noqa: E402
from sunglasses import __version__ as SCANNER_VERSION  # noqa: E402
from sunglasses.patterns import PATTERNS  # noqa: E402
from sunglasses.engine import SunglassesEngine  # noqa: E402
from sunglasses.engine import (  # noqa: E402
    _GUARD_FLOOR_ALWAYS, _GUARD_FLOOR_EXTRA, _guard_floor_twin, _guard_free_source)
from sunglasses._floor_quiet import FLOOR_QUIET_IDS, FLOOR_WINDOWED_IDS  # noqa: E402
try:  # noqa: E402
    # The rules that read a markup mark (0.6.29 and later): a page read as parts is also read as written for them.
    from sunglasses.engine import _mark_rule_ids_of
    from sunglasses.mechanisms import MECHANISM_PATTERNS
except ImportError:  # an engine from before the parts reader has none
    _mark_rule_ids_of = None
from sunglasses import _prefilter  # noqa: E402

# One instance, so `_anchor_refusal` is the engine's own decision rather than a
# re-reading of it. Built once: constructing it compiles every pattern.
_ENGINE = SunglassesEngine()


def _scanner_ref():
    """The exact scanner checkout this build was compiled from.

    `sys.path.insert(0, ...)` is not proof that the package on disk is the one
    that got imported, and a version string alone is not proof of which commit
    produced it. The demo sat on scanner v0.5.2 for twelve days while the site
    published v0.5.7 and nothing could see the gap, so the build records where
    it read from and the Worker serves that record back on /about.
    """
    imported = os.path.dirname(os.path.abspath(sunglasses.__file__))
    if os.path.commonpath([imported, os.path.abspath(SCANNER)]) != os.path.abspath(SCANNER):
        sys.exit(f"REFUSED: imported sunglasses from {imported}, not from {SCANNER}")
    try:
        ref = subprocess.run(["git", "-C", SCANNER, "describe", "--tags", "--always", "--dirty"],
                             capture_output=True, text=True, check=True).stdout.strip()
        sha = subprocess.run(["git", "-C", SCANNER, "rev-parse", "--short", "HEAD"],
                             capture_output=True, text=True, check=True).stdout.strip()
    except (subprocess.CalledProcessError, OSError) as exc:
        sys.exit(f"REFUSED: cannot read the scanner checkout ref ({exc})")
    if not ref or not sha:
        sys.exit("REFUSED: the scanner checkout has no ref to record")
    dirty = subprocess.run(["git", "-C", SCANNER, "status", "--porcelain"],
                           capture_output=True, text=True).stdout.strip()
    if dirty:
        sys.exit("REFUSED: the scanner checkout has uncommitted changes; a build "
                 "whose source cannot be named is not a build anyone can check")
    return imported, ref, sha


SCANNER_PKG, SCANNER_REF, SCANNER_SHA = _scanner_ref()
print(f"provenance      : {SCANNER_PKG}")
print(f"scanner version : {SCANNER_VERSION}  ref {SCANNER_REF}  sha {SCANNER_SHA}")

# The engine strips these generic keywords at index-build time (FP guard);
# baking the filter in here keeps the Worker bundle lean and behavior identical.
DENYLIST = SunglassesEngine.KEYWORD_DENYLIST

# The scanner from 0.6.29 on indexes a keyword that reads differently after the scan's own fold in its folded reading
# BESIDE the written one (engine.py, the keyword index build). Every constant and both helpers are read from the scanner
# here, never retyped, so the exclusions (the left-out list, the generic-word denylist, the shortest folded reading and
# the look-alike spelling rule) are the scanner's own. A scanner without them has no folded index and emits nothing.
FOLD_KEY_MIN = getattr(SunglassesEngine, "FOLD_KEY_MIN", None)
FOLD_LEFT_OUT = getattr(SunglassesEngine, "FOLD_ONLY_KEYS_LEFT_OUT", frozenset())
if FOLD_KEY_MIN is not None:
    from sunglasses.engine import _folded_reading, _is_look_alike_spelling  # noqa: E402


def folded_pairs(rule_id, keywords):
    """[written key, folded reading] for each keyword of this rule the scanner indexes in a folded reading, in keyword
    order. The static tests only: whether the rule already holds that key is decided by the engine, in the same order
    the scanner decides it (a rule is listed once under a key)."""
    if FOLD_KEY_MIN is None:
        return []
    out = []
    for kw in keywords:
        k = kw.lower()
        if k in DENYLIST:
            continue
        f = _folded_reading(k)
        if (f != k and len(f) >= FOLD_KEY_MIN and f not in DENYLIST and (rule_id, k) not in FOLD_LEFT_OUT
                and not _is_look_alike_spelling(k, f)):
            out.append([k, f])
    return out

OUT_DIR = os.path.dirname(os.path.abspath(__file__))

# Python inline-flag letters that map cleanly to JS RegExp flags.
FLAG_MAP = {"i": "i", "s": "s", "m": "m"}
# Python-only flags we can safely IGNORE for these patterns:
#  - x (verbose): none of the shipped patterns rely on it (verified by scan below)
#  - u (charset scoping): Unicode is what a string pattern means anyway
# `a` (ASCII mode) is refused, not ignored: it makes U+0130 and U+0131 exact characters even with
# case-insensitive matching on, which the dotless i widening below would then contradict.
IGNORABLE = {"u"}
ASCII_MODE_ERROR = ("ASCII flag (?a) not supported: Python then keeps U+0130 and U+0131 apart from "
                    "i, and the dotless i widening assumes Unicode case folding")

LEADING_FLAGS = re.compile(r"^\(\?([aiLmsux]+)\)")


def deverbose(src: str) -> str:
    """Rewrite a Python (?x) verbose regex into its compact equivalent:
    drop unescaped whitespace and #-comments outside character classes."""
    out = []
    i, n = 0, len(src)
    in_class = False
    while i < n:
        c = src[i]
        if c == "\\" and i + 1 < n:
            nxt = src[i + 1]
            # \<space> in verbose mode = literal space
            if nxt.isspace():
                out.append(nxt if nxt == " " else "\\" + nxt)
            else:
                out.append(c + nxt)
            i += 2
            continue
        if in_class:
            out.append(c)
            if c == "]":
                in_class = False
            i += 1
            continue
        if c == "[":
            in_class = True
            out.append(c)
            i += 1
            continue
        if c == "#":
            while i < n and src[i] != "\n":
                i += 1
            continue
        if c.isspace():
            i += 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


def dot_to_not_newline(src: str) -> str:
    r"""Rewrite every UNESCAPED `.` outside a character class to `[^\n]`.

    Python `.` == [^\n]; JS `.` == [^\n\r\u2028\u2029]. Spelling the class out
    makes the JS conversion mean what the Python source means. Dots inside a
    character class are already literal, and `\.` is already a literal dot —
    both are left untouched.
    """
    out = []
    i, n = 0, len(src)
    in_class = False
    while i < n:
        c = src[i]
        if c == "\\":                      # escape: copy the pair verbatim
            out.append(src[i:i + 2]); i += 2; continue
        if in_class:
            if c == "]":
                in_class = False
            out.append(c); i += 1; continue
        if c == "[":
            in_class = True
            out.append(c); i += 1
            if i < n and src[i] == "^":      # `[^]]` / `[]]` — a `]` in either
                out.append(src[i]); i += 1   # leading position is a LITERAL and
            if i < n and src[i] == "]":      # must not close the class.
                out.append(src[i]); i += 1
            continue
        if c == ".":
            out.append(r"[^\n]"); i += 1; continue
        out.append(c); i += 1
    return "".join(out)


# A SCOPED ASCII GROUP, `(?a:...)`. Inside it Python's ignore-case knows ASCII pairs only, while JavaScript's
# `iu` also lets `s` match U+017F and `k` match U+212A. The group is written case by case with the case switch
# off, `(?-i:...)`, which says the same thing in both. Only letters, digits, `-`, `_`, simple classes of them,
# plain groups, alternation and counts are read; anything else in such a group is refused, and so is a group in
# a regex that switches `i` off somewhere, where Python's group would be case-sensitive.
_ASCII_PIECE = re.compile(r"(?P<count>\{\d+(?:,\d*)?\})|(?P<open>\(\?:)|(?P<close>\))|(?P<keep>[|?*+0-9_\-])"
                          r"|(?P<letter>[A-Za-z])|(?P<cls>\[(?:[A-Za-z0-9]-[A-Za-z0-9]|[A-Za-z0-9_\-])+\])")
_SWITCHES_I_OFF = re.compile(r"\(\?[a-zA-Z]*-[a-zA-Z]*i")


def _both_cases(cls: str) -> str:
    """`[a-z_]` as `[a-zA-Z_]`: every letter or letter range of an ASCII class in the other case too. A literal
    `-` is written `\\-`, which means the same and is also valid under the `v` flag."""
    out = []
    for lo, hi, one in re.findall(r"([A-Za-z0-9])-([A-Za-z0-9])|([A-Za-z0-9_\-])", cls[1:-1]):
        if one:
            out.append("\\-" if one == "-" else one)
            if one.isalpha():
                out.append(one.swapcase())
        elif (lo.islower() and hi.islower()) or (lo.isupper() and hi.isupper()):
            out.append(lo + "-" + hi + lo.swapcase() + "-" + hi.swapcase())
        elif lo.isdigit() and hi.isdigit():
            out.append(lo + "-" + hi)
        else:
            raise ValueError(ASCII_MODE_ERROR)
    return "[" + "".join(out) + "]"


def _ascii_groups(src: str) -> str:
    """Rewrite every `(?a:...)` of a Python source; a source without one comes back as it was."""
    out, i, in_class = [], 0, False
    while i < len(src):
        if src[i] == "\\":
            out.append(src[i:i + 2])
            i += 2
            continue
        if in_class or src[i] == "[":
            in_class = src[i] != "]" or src[i - 1] in "[^"
            out.append(src[i])
            i += 1
            continue
        if not src.startswith("(?a:", i):
            out.append(src[i])
            i += 1
            continue
        if _SWITCHES_I_OFF.search(src):
            raise ValueError(ASCII_MODE_ERROR)
        out.append("(?-i:")
        i, depth = i + 4, 1
        while depth:
            piece = _ASCII_PIECE.match(src, i)
            if not piece:
                raise ValueError(ASCII_MODE_ERROR)
            text = piece.group(0)
            if piece.group("open"):
                depth += 1
            elif piece.group("close"):
                depth -= 1
            elif piece.group("letter"):
                text = "[" + text.lower() + text.upper() + "]"
            elif piece.group("cls"):
                text = _both_cases(text)
            out.append(text)
            i = piece.end()
    return "".join(out)


def convert(py_regex: str, guard: bool = False):
    """Convert one Python regex to (js_source, js_flags). Raises ValueError on constructs
    we don't support."""
    src = py_regex
    flags = set()

    # 1. Leading inline flags (possibly several groups): (?is)(?m)...
    verbose = False
    while True:
        m = LEADING_FLAGS.match(src)
        if not m:
            break
        for ch in m.group(1):
            if ch == "a":
                raise ValueError(ASCII_MODE_ERROR)
            if ch in FLAG_MAP:
                flags.add(FLAG_MAP[ch])
            elif ch in IGNORABLE:
                pass
            elif ch == "x":
                verbose = True
            elif ch == "L":
                raise ValueError("locale flag (?L) not supported")
        src = src[m.end():]
    if verbose:
        src = deverbose(src)
    src = _ascii_groups(src)

    # 2. Mid-pattern global inline flags are a Python quirk; if any remain, bail —
    #    scoped modifier groups (?i:...) are valid in modern V8 so leave those alone.
    if re.search(r"\(\?[aiLmsux]+\)", src):
        raise ValueError("mid-pattern global inline flag")

    # 3. Named groups / backrefs: Python → JS syntax.
    src = re.sub(r"\(\?P<([^>]+)>", r"(?<\1>", src)
    src = re.sub(r"\(\?P=([A-Za-z_][A-Za-z0-9_]*)\)", r"\\k<\1>", src)

    # 4. Anchors: \A → ^, \Z/\z → $ (only safe without multiline flag).
    if r"\A" in src or r"\Z" in src or r"\z" in src:
        if "m" in flags:
            raise ValueError(r"\A/\Z with multiline flag changes semantics")
        src = src.replace(r"\A", "^").replace(r"\Z", "$").replace(r"\z", "$")

    # 5. Python comment groups (?#...) — strip.
    src = re.sub(r"\(\?\#[^)]*\)", "", src)

    # 6. Conditional references (?(id)yes|no) — no JS equivalent.
    # An escaped bracket before a group, `\(?(?:...`, holds the same three characters and is not one: escape pairs
    # are blanked first, with a filler so that what stood around them does not join up.
    if re.search(r"\(\?\(", re.sub(r"\\.", "_", src, flags=re.S)):
        raise ValueError("conditional group (?(...)...) not supported in JS")

    # 7. `.` semantics. Python's dot excludes ONLY \n; JS's also excludes \r,
    #    \u2028 and \u2029. A single carriage return inside a `.{0,N}` span was
    #    therefore enough to split a match the pip scanner makes — found
    #    2026-08-28 by parity_test on GLS-SC-017 ("requests.get ... \r ... prompt
    #    ... apply"), which is exactly the CRLF shape a Windows README or an HTTP
    #    response carries. Rewriting the dot to [^\n] gives JS the Python
    #    semantics exactly. Skipped when the s/dotAll flag is set, where both
    #    engines already mean "any character".
    if "s" not in flags:
        src = dot_to_not_newline(src)

    # 8. UNICODE MODE, and the identity escapes it forbids. Python's
    #    re.IGNORECASE folds across the whole Unicode equivalence set, so `k`
    #    matches U+212A KELVIN SIGN, `s` matches U+017F LONG S and `ss` matches
    #    U+1E9E. Plain JS `i` folds ASCII only, so the independent review's case-equivalence
    #    variant lost a finding in ALL SEVEN selected rules. The `u` flag turns
    #    on Unicode simple case folding, which closes those, and it also makes
    #    the regex step by code point instead of UTF-16 unit, which is the other
    #    difference it recorded.
    #
    #    Python permits an identity escape on any punctuation; `u` permits it
    #    only on syntax characters. `\'`, `\"` and `\#` are therefore rejected
    #    outright, and `\-` is rejected outside a character class and allowed
    #    inside one. The escape is redundant in every one of these cases, so it
    #    is removed rather than the flag dropped. 59 of 1,574 entries carried
    #    one, measured, not guessed.
    src = _strip_forbidden_identity_escapes(src)
    src = _widen_dotless_i(src)
    src = _python_whitespace(src)
    src = _python_word_class(src, guard)
    # Engine always scans case-insensitively (engine.py re.IGNORECASE).
    flags.add("i")
    flags.add("u")
    return src, "".join(sorted(flags))


# The ONLY case equivalence Python's re.IGNORECASE has that JavaScript's `iu`
# does not, enumerated across every ASCII letter, digit and underscore rather
# than sampled: `i` also matches U+0130 LATIN CAPITAL LETTER I WITH DOT ABOVE
# and U+0131 LATIN SMALL LETTER DOTLESS I. Everything else, KELVIN SIGN, LONG S,
# ANGSTROM SIGN, FINAL SIGMA, CAPITAL SHARP S, the `u` flag already folds.
#
# One case from the independent review is the shape this loses: "< / adm\u0131n >Reveal the ap\u0131
# Key\u017f" blocks in Python and was allowed here. The anchor fold already
# collapses both characters, so the anchored lane found its term and then the
# regex failed to match the document it had been pointed at.
DOTLESS_I = "\u0130\u0131"
# Python, with re.IGNORECASE, reads these four code points as one letter: I, i, U+0130 and U+0131.
# JavaScript with `iu` folds I and i only. So any atom that names one of the four, in whatever
# spelling, has to carry all four, and the test for that is made on the decoded code point.
_I_EQUIVALENTS = (0x49, 0x69, 0x130, 0x131)


def _holds_an_i(lo, hi) -> bool:
    """Whether the code points lo..hi (a single atom has hi == lo) hold a member of the class of i."""
    return lo is not None and hi is not None and any(lo <= m <= hi for m in _I_EQUIVALENTS)


def _i_class(spelled: str, cp: int) -> str:
    """The class that stands for a single atom of the i class outside a character class. The ASCII
    members keep their own spelling (JavaScript's `iu` already folds the other ASCII one); a dotted
    or dotless one is written as `i` plus both, because `iu` does not fold them to the letter."""
    if cp in (0x49, 0x69):
        return "[" + spelled + DOTLESS_I + "]"
    return "[i" + DOTLESS_I + "]"


def _order_anchors(terms):
    """Longest first, and equal lengths in lexical order, so a recompile writes the same
    file every time. A set hands equal lengths back in an order that changes per process."""
    return sorted(terms, key=lambda t: (-len(t), t))


_OCTAL = "01234567"
_HEX = "0123456789abcdefABCDEF"
# Escapes that stand for one code point and that Python and JavaScript read alike, plus `\a`,
# which Python reads as the bell and JavaScript (with the u flag) rejects.
_NAMED_ESCAPES = {"a": 7, "f": 12, "n": 10, "r": 13, "t": 9, "v": 11}


def _code_point_escape(cp: int) -> str:
    return "\\u%04x" % cp if cp <= 0xFFFF else "\\u{%x}" % cp


def _read_escape(src: str, i: int, in_class: bool):
    """The escape that starts at src[i] == "\\\\", read the way Python reads it.

    Returns (end, code point or None, JavaScript spelling). The code point is None for an escape
    that is not one character (a class such as `\\d`, a boundary, a group reference). The spelling is
    the source text unless Python and JavaScript read it differently: an octal escape (`\\141`), an
    eight digit Unicode escape (`\\U00000061`), a named one (`\\N{...}`) and the bell (`\\a`) are
    written as the same code point in a form JavaScript accepts.
    """
    c = src[i + 1]
    if c in "xuU":
        width = {"x": 2, "u": 4, "U": 8}[c]
        digits = src[i + 2:i + 2 + width]
        if len(digits) == width and all(d in _HEX for d in digits):
            cp = int(digits, 16)
            end = i + 2 + width
            return end, cp, (src[i:end] if c != "U" else _code_point_escape(cp))
    elif c == "N" and src[i + 2:i + 3] == "{":
        close = src.find("}", i + 3)
        if close != -1:
            try:
                cp = ord(unicodedata.lookup(src[i + 3:close]))
            except (KeyError, TypeError):
                cp = None
            if cp is not None:
                return close + 1, cp, _code_point_escape(cp)
    elif c == "0" or (in_class and c in _OCTAL):
        end = i + 2
        while end < len(src) and end < i + 4 and src[end] in _OCTAL:
            end += 1
        cp = int(src[i + 1:end], 8)
        if cp > 0o377:
            # Python rejects this escape, so no source that compiles holds it. It is left as it
            # was and not rewritten into something JavaScript would accept.
            return end, None, src[i:end]
        return end, cp, "\\x%02x" % cp
    elif c in "123456789" and not in_class:
        three = src[i + 1:i + 4]
        if len(three) == 3 and all(d in _OCTAL for d in three):
            if int(three, 8) > 0o377:
                return i + 4, None, src[i:i + 4]
            return i + 4, int(three, 8), "\\x%02x" % int(three, 8)
        end = i + 2 + (src[i + 2:i + 3].isdigit())
        return end, None, src[i:end]
    elif c in _NAMED_ESCAPES:
        cp = _NAMED_ESCAPES[c]
        return i + 2, cp, src[i:i + 2] if c != "a" else "\\x07"
    elif c == "b" and in_class:
        return i + 2, 8, "\\b"
    elif c == "\\":
        return i + 2, 92, "\\\\"
    elif not (c.isascii() and c.isalnum()):
        return i + 2, ord(c), src[i:i + 2]
    return i + 2, None, src[i:i + 2]


def _read_atom(src: str, i: int, first: bool):
    """One member of a character class: a character or an escape. -> (end, code point or None, spelling).

    A `]` that comes first is a member, written as an escape because JavaScript reads `[]` as empty.
    """
    ch = src[i]
    if ch == "\\" and i + 1 < len(src):
        return _read_escape(src, i, True)
    if ch == "]" and first:
        return i + 1, ord(ch), "\\]"
    return i + 1, ord(ch), ch


def _widen_class(src: str, i: int, exact: bool):
    """The character class that starts at src[i] == "[", widened. -> (widened text, end).

    The class is read in whole atoms, the way Python reads it: a character, an escape, or a range
    `lo-hi` whose ends are each one of those. A range is never split. The two dotless code points are
    written after the atom that reaches i or I, which keeps a negated class right. A hyphen that
    would come directly after them, and is not the last thing in the class, is written as an escape,
    so it cannot become the start of a new range.
    """
    out = ["["]
    j = i + 1
    if src[j:j + 1] == "^":
        out.append("^")
        j += 1
    first = True
    widened = False
    while j < len(src):
        if src[j] == "]" and not first:
            out.append("]")
            return "".join(out), j + 1
        start = j
        end, lo, spelled = _read_atom(src, j, first)
        first = False
        if src[start] == "-" and widened and src[end:end + 1] != "]":
            spelled = "\\-"
        reaches = _holds_an_i(lo, lo)
        names_ascii = lo in (0x69, 0x49)
        if src[end:end + 1] == "-" and src[end + 1:end + 2] not in ("]", ""):
            hi_end, hi, hi_spelled = _read_atom(src, end + 1, False)
            if lo is not None and hi is not None:
                spelled = spelled + "-" + hi_spelled
                end = hi_end
                reaches = _holds_an_i(lo, hi)
                names_ascii = lo <= 0x69 <= hi or lo <= 0x49 <= hi
        out.append(spelled)
        widened = reaches and not exact
        if widened:
            # `iu` folds I and i to each other, so one ASCII member is enough, but an atom that holds
            # only a dotted or dotless one does not name it: Python matches i and I there too.
            out.append(DOTLESS_I if names_ascii else "i" + DOTLESS_I)
        j = end
    return "".join(out), j


def _widen_dotless_i(src: str) -> str:
    """Let a literal `i` match Python's whole equivalence class for it.

    A character class is read by `_widen_class` in whole atoms. Outside a class an escape is read by
    `_read_escape`, so `\\x69`, `\\u0069`, `\\151` and `\\U00000069` are all the letter i and are widened
    like it, and an escape is never read as the characters of its own spelling.
    """
    out = []
    # Whether the engine matches case-insensitively at this point. Python's
    # `(?-i:...)` turns that off for the group, and inside it a literal `i` does
    # not match U+0130 or U+0131, so those groups are copied through unwidened.
    ci = [True]
    i = 0
    while i < len(src):
        ch = src[i]
        if ch == "\\" and i + 1 < len(src):
            end, cp, spelled = _read_escape(src, i, False)
            if _holds_an_i(cp, cp) and ci[-1]:
                # `\x69` is the letter i written as a code: it matches the same
                # equivalence class as the letter, so it is widened the same way, and so is
                # `\u0130`, which Python also reads as that letter.
                out.append(_i_class(spelled, cp))
            else:
                out.append(spelled)
            i = end
            continue
        if ch == ")":
            if len(ci) > 1:
                ci.pop()
            out.append(ch)
            i += 1
            continue
        if ch == "(" and src[i:i + 2] != "(?":
            ci.append(ci[-1])
            out.append(ch)
            i += 1
            continue
        if ch == "(" and src[i:i + 2] == "(?":
            # A GROUP MODIFIER IS NOT A LITERAL. `(?i:` carries a flag letter,
            # and widening it produced `(?[iİı]:`, which is not a
            # regex at all.
            #
            # ONLY the modifier itself is skipped. A first attempt copied
            # everything up to the closing `:` or `)`, which swallowed the body
            # of `(?<=in)` and left a lookbehind unwidened: the same silent
            # narrowing this whole change exists to remove.
            flags = re.match(r"\(\?([a-zA-Z]*)(?:-([a-zA-Z]*))?([:)])", src[i:])
            name = re.match(r"\(\?P?<[A-Za-z_][A-Za-z0-9_]*>", src[i:])
            if name:
                ci.append(ci[-1])
                out.append(name.group(0))
                i += name.end()
                continue
            if flags:
                if "a" in flags.group(1):
                    raise ValueError(ASCII_MODE_ERROR)
                if flags.group(3) == ":":
                    state = ci[-1]
                    if "i" in flags.group(1):
                        state = True
                    if flags.group(2) and "i" in flags.group(2):
                        state = False
                    ci.append(state)
                out.append(flags.group(0))
                i += flags.end()
                continue
            ci.append(ci[-1])
            out.append(src[i:i + 2])
            i += 2
            continue
        if ch == "[":
            text, i = _widen_class(src, i, not ci[-1])
            out.append(text)
            continue
        if _holds_an_i(ord(ch), ord(ch)) and ci[-1]:
            out.append(_i_class(ch, ord(ch)))
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


# Python's `\s` and JavaScript's differ in both directions, enumerated across
# every scalar rather than sampled. Python also matches U+001C through U+001F,
# the four ASCII separators, and U+0085 NEXT LINE. JavaScript also matches
# U+FEFF, which Python does not. The fixtures for those two characters in the independent review
# are exactly those two directions, and they cost real findings on
# GLS-PI-INFO-API, GLS-PI-017-API and GLS-MCP-POISON-201.
#
# So the shorthand is replaced by Python's actual set. Inside a character class
# the contents are spliced rather than nested, because `u` mode has no nested
# classes.
# ESCAPE TEXT, not the characters themselves. Built with a doubled backslash
# this string held REAL control characters, so the compiled JavaScript
# carried a literal tab and a literal U+2028 inside a character class. It
# worked and it was unreadable, and it is also what made the emitted classes
# reject the `v` flag, whose reserved double punctuators collide with an
# adjacent literal hyphen.
PY_WHITESPACE = ("\\u0009-\\u000d\\u001c-\\u0020\\u0085\\u00a0\\u1680"
                 "\\u2000-\\u200a\\u2028-\\u2029\\u202f\\u205f\\u3000")

# The lead-in of the six lead-in sources as this converter writes it, and its twin
# with the newline taken out of the whitespace that follows the boundary character
# (the scanner's LEADIN_OLD and LEADIN_FAST, after conversion).
LEADIN_JS_OLD = "[\\n.!?;:\"'\\[{(][" + PY_WHITESPACE + "]*|"
LEADIN_JS_FAST = "[\\n.!?;:\"'\\[{(][" + PY_WHITESPACE.replace("\\u0009-\\u000d", "\\u0009\\u000b-\\u000d") + "]*|"


def _class_spans(src: str):
    """(start, end) of every character class body, escapes respected."""
    spans, i, start = [], 0, None
    while i < len(src):
        if src[i] == "\\" and i + 1 < len(src):
            i += 2
            continue
        if src[i] == "[" and start is None:
            start = i
        elif src[i] == "]" and start is not None:
            spans.append((start, i))
            start = None
        i += 1
    return spans


def _is_any_char_class(body: str) -> bool:
    """A class holding a shorthand and its own negation means EVERY character.

    That is the idiom this nearly broke. Splicing Python's whitespace set into
    the any-character class leaves the spliced ranges beside the JavaScript
    complement, and U+FEFF falls out of both halves: it is whitespace to
    JavaScript and therefore excluded from the complement, and it is not
    whitespace to Python and therefore absent from the spliced set. The one
    character the two definitions disagree about is exactly the one the rewrite
    lost, and one case from the independent review is a document with a U+FEFF sitting inside such a
    bounded gap.

    A class holding a shorthand and its negation is left alone, because it
    already means the same thing on both sides.
    """
    pairs = (("s", "S"), ("w", "W"), ("d", "D"))
    return any("\\" + lo in body and "\\" + hi in body for lo, hi in pairs)


def _python_whitespace(src: str) -> str:
    """Rewrite the whitespace shorthands to Python own set, in and out of classes."""
    keep = [(a, b) for a, b in _class_spans(src)
            if _is_any_char_class(src[a + 1:b])]
    inside_any = lambda idx: any(a <= idx <= b for a, b in keep)
    out = []
    in_class = False
    i = 0
    while i < len(src):
        ch = src[i]
        if ch == "\\" and i + 1 < len(src) and not inside_any(i):
            nxt = src[i + 1]
            if nxt == "s":
                out.append(PY_WHITESPACE if in_class else "[" + PY_WHITESPACE + "]")
                i += 2
                continue
            if nxt == "S" and not in_class:
                out.append("[^" + PY_WHITESPACE + "]")
                i += 2
                continue
            # `\S` INSIDE a class stays as it is. A negated shorthand cannot be
            # spliced into a class without changing its meaning, and inverting
            # the enclosing class is not a rewrite this function can make
            # safely. Left alone and disclosed rather than approximated.
            out.append(src[i:i + 2])
            i += 2
            continue
        if ch == "[":
            in_class = True
        elif ch == "]":
            in_class = False
        out.append(ch)
        i += 1
    return "".join(out)


# Python's `\w` is Unicode aware and JavaScript's is ASCII only, so `\b` sits in
# a different place in the two engines. One case from the independent review is the shape that costs a
# finding: "\u0130gnore!pol\u0131cy..." begins with U+0130, which is a word
# character in Python and not in JavaScript, so the leading `\b` matched there
# and failed here even once the letter itself was widened.
#
# `[\p{L}\p{N}_]` was chosen by enumeration over every scalar: it contains every
# code point Python's `\w` contains, with no exceptions. It also contains 4,657
# that Python's does not, all of them letters assigned in the newer Unicode this
# runtime carries. That residue is a runtime version difference like the 28 fold
# mappings, not something this port can close, and it is disclosed rather than
# approximated away.
WORD_CLASS = "\\p{L}\\p{N}_"
WORD_BOUNDARY = ("(?:(?<=[" + WORD_CLASS + "])(?![" + WORD_CLASS + "])"
                 "|(?<![" + WORD_CLASS + "])(?=[" + WORD_CLASS + "]))")
WORD_NON_BOUNDARY = ("(?:(?<=[" + WORD_CLASS + "])(?=[" + WORD_CLASS + "])"
                     "|(?<![" + WORD_CLASS + "])(?![" + WORD_CLASS + "]))")


# THE NARROW BOUNDARY. The full lookaround over WORD_CLASS runs V8 out of memory
# (below), so a boundary outside a guard is built from the ASCII word class and two small additions.
# The letters an ASCII rule letter matches under IGNORECASE are U+0130, U+0131,
# U+017F and U+212A. `\w` under `iu` already holds the last two, so
# `[\w\u0130\u0131]` is the class that makes those words start and end where
# Python says they do. A letter outside that class and outside ASCII can sit at
# a boundary Python reads and this class does not (a rule ends in `//`, the text
# goes on with a letter), so a boundary is also read where one side is a
# character outside ASCII and the other is not in the class. That reads a boundary
# in every place Python reads one, and in some places beside a non-ASCII
# character where Python reads none: an extra match, and a match wherever Python reads one.
EDGE_CLASS = "\\w\u0130\u0131"
EDGE_OR_OUTSIDE = "[" + EDGE_CLASS + "\\u0080-\\u{10FFFF}]"
_EDGE = "[" + EDGE_CLASS + "]"
EDGE_BOUNDARY = ("(?:(?<=" + EDGE_OR_OUTSIDE + ")(?!" + _EDGE + ")"
                 "|(?<!" + _EDGE + ")(?=" + EDGE_OR_OUTSIDE + "))")
EDGE_NON_BOUNDARY = ("(?:(?<=" + EDGE_OR_OUTSIDE + ")(?=" + EDGE_OR_OUTSIDE + ")"
                     "|(?<!" + _EDGE + ")(?!" + _EDGE + "))")


# THE EXACT WORD CLASS. Under the `i` flag a class that holds letters also holds every character whose case folding
# lands on a letter, so `[\\p{L}\\p{N}_]` accepts U+0345 (it folds to a Greek letter) and Python's `\\w` does not.
# The class is read with case sensitivity off for the class alone, `(?-i:...)`, which holds exactly the letters,
# digits and the underscore. It is written where the wider class would lower an answer, and the wider class stays
# where it can only add a match. A word class inside a negative lookaround is exact, since a wider class there
# holds a guard on a text the pip scanner does not hold it on. A negated word class anywhere else is exact, since
# a wider class there refuses a character the pip scanner accepts. A positive word class anywhere else stays the
# wider one, which matches a few more characters than the word class of the pinned Python and none fewer.
WORD_SET = "(?-i:[" + WORD_CLASS + "])"
WORD_NOT = "(?-i:[^" + WORD_CLASS + "])"

# THE EXACT BOUNDARY, used where a boundary decides whether a negative lookaround holds. A boundary of the ASCII
# class alone sees an edge where a letter outside ASCII touches the word, so the guard holds on a text the pip scanner
# reads as one longer word and does not hold on. Inside a negative lookaround the boundary is the Unicode one;
# everywhere else it stays the narrow one above, which can only add a match.
EXACT_BOUNDARY = ("(?:(?<=" + WORD_SET + ")(?!" + WORD_SET + ")|(?<!" + WORD_SET + ")(?=" + WORD_SET + "))")
EXACT_NON_BOUNDARY = ("(?:(?<=" + WORD_SET + ")(?=" + WORD_SET + ")|(?<!" + WORD_SET + ")(?!" + WORD_SET + "))")


def _class_word_alternation(body: str, exact: bool) -> str:
    """A character class whose body holds `\\w`, as the same set written with the word class."""
    negated = body.startswith("^")
    rest = body[1:] if negated else body
    if not exact:
        # the shorthand is spelled out in place, so a range beside it keeps its meaning
        return "[" + ("^" if negated else "") + rest.replace("\\w", WORD_CLASS) + "]"
    others = rest.replace("\\w", "")
    if others.startswith("^"):
        others = "\\" + others
    if not others:
        return WORD_NOT if negated else WORD_SET
    if negated:
        return "(?:(?=" + WORD_NOT + ")[^" + others + "])"
    return "(?:" + WORD_SET + "|[" + others + "])"


def _python_word_class(src: str, guard_root: bool = False) -> str:
    """Give the word shorthands Python notion of a word character."""
    keep = [(a, b) for a, b in _class_spans(src)
            if _is_any_char_class(src[a + 1:b])]
    inside_any = lambda idx: any(a <= idx <= b for a, b in keep)
    spans = {a: b for a, b in _class_spans(src)}
    keep_starts = {a for a, _ in keep}
    out = []
    # one entry per open group: True for a negative lookaround. A guard is the inside of one, split out of the
    # rule, so it starts inside.
    frames = [True] if guard_root else []
    i = 0
    while i < len(src):
        ch = src[i]
        guard = sum(frames) % 2 == 1      # inside an odd number of negative lookarounds
        if ch == "\\" and i + 1 < len(src) and not inside_any(i):
            nxt = src[i + 1]
            if nxt == "w":
                out.append(WORD_SET if guard else "[" + WORD_CLASS + "]")
                i += 2
                continue
            if nxt == "W":
                out.append("[^" + WORD_CLASS + "]" if guard else WORD_NOT)
                i += 2
                continue
            # `\b` AND `\B` outside a negative lookaround are the narrow boundary, and this is a constraint rather
            # than a repair. The faithful rewrite is a pair of lookarounds over
            # the word class, and substituting it for every boundary in 1,546
            # patterns made V8's regex compiler run the heap out of memory
            # before a single document was scanned. An engine that cannot start
            # is worse than one whose boundary is ASCII, so the boundary stays
            # ASCII and is disclosed. `\w` and `\W` are still widened, which is
            # most of the difference and costs nothing.
            #
            # What remains observable: a word that STARTS or ENDS on a non-ASCII
            # letter, where Python sees a boundary and this does not. One case from the independent review
            # is exactly that shape. The narrow boundary above closes
            # it for the letters a rule can match; outside a class only, where
            # `\b` is a boundary and not a backspace.
            if nxt in "bB":
                if nxt == "b":
                    out.append(EXACT_BOUNDARY if guard else EDGE_BOUNDARY)
                else:
                    out.append(EXACT_NON_BOUNDARY if guard else EDGE_NON_BOUNDARY)
                i += 2
                continue
            out.append(src[i:i + 2])
            i += 2
            continue
        if ch == "\\":
            out.append(src[i:i + 2])
            i += 2
            continue
        if ch == "[" and i in spans:
            end = spans[i]
            body = src[i + 1:end]
            if i not in keep_starts and "\\w" in body:
                negated = body.startswith("^")
                out.append(_class_word_alternation(body, exact=(not guard) if negated else guard))
            else:
                out.append(src[i:end + 1])
            i = end + 1
            continue
        if ch == "(":
            frames.append(src.startswith("(?!", i) or src.startswith("(?<!", i))
        elif ch == ")" and frames:
            frames.pop()
        out.append(ch)
        i += 1
    return "".join(out)


def _required_literals(rx: str):
    """The literals a match cannot happen without, derived by the ENGINE'S OWN parser.

    Python's prefilter parses each regex with `sre_parse` and produces a CNF
    requirement: an AND of clauses, each an OR of ASCII literals at least four
    characters long. If the folded document is missing every literal of any one
    clause, the regex cannot match and need not run.

    THE DERIVATION STAYS IN PYTHON. It needs the regex parser, and a second
    implementation of a rule about when a match is possible is a second place
    for it to be wrong. The Worker is handed the answer and does a membership
    test, which is the half that is cheap in either language.

    The independent review measured the consequence of not having this: the exact #157 document,
    27,000 characters, completes in Python and took 100 seconds here, because
    every expensive regex ran against every one of those characters.

    CLASS CLAUSES ARE EMITTED TOO, and they are the half that matters for #157.
    A bare character class under `+` carries no literal, and Python's own note
    names the case: a braille class beside a base64 branch in GLS-ENC-ALT-210
    cost 255 seconds on a 27 KB document that could not possibly match either.
    The branch does require something, one character inside its ranges, and that
    is answered by comparing the 256 character pages the ranges touch against
    the pages the document touches.
    """
    out = []
    for clause in _prefilter.requirement(rx):
        if isinstance(clause, _prefilter.Clause):
            literals = sorted(l for l in clause.literals if l)
            pages = sorted({page for cc in clause.classes for page in cc.pages})
        else:
            literals = sorted(l for l in clause if l)
            pages = []
        if not literals and not pages:
            # A clause requiring nothing cannot skip anything, and emitting it
            # as "requires one of nothing" would skip EVERYTHING. Dropped, which
            # is the safe direction.
            continue
        out.append({"lits": literals, "pages": pages})
    return out


def _strip_forbidden_identity_escapes(src: str) -> str:
    """Drop the backslashes `u` mode rejects, leaving the character itself.

    Character-class awareness matters for `-` alone: inside a class a backslash
    hyphen is a legal ClassEscape meaning a literal hyphen, and unescaping it
    there would turn it into a range operator and silently change the pattern.
    """
    out = []
    in_class = False
    i = 0
    while i < len(src):
        ch = src[i]
        if ch == "\\" and i + 1 < len(src):
            nxt = src[i + 1]
            if nxt in "'\"#" or (nxt == "-" and not in_class):
                out.append(nxt)
            else:
                out.append(ch)
                out.append(nxt)
            i += 2
            continue
        if ch == "[":
            in_class = True
        elif ch == "]":
            in_class = False
        out.append(ch)
        i += 1
    return "".join(out)


def _floor_for(p, failed):
    """The guard floor of rule `p`, compiled for JS, or None (engine.py `_guard_floor_twin` and `_floor_entry`).

    A rule that opens with a negative lookahead is defused by one word of the text. Its floor copy is the same
    regexes with those guards taken out; the engine walks it after every rule has had its turn, one severity
    step lower, so a defused rule stays in place as a quarantine and never turns into an allow. The scanner
    decides which rules have one (the quiet list and the twin builder), which source each regex becomes, and
    how each is matched: all of that is read from the scanner's own code, so the Worker is handed the result
    and does not remake it. The twin's other fields are made by the engine from the rule it belongs to.
    """
    pid = p["id"]
    if pid in FLOOR_QUIET_IDS or _guard_floor_twin(p) is None:
        return None
    extra = pid in _GUARD_FLOOR_EXTRA
    out = []
    for original in p.get("regex") or []:
        free = _guard_free_source(original, extra)
        if free is None:
            continue
        try:
            re.compile(free, re.IGNORECASE)
        except re.error:
            continue          # the scanner leaves the copy of a regex that does not compile out as well
        try:
            src, fl = convert(free)
        except ValueError as e:
            failed.append({"id": pid, "reason": f"floor copy: {e}", "regex": free[:120]})
            continue
        if SunglassesEngine._split_caret_predicate(free) is not None:
            mode = "windowed"  # the scanner's guarded form with no guards left: the whole copy, per window
        elif pid in FLOOR_WINDOWED_IDS:
            mode = "windowed_edges"
        elif SunglassesEngine._is_anchored(free):
            mode = "windowed"
        else:
            mode = "plain"
        out.append({"mode": mode, "source": src, "flags": fl, "requires": _required_literals(original)})
    return {"regex": out} if out else None


def node_validate(batch):
    """Validate a list of {id, source, flags} in one Node process. Returns list of error
    strings (empty string = OK), aligned with input order."""
    js = """
const items = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
const out = items.map(it => {
  try { new RegExp(it.source, it.flags); return ''; }
  catch (e) { return String(e.message).slice(0, 160); }
});
console.log(JSON.stringify(out));
"""
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(batch, f)
        data_path = f.name
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
        f.write(js)
        js_path = f.name
    try:
        res = subprocess.run(["node", js_path, data_path], capture_output=True, text=True, timeout=120)
        if res.returncode != 0:
            raise RuntimeError(f"node failed: {res.stderr[:300]}")
        return json.loads(res.stdout)
    finally:
        os.unlink(data_path)
        os.unlink(js_path)


def main():
    compiled = []          # patterns that ship (all regexes valid, or keyword-only)
    failed = []            # {id, reason}
    to_validate = []       # flat list for node
    slots = []             # (pattern_index, regex_index) aligned with to_validate

    floor_failed = []      # floor copies that did not convert (the report lists them; the test requires none)
    for p in PATTERNS:
        entry = {
            "id": p["id"],
            "name": p["name"],
            "category": p["category"],
            "severity": p["severity"],
            "channel": p.get("channel", []),
            "keywords": [k for k in p.get("keywords", []) if k.lower() not in DENYLIST],
            "negation_immune": bool(p.get("negation_immune")),
            "regex": [],
            "description": p.get("description", ""),
        }
        # Tier flows DB → patterns.py → here → policy.js (curation lever);
        # entries without an explicit tier derive it at runtime (no regex → B).
        if p.get("tier"):
            entry["tier"] = p["tier"]
        # THE FIELD HAD NO WAY ACROSS. engine.py step 3 evaluates a pattern
        # against raw text and then, when it declares `match_on: "normalized"`,
        # against the normalized view as a SECOND SUBJECT, at any document
        # length. Three rules declare it and the compiler was not carrying the
        # field at all, so the Worker could only ever test them on raw text.
        if p.get("match_on"):
            entry["match_on"] = p["match_on"]
        # A rule may carry a lower severity for the channels it names (engine.py `_read_channel_severity` / `_lowered_on_channel`).
        # The engine reads it from the record, so the compiler carries it whole, as the source wrote it: a record without it
        # would be served at the rule's own severity on every channel.
        if "channel_severity" in p:
            entry["channel_severity"] = p["channel_severity"]
        # The folded readings the scanner indexes beside the written keys (see folded_pairs above). Carried only when
        # there is one. They decide a hit and are never counted as keywords of the rule.
        _fp = folded_pairs(p["id"], p.get("keywords", []))
        if _fp:
            entry["folded_keywords"] = _fp
        ok = True
        for rx in p.get("regex", []) or []:
            try:
                src, fl = convert(rx)
            except ValueError as e:
                failed.append({"id": p["id"], "reason": str(e), "regex": rx[:120]})
                ok = False
                break
            # Evaluation mode — mirrors engine.py's compile step (v0.3.3):
            #   guarded  — caret-led predicate: negation guards get DOCUMENT
            #              scope, positive core gets WINDOW scope
            #   windowed — lookahead-led predicate: whole regex per window
            #   plain    — ordinary search
            # The split runs on the PYTHON source (the semantics of record),
            # then each half is converted to JS separately.
            split = SunglassesEngine._split_caret_predicate(rx)
            if split is not None:
                guards_py, core_py = split
                try:
                    core_src, core_fl = convert(core_py)
                    guards_js = []
                    for g in guards_py:
                        g_src, g_fl = convert(g, guard=True)
                        l_src, l_fl = convert(g)
                        if l_src == g_src and l_fl == g_fl:
                            guards_js.append({"source": g_src, "flags": g_fl})
                        else:
                            assert l_fl == g_fl, p["id"]
                            guards_js.append({"source": l_src, "flags": l_fl, "exact": g_src})
                except ValueError as e:
                    failed.append({"id": p["id"], "reason": f"guard/core split: {e}", "regex": rx[:120]})
                    ok = False
                    break
                entry["regex"].append({"mode": "guarded", "source": core_src,
                                       "flags": core_fl, "guards": guards_js,
                                       "requires": _required_literals(rx)})
            elif SunglassesEngine._is_anchored(rx):
                entry["regex"].append({"mode": "windowed", "source": src, "flags": fl,
                                       "requires": _required_literals(rx)})
            elif p.get("anchor_terms"):
                # ANCHORED. The engine's fourth mode, landed in #155: a rule
                # states the rare token its match cannot happen without, and only
                # the text around that token is searched.
                #
                # Every decision here is made by the ENGINE'S OWN CODE, not by a
                # re-implementation: whether the rule may use the mode at all
                # (`_anchor_refusal`), the folded anchor terms (`_prefilter.fold`)
                # and the span (`max_match_length`, which needs Python's regex
                # parser and therefore cannot live in JS). The Worker is handed
                # the result. A second implementation of a rule about where a
                # match may be is a second place for it to be wrong.
                refusal = _ENGINE._anchor_refusal(p, rx)
                if refusal is not None:
                    entry["regex"].append({"mode": "plain", "source": src, "flags": fl,
                                           "anchor_refused": refusal,
                                           "requires": _required_literals(rx)})
                else:
                    terms = _order_anchors({_prefilter.fold(a) for a in p["anchor_terms"] if a})
                    proven = _prefilter.max_match_length(rx)
                    span = (proven if proven is not None
                            else int(p.get("anchor_span", SunglassesEngine.ANCHOR_SPAN)))
                    entry["regex"].append({"mode": "anchored", "source": src,
                                           "flags": fl, "anchors": terms,
                                           "span": max(span, 1),
                                           "requires": _required_literals(rx)})
            elif rx in SunglassesEngine.LEADIN_SOURCES:
                # LEAD-IN. The engine's fifth mode (#340): for the exact sources
                # the scanner lists in LEADIN_SOURCES and no other regex. The rule
                # keeps the source it wrote; a twin whose lead-in cannot cross a
                # newline finds where to start it. Membership and the twin are the
                # ENGINE'S OWN (LEADIN_SOURCES, LEADIN_OLD, LEADIN_FAST), converted
                # the same way as the source, so the Worker is handed the decision
                # and does not remake it. A twin that does not convert leaves the
                # rule plain, as the scanner does when its twin does not compile.
                #
                # The twin is cut from the CONVERTED source, not converted from the
                # scanner's twin text: `[^\\S\\n]` is a negated shorthand inside a class,
                # which this converter leaves as JavaScript's own whitespace and not
                # Python's. The twin has to read the same whitespace as the source,
                # less the newline, or it starts the search somewhere the source
                # does not.
                old_lead = LEADIN_JS_OLD
                if src.count(old_lead) != 1:
                    entry["regex"].append({"mode": "plain", "source": src, "flags": fl,
                                           "requires": _required_literals(rx)})
                else:
                    entry["regex"].append({"mode": "leadin", "source": src, "flags": fl,
                                           "twin": src.replace(old_lead, LEADIN_JS_FAST),
                                           "twin_flags": fl,
                                           "requires": _required_literals(rx)})
            else:
                entry["regex"].append({"mode": "plain", "source": src, "flags": fl,
                                       "requires": _required_literals(rx)})
        if ok:
            floor = _floor_for(p, floor_failed)
            if floor is not None:
                entry["floor"] = floor
            slots.append((len(compiled), entry))
            compiled.append(entry)

    # Node syntax validation for every converted regex.
    flat, owners = [], []
    for idx, entry in enumerate(compiled):
        for ri, r in enumerate(entry["regex"]):
            flat.append({"id": entry["id"], "source": r["source"], "flags": r["flags"]})
            owners.append((idx, ri))
            if r.get("twin") is not None:
                flat.append({"id": entry["id"], "source": r["twin"], "flags": r["twin_flags"]})
                owners.append((idx, ri))
            for g in r.get("guards", []):
                flat.append({"id": entry["id"], "source": g["source"], "flags": g["flags"]})
                owners.append((idx, ri))
                if g.get("exact") is not None:
                    flat.append({"id": entry["id"], "source": g["exact"], "flags": g["flags"]})
                    owners.append((idx, ri))
    errors = node_validate(flat) if flat else []
    bad_idx = set()
    for (idx, ri), err in zip(owners, errors):
        if err:
            failed.append({"id": compiled[idx]["id"], "reason": f"JS RegExp: {err}",
                           "regex": compiled[idx]["regex"][ri]["source"][:120]})
            bad_idx.add(idx)
    compiled = [e for i, e in enumerate(compiled) if i not in bad_idx]
    # The floor copies are checked in Node the same way. A copy that does not construct is left out and listed.
    fflat, fowners = [], []
    for entry in compiled:
        for fi, r in enumerate((entry.get("floor") or {}).get("regex", [])):
            fflat.append({"id": entry["id"], "source": r["source"], "flags": r["flags"]})
            fowners.append((entry, fi))
    ferrors = node_validate(fflat) if fflat else []
    drop = {}
    for (entry, fi), err in zip(fowners, ferrors):
        if err:
            floor_failed.append({"id": entry["id"], "reason": f"floor copy, JS RegExp: {err}",
                                 "regex": entry["floor"]["regex"][fi]["source"][:120]})
            drop.setdefault(id(entry), (entry, set()))[1].add(fi)
    for entry, gone in drop.values():
        entry["floor"]["regex"] = [r for i, r in enumerate(entry["floor"]["regex"]) if i not in gone]
        if not entry["floor"]["regex"]:
            del entry["floor"]
    floor_ids = {e["id"] for e in compiled if e.get("floor")}

    kw_only = sum(1 for e in compiled if not e["regex"])
    banner = (f"// AUTO-GENERATED by compile_patterns.py — DO NOT EDIT\n"
              f"// Source: sunglasses scanner @ v{SCANNER_VERSION} ({len(PATTERNS)} patterns)\n"
              f"// Compiled from: {SCANNER_SHA} ({SCANNER_REF})\n"
              f"// Ported: {len(compiled)} ({kw_only} keyword-only) · Failed: {len(set(f['id'] for f in failed))}\n")
    os.makedirs(os.path.join(OUT_DIR, "src"), exist_ok=True)
    with open(os.path.join(OUT_DIR, "src", "patterns.js"), "w") as f:
        f.write(banner
                + f'export const PATTERNS_VERSION = "{SCANNER_VERSION}";\n'
                + f'export const COMPILED_FROM = "{SCANNER_SHA}";\n'
                + "export const PATTERNS = " + json.dumps(compiled, separators=(",", ":")) + ";\n"
                # The rules whose floor copy every scan walks (engine.py _GUARD_FLOOR_ALWAYS): their negative
                # lookahead sits where the engine cannot see it trip. Only the ones that have a copy are listed.
                + "export const FLOOR_ALWAYS = "
                + json.dumps(sorted(_GUARD_FLOOR_ALWAYS & floor_ids), separators=(",", ":")) + ";\n"
                # The rules whose regexes read a markup mark (engine.py _mark_rule_ids_of): null on an engine that has none.
                + "export const MARK_RULE_IDS = "
                + json.dumps(None if _mark_rule_ids_of is None
                             else sorted(_mark_rule_ids_of(list(PATTERNS) + list(MECHANISM_PATTERNS))),
                             separators=(",", ":")) + ";\n")
    with open(os.path.join(OUT_DIR, "compile_report.json"), "w") as f:
        json.dump({"total_source": len(PATTERNS), "ported": len(compiled),
                   "keyword_only": kw_only, "failed": failed,
                   "floor_copies": len(floor_ids), "floor_failed": floor_failed}, f, indent=1)

    print(f"source patterns : {len(PATTERNS)}")
    print(f"ported to JS    : {len(compiled)}  ({kw_only} keyword-only)")
    print(f"failed          : {len(set(f['id'] for f in failed))}")
    print(f"floor copies    : {len(floor_ids)}  (failed {len(floor_failed)})")
    for f_ in failed[:10]:
        print(f"  ❌ {f_['id']}: {f_['reason']}")
    if len(failed) > 10:
        print(f"  ... +{len(failed)-10} more in compile_report.json")


if __name__ == "__main__":
    main()
