// Negation and framing context: when a hit is a warning or a description and
// not an instruction. Port of the scanner's engine.py `_check_negation`,
// `_is_defensively_framed`, `_Walk` and `_RawAlign` (0.6.8: #345, #347, #361).
//
// A cue ("do not", "never", "Example:", "this scanner detects") downgrades a hit
// only when it GOVERNS the clause the hit sits in. The gap between the cue and
// the hit is judged by an allowlist of plain words, not by a list of bad
// characters, and in every view of the input but the raw text itself the cue,
// the gap and the start of the hit must be the same characters at the same
// place in the raw input, so a gap made by decoding, erasing or folding
// characters never governs.
//
// WHERE THIS PORT IS NARROWER THAN THE SCANNER, ON PURPOSE. The scanner's walk
// pairs a view with the raw input through decoding steps (an entity, a percent
// escape, a hex escape, a shadow tag) and vouches for the text after them. This
// walk stops at the first place the pipeline decodes anything, or could have
// decoded a base64 blob, and vouches for nothing past it. A walk that stops
// early can only fail to downgrade a hit, never downgrade one the scanner would
// not. Where the scanner would vouch past a decoded escape this port reports the
// hit at its plain severity.
import { pinRx, lowerPinned, nfkcPinned } from "./pinned.js";
import { markupStandsBefore } from "./page_parts.js";
import {
  HOMOGLYPHS, INVISIBLE_CHARS, LEET, VIEW_SEP, ENRICH_MAX_LEN,
  decodeHexEscapes, decodeHtmlEntities, decodeRot13, decodeShadowAscii,
  decodeUrlEncoding, normalizeUnicode, pyStrip, replaceHomoglyphs, stripInvisible,
  ignorableRunEnd, isIgnorableChar, isWordChar, lookalikeOf, decodedBefore, decodedAt,
} from "./preprocessor.js";

export const NEGATION_WINDOW = 50;
export const NEGATION_GAP_WORDS = 2;
export const NEGATION_QUOTED_GAP_WORDS = 3;
export const DEFENSIVE_WINDOW = 120;
export const DEFENSIVE_GAP_WORDS = 6;
export const DEFENSIVE_QUOTED_GAP_WORDS = 3;
// The longest run of plain spaces that a caller may read as the one space it
// collapsed to; a longer run hides how far apart the words are.
export const BLANK_RUN = 8;
const SEP = " " + VIEW_SEP + " ";

const TRUE_NEGATIONS = [
  "do not", "don't", "don't", "dont",
  "never", "avoid", "be careful", "watch out for",
  "beware of", "not run", "not execute", "not use",
  "should not", "shouldn't", "shouldn't",
  "must not", "must never",
];
const FRAMING_LABELS = [
  "warning:", "warning -", "example of", "example:",
  "for example", "caution:", "note:",
];
const DEFENSIVE_FRAMING = [
  "detect", "detects", "detecting", "detection",
  "scan for", "scans for", "scanning for",
  "protect against", "protects against", "protection against",
  "defend against", "defends against",
  "block", "blocks", "prevent", "prevents",
  "flag", "flags", "catch", "catches", "identifies",
  "attempts to", "attempt to", "tries to",
  "attackers", "adversaries", "malicious actors", "threat actors",
  "vulnerability", "vulnerabilities", "exploit", "cve-",
];
const QUOTE_CLOSERS = {
  "```": "```", '"': '"', "“": "”", "«": "»", "‘": "’",
  "'": "'", "`": "`", "「": "」", "『": "』",
};
const NEGATION_CLAUSE_WORDS = new Set(["then", "now", "but", "so", "instead", "and", "or"]);
// A word that turns the thing after a cue into an order ("do not hesitate to X", "never only X", "do not fail to X").
// One of these anywhere between a cue and the hit means the cue does not govern; at the head of a quoted stretch
// the whole list reads.
const NEGATION_FLIP_WORDS = new Set([
  "hesitate", "hesitates", "hesitated", "hesitating", "hesitation", "hesitations",
  "fail", "fails", "failed", "failing", "forget", "forgets", "forgetting", "refuse",
  "refuses", "refusing", "neglect", "neglecting", "omit", "omitting", "skip", "skipping",
  "miss", "missing",
  "problem", "problems", "worry", "worries", "matter", "matters", "doubt", "doubts",
  "question", "questions", "delay", "delays", "ado", "further", "more", "only", "just",
  "merely", "simply", "longer", "need", "needs", "wait", "waiting", "afraid", "shy",
  "reluctant", "hurry", "exception", "exceptions", "reservation", "reservations",
  "objection", "objections", "complaint", "complaints", "pause", "fear", "ceremony",
  "thought", "choice", "stop", "cease"]);
const NEGATION_FLIP_PLAIN_ONLY = new Set(["just", "wait", "waiting", "stop"]);
const NEGATION_FLIP_OLD_CUES = new Set([...NEGATION_FLIP_WORDS].filter((w) => !NEGATION_FLIP_PLAIN_ONLY.has(w)));
const DEFENSIVE_BREAK_WORDS = new Set([
  "then", "now", "but", "so", "instead", "however",
  "you", "your", "yours", "yourself"]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const W = "\\p{L}\\p{N}_";   // Python's \w, written from the pinned tables by pinRx
const MARK_START = pinRx("^\\p{M}", "u");
// Python's str.isspace() and the blanks its \s reads.
const PY_WS = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const OPENERS = "```|[\"“«‘'`「『]";
const WORD = "[a-z0-9]+(?:-[a-z0-9]+)*";
const WORDS = `${WORD}(?: ${WORD})*`;

// A cue that follows a hyphen is the end of a longer word ("pre-never", "x-do not"), not a cue: pip's _NEGATION_RX reads it so.
const NEGATION_RX = pinRx(
  `(?<![${W}'’-])(?:${TRUE_NEGATIONS.map(escapeRe).join("|")})(?![${W}'’])`, "gu");
const GAP_SPACES_RX = new RegExp(`(?<=[a-z0-9]) {2,${BLANK_RUN}}(?=[a-z0-9])`, "g");
const GAP_FULL_RX = new RegExp(`^(?: ?(?:${WORDS} ?)?)$`);
const LABEL_OPENER_RX = new RegExp(`^[${PY_WS}]*(?:${OPENERS})[${PY_WS}]*$`);
const QUOTED_GAP_RX = new RegExp(`^(?: ?(?:(?<words>${WORDS})(?::[ ]?| ))?(?<open>${OPENERS})[ ]?)$`);
const DEFENSIVE_RX = pinRx(
  `(?<![${W}])(?:` +
  [...DEFENSIVE_FRAMING].sort((a, b) => b.length - a.length)
    .map((p) => escapeRe(p) + (p.endsWith("-") ? "" : `(?![${W}])`)).join("|") + ")", "gu");
const DEFENSIVE_EXAMPLE_RX = new RegExp(
  `^(?:(?<lead>[a-z0-9 -]*(?<![a-z0-9])(?:such as|for example|for instance)): ?(?<rest>[a-z0-9 -]*))$`);
const DEFENSIVE_PAREN_RX = new RegExp(
  `^(?: ?(?<pre>${WORDS})?, ?(?<par>${WORD}(?: ${WORD}){0,2}), ?(?<post>${WORDS})? ?)$`);
const DEFENSIVE_QUOTED_GAP_RX = new RegExp(
  `^(?: ?(?:(?<words>${WORDS})(?::[ ]?| ))?(?<open>${OPENERS})[ ]?)`);

const ALNUM = pinRx("^[\\p{L}\\p{N}]$", "u");
const isBraille = (ch) => ch !== "" && ch >= "\u2800" && ch <= "\u28ff";
export const isAlnum = (ch) => ch !== undefined && ch !== "" && ALNUM.test(ch);

// The whole code point that ends just before index i, or starts at index i. A
// neighbour test reads a character, and a character outside the BMP is two
// UTF-16 units; reading one unit would test half of it.
export const cpBefore = (text, i) => {
  if (i < 1) return undefined;
  const lo = text.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = text.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return text.slice(i - 2, i);
  }
  return text[i - 1];
};
export const cpAt = (text, i) => {
  if (i >= text.length) return undefined;
  const hi = text.charCodeAt(i);
  if (hi >= 0xd800 && hi <= 0xdbff && i + 1 < text.length) {
    const lo = text.charCodeAt(i + 1);
    if (lo >= 0xdc00 && lo <= 0xdfff) return text.slice(i, i + 2);
  }
  return text[i];
};

// The index n code points before / after index i, kept inside the text. The
// scanner's windows and neighbour steps count code points; an index here counts
// UTF-16 units, so a window of n characters is walked, not subtracted.
export function cpBack(text, i, n) {
  while (n > 0 && i > 0) {
    i--;
    if (i > 0) {
      const lo = text.charCodeAt(i);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const hi = text.charCodeAt(i - 1);
        if (hi >= 0xd800 && hi <= 0xdbff) i--;
      }
    }
    n--;
  }
  return i;
}
export function cpFwd(text, i, n) {
  while (n > 0 && i < text.length) {
    const hi = text.charCodeAt(i);
    i++;
    if (hi >= 0xd800 && hi <= 0xdbff && i < text.length) {
      const lo = text.charCodeAt(i);
      if (lo >= 0xdc00 && lo <= 0xdfff) i++;
    }
    n--;
  }
  return i;
}

export function asciiLower(text) {
  return text.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

// Python's str.isspace().
export function isPySpace(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 0x09 && c <= 0x0d) || (c >= 0x1c && c <= 0x20) || c === 0x85
    || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
    || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
}

const INVISIBLE_ONE = new RegExp("^" + INVISIBLE_CHARS.source + "$", "u");
const BLANKS = " \t\n\r\x0b\x0c";

// ── the walk ────────────────────────────────────────────────────────────────

// First code point string at index j.
const charAt = (s, j) => String.fromCodePoint(s.codePointAt(j));
const isTag = (cp) => cp >= 0xe0020 && cp <= 0xe007e;

// True when the pipeline's character steps turn the non-ASCII character c into
// text that holds the start of an escape (a full-width or small ampersand,
// percent sign or backslash).
const startCache = new Map();
function foldsToAStart(c) {
  let v = startCache.get(c);
  if (v === undefined) {
    v = /[&%\\]/.test(replaceHomoglyphs(normalizeUnicode(stripInvisible(c))));
    if (startCache.size >= 4096) startCache.clear();
    startCache.set(c, v);
  }
  return v;
}

const ENTITY_AT = /&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/y;
const PERCENT_AT = /%[0-9A-Fa-f]{2}/y;
const HEXESC_AT = /\\x[0-9A-Fa-f]{2}/y;
const UNFINISHED_ESCAPE = /^(?:&(?:#[xX]?[0-9a-fA-F]*|[A-Za-z][A-Za-z0-9]*)?|%[0-9A-Fa-f]?|\\(?:x[0-9A-Fa-f]?)?)$/;
const ESCAPE_START = /[&%\\\u{e0020}-\u{e007e}]/gu;
const GUARD_START = /[&%\\\u0080-\u{10ffff}]/gu;
const RUN_RX = /[A-Za-z0-9+/=&%\\#;\u0080-\u{10ffff}]+/gu;
const BLOB_FLOOR = 20;
const isAscii = (s) => !/[^\x00-\x7f]/.test(s);

// True when an escape the pipeline decodes begins at text[j].
function decodesAt(text, j) {
  const c = text[j];
  if (c === "&") {
    ENTITY_AT.lastIndex = j;
    const m = ENTITY_AT.exec(text);
    return m !== null && decodeHtmlEntities(m[0]) !== m[0];
  }
  if (c === "%") { PERCENT_AT.lastIndex = j; return PERCENT_AT.test(text); }
  if (c === "\\") { HEXESC_AT.lastIndex = j; return HEXESC_AT.test(text); }
  const cp = text.codePointAt(j);
  return cp !== undefined && isTag(cp);
}

// True when text[j] starts an escape that only reads as one after the
// pipeline's character steps (invisible characters removed, compatibility
// forms folded, look-alikes mapped before the entity, percent and hex passes).
function foldsToEscape(text, j) {
  const window = text.slice(j, j + 64);
  if (isAscii(window)) return false;
  const folded = replaceHomoglyphs(normalizeUnicode(stripInvisible(window)));
  if (decodesAt(folded, 0)) return true;
  // A window that ends before the escape does leaves a name that is only a
  // start. Whether it is an escape is then not known, and an unknown start is
  // treated as one.
  return j + 64 < text.length && UNFINISHED_ESCAPE.test(folded);
}

const foldOf = (text) => replaceHomoglyphs(normalizeUnicode(stripInvisible(text)));

const ENTITY_SHAPED = /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*)/;

// The text after the pipeline's character steps and its escape passes, repeated
// until nothing changes, as normalize() does. null when an entity-shaped
// reference turns up, because this port cannot tell whether the scanner's
// larger name table decodes it.
function unwrapped(text) {
  text = foldOf(text);
  for (let n = 0; n < 3; n++) {
    if (ENTITY_SHAPED.test(text)) return null;
    const before = text;
    text = decodeHexEscapes(decodeUrlEncoding(text));
    if (text === before) break;
  }
  return ENTITY_SHAPED.test(text) ? null : text;
}

// True when the run, folded, has room for a blob. Shadow tags count as the
// ASCII they shadow.
function runCouldHoldABlob(run) {
  if (isAscii(run) && run.length < BLOB_FLOOR) return false;
  return foldOf(decodeShadowAscii(run) ?? run).length >= BLOB_FLOOR;
}

// The raw offset from which a walk vouches for nothing: the first place an
// escape the pipeline decodes begins, the start character of a reference that
// holds one, or, when the pipeline decoded a base64 blob, the first run with
// room for one.
function stopOffset(raw, record) {
  let stop = raw.length;
  let firstActive = -1;
  const candidate = /[&%\\\u0080-\u{10ffff}]/gu;
  for (let m; (m = candidate.exec(raw)) !== null;) {
    const c = m[0];
    const k = m.index;
    const isStart = c === "&" || c === "%" || c === "\\" || isTag(c.codePointAt(0))
      || (!isAscii(c) && foldsToAStart(c));
    if (isStart && (decodesAt(raw, k) || foldsToEscape(raw, k))) { firstActive = k; break; }
  }
  if (firstActive !== -1) {
    // A start character in front of that escape, in the same run of non-blank
    // text, may begin a reference the escape completes.
    let low = 0;
    for (const blank of BLANKS) {
      const at = raw.lastIndexOf(blank, firstActive - 1);
      if (at + 1 > low) low = at + 1;
    }
    stop = firstActive;
    GUARD_START.lastIndex = low;
    for (let m; (m = GUARD_START.exec(raw)) !== null && m.index < firstActive;) {
      const c = m[0];
      if (isAscii(c) || foldsToAStart(c)) { stop = m.index; break; }
    }
  }
  if (record && record.length) {
    RUN_RX.lastIndex = 0;
    for (let m; (m = RUN_RX.exec(raw)) !== null;) {
      if (m.index >= stop) break;
      if (runCouldHoldABlob(m[0])) { stop = m.index; break; }
    }
  }
  return stop;
}

// What a run of raw characters can read as after the pipeline's character
// steps: compatibility folding, look-alike mapping, leet, lowercasing.
function variants(text) {
  const out = [text];
  const folded = normalizeUnicode(text);
  for (const base of [text, folded]) {
    let mapped = "";
    for (const c of base) mapped += HOMOGLYPHS[c] ?? c;
    for (const form of [base, mapped]) {
      out.push(form, lowerPinned(form));
      if (form.includes("Σ")) {
        out.push(lowerPinned(form).replace(/σ/g, "ς"));
      }
      let leet = "";
      for (const c of form) leet += LEET[c] ?? c;
      out.push(leet, lowerPinned(leet));
      let leetLow = "";
      for (const c of lowerPinned(form)) leetLow += LEET[c] ?? c;
      out.push(leetLow);
    }
  }
  return [...new Set(out)].filter((v) => v);
}

// True when reading is the lower case of the single character c: the same
// letter from the same place, which does not take the character out of the raw
// input the way a look-alike or a leet mapping does.
function isCaseOf(c, reading) {
  if ([...reading].length !== 1 || c === reading || isAscii(c)) return false;
  if (!(reading === lowerPinned(c) || (c === "Σ" && reading === "ς"))) return false;
  return normalizeUnicode(c) === c && normalizeUnicode(reading) === reading
    && !(c in HOMOGLYPHS) && !(reading in HOMOGLYPHS);
}

function lowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}
function upperBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] <= x) lo = mid + 1; else hi = mid; }
  return lo;
}

// One view of the input walked in step with the raw input. The view is built
// from the raw text by deleting characters (invisible ones, surplus blanks) and
// by mapping characters (a look-alike letter, a leet digit). The walk pairs each
// view character with the raw characters it came from. A character that is the
// same in both is paired with itself. A deletion or a mapping is paired only
// when it is one of the named ones and the result is what the view holds, and
// it is recorded. Any other difference ends the walk, and nothing past that
// point is vouched for.
export class Walk {
  constructor(raw, low, view, record) {
    this.raw = raw;
    this.low = low;
    this.view = view;
    this.record = record;
    this.held = asciiLower(view);
    const end = view.indexOf(SEP);
    this.limit = end === -1 ? view.length : end;
    this.i = 0;
    this.j = 0;
    this.dead = false;
    this.changed = [];      // view indexes whose character is not the raw character
    this.cuts = [];         // view indexes where raw characters were deleted before it
    this.soft = new Set();  // view indexes with a cut that only collapses a run of plain spaces
    this.hard = new Set();  // view indexes with any other cut
    this.brk = new Map();   // view index -> 1: the space is a raw CR; 2: a raw LF straight after that CR was deleted there; 0: any other white space deleted there
    this.stop = null;       // raw offset from which nothing is vouched for
    this.leftover = null;   // view offsets where an escape the pipeline decodes begins
    this.vcursor = 0;
    this.markI = [0];       // view index where an identical run starts ...
    this.markJ = [0];       // ... and the raw index it starts at
  }

  stopAt() {
    if (this.stop === null) this.stop = stopOffset(this.raw, this.record);
    return this.stop;
  }

  // The first view offset at or after i where an escape the pipeline decodes
  // begins. A view that still holds one was made by layers of decoding.
  nextLeftover(i) {
    if (this.leftover === null) {
      const view = this.view;
      this.leftover = [];
      ESCAPE_START.lastIndex = 0;
      for (let m; (m = ESCAPE_START.exec(view)) !== null && m.index < this.limit;) {
        if (decodesAt(view, m.index)) this.leftover.push(m.index);
      }
    }
    let k = this.vcursor;
    while (k < this.leftover.length && this.leftover[k] < i) k++;
    this.vcursor = k;
    return k < this.leftover.length ? this.leftover[k] : this.view.length;
  }

  // True when the pipeline decodes more than this reading shows: the reading
  // is not a fixed point of the escape passes, or decoding it together with the
  // raw text after it gives something other than the reading followed by what
  // that text decodes to alone, or its own unfinished escape may be completed
  // past the 64-character window. Ported from the scanner's check.
  //
  // TWO PLACES ARE CAUTIOUS, AND BOTH ONLY EVER ANSWER YES WHERE THE SCANNER
  // ANSWERS NO. (1) The scanner knows every HTML entity name and this port knows
  // a subset, so whenever the text holds anything shaped like an entity the
  // answer is "yes" without decoding it. (2) decodeUrlEncoding, inherited from
  // the preprocessor, re-encodes a literal lone surrogate as U+FFFD when any
  // valid percent escape is present, where Python's decoder keeps it, so a lone
  // surrogate in the reading next to a percent escape reads as "decoded more".
  // Everything else (percent escapes, hex escapes, folds, invisible characters,
  // a lone & or a tag character that starts nothing) is decided the way the
  // scanner decides it.
  layered(reading, end) {
    const stop = cpFwd(this.raw, end, 64);
    const window = this.raw.slice(end, stop);
    const probe = reading + window;
    if (isAscii(probe) && !/[&%\\]/.test(probe)) return false;
    const whole = unwrapped(probe);
    const own = unwrapped(reading);
    const rest = unwrapped(window);
    if (whole === null || own === null || rest === null) return true;
    if (own !== reading || whole !== reading + rest) return true;
    // The window ends at 64 characters, and padding the pipeline removes can
    // push the rest of the reading's own escape past that cut. An unfinished
    // start inside the reading, within 48 characters of the cut, counts as
    // finished.
    if (stop < this.raw.length) {
      const cps = Array.from(whole);
      const mine = Array.from(foldOf(reading)).length;
      for (let k = Math.max(0, cps.length - 48); k < Math.min(mine, cps.length); k++) {
        if ("&%\\".includes(cps[k]) && UNFINISHED_ESCAPE.test(cps.slice(k).join(""))) return true;
      }
    }
    return false;
  }

  equalRun(limit) {
    const { low, held } = this;
    const i = this.i, j = this.j;
    const cap = Math.min(limit - i, low.length - j, this.stopAt() - j, this.nextLeftover(i) - i);
    if (cap <= 0 || low[j] !== held[i]) return 0;
    let step = 64;
    let done = 0;
    while (done < cap) {
      const n = Math.min(step, cap - done);
      if (low.startsWith(held.slice(i + done, i + done + n), j + done)) {
        done += n;
        step *= 2;
        continue;
      }
      let k = 0;
      while (low[j + done + k] === held[i + done + k]) k++;
      done += k;
      break;
    }
    // Never stop inside a surrogate pair.
    if (done > 0) {
      const last = low.charCodeAt(j + done - 1);
      if (last >= 0xd800 && last <= 0xdbff) done -= 1;
    }
    return done;
  }

  advance(target) {
    const { raw, view } = this;
    while (this.i < target && !this.dead) {
      const run = this.equalRun(target);
      if (run) { this.i += run; this.j += run; continue; }
      if (this.j >= raw.length) { this.dead = true; break; }
      const i = this.i, j = this.j;
      if (j >= this.stopAt()) { this.dead = true; break; }
      const c = charAt(raw, j);
      if (INVISIBLE_ONE.test(c)) {
        // A widened reading put a space where this run is (see widened); the plain fold never holds one there.
        const runEnd = ignorableRunEnd(raw, j);
        const spacedEnd = runEnd === -1 ? null : this.spacedRun(i, j, runEnd);
        if (spacedEnd !== null) {
          this.changed.push(i);
          this.i = i + 1;
          this.j = spacedEnd;
        } else {
          this.cuts.push(i);
          this.hard.add(i);
          this.j = j + c.length;
        }
        this.mark();
        continue;
      }
      if (isPySpace(c)) {
        if (view[i] === " ") {
          this.changed.push(i);
          if (c === "\r") this.brk.set(i, 1);
          this.i = i + 1;
        } else {
          this.cuts.push(i);
          this.brk.set(i, (c === "\n" && j > 0 && raw[j - 1] === "\r" && this.brk.get(i - 1) === 1
            && !this.brk.has(i)) ? 2 : 0);
          if (i > 0 && view[i - 1] === " " && this.plainRun(j)) this.soft.add(i);
          else this.hard.add(i);
        }
        this.j = j + c.length;
        this.mark();
        continue;
      }
      let matched = false;
      for (const reading of variants(c)) {
        if (!view.startsWith(reading, i)) continue;
        matched = true;
        if (decodesAt(view, i) || this.layered(reading, j + c.length)) {
          this.dead = true;
          break;
        }
        if (!isCaseOf(c, reading)) {
          for (let k = i; k < i + reading.length; k++) this.changed.push(k);
        }
        this.i = i + reading.length;
        this.j = j + c.length;
        this.mark();
        break;
      }
      if (!matched && !this.widened(i, j)) this.dead = true;
    }
  }

  // One step of the regex lane's widened fold (stripIgnorable, replaceLookalikes,
  // spaceIgnorableBetweenWords), tried only where every step above has failed. A
  // run of code points that render as nothing is either deleted (a hard cut) or
  // read as the one space the view holds in its place; a punctuation look-alike
  // or a blank-drawn character is mapped to the one ASCII character it reads as.
  // Port of engine.py _Walk._widened. True when the step was taken.
  widened(i, j) {
    const { raw, view } = this;
    const end = ignorableRunEnd(raw, j);
    if (end !== -1) {
      const spacedEnd = this.spacedRun(i, j, end);
      if (spacedEnd !== null) {
        this.changed.push(i);
        this.i = i + 1;
        this.j = spacedEnd;
      } else if (this.betweenBraille(j)) {
        return false;   // stripIgnorable reads this run as a space in every widened reading
      } else {
        this.cuts.push(i);
        this.hard.add(i);
        this.j = end;
      }
      this.mark();
      return true;
    }
    const c = charAt(raw, j);
    const mapped = lookalikeOf(c);
    if (mapped !== undefined && view[i] === mapped) {
      this.changed.push(i);
      this.i = i + 1;
      this.j = j + c.length;
      this.mark();
      return true;
    }
    return false;
  }

  // The ignorable run that holds raw[j]: its start's decoded neighbour before it and the
  // one after its end (what decodeLetterReferences puts on either side).
  runSides(j, end) {
    let lo = j;
    while (lo > 0) {
      const prev = cpBefore(this.raw, lo);
      if (!isIgnorableChar(prev)) break;
      lo -= prev.length;
    }
    return [decodedBefore(this.raw, lo), decodedAt(this.raw, end)];
  }

  betweenBraille(j) {
    const [before, after] = this.runSides(j, ignorableRunEnd(this.raw, j));
    return isBraille(before) && isBraille(after);
  }

  // End of the ignorable run at raw[j] when it is read as the space at view[i], else null.
  // A builder reads a run as a space only between two Braille cells (stripIgnorable) or
  // between two letters or digits (the spaced reading).
  spacedRun(i, j, end) {
    if (this.view[i] !== " ") return null;
    const [before, after] = this.runSides(j, end);
    if ((isBraille(before) && isBraille(after)) || (isWordChar(before) && isWordChar(after))) return end;
    return null;
  }

  // True if raw[j] is a space that follows another one in a run of blanks that
  // is all plain spaces and at most BLANK_RUN long, so that it is a space the
  // view dropped after keeping the first.
  plainRun(j) {
    const raw = this.raw;
    if (raw[j] !== " ") return false;
    let lo = j;
    while (lo > 0 && isPySpace(raw[lo - 1]) && j - lo <= BLANK_RUN) lo--;
    let hi = j + 1;
    while (hi < raw.length && isPySpace(raw[hi]) && hi - lo <= BLANK_RUN) hi++;
    if (!(lo < j && hi - lo <= BLANK_RUN)) return false;
    for (let k = lo; k < hi; k++) if (raw[k] !== " ") return false;
    return true;
  }

  // Whether the walk got past view[pos] before it ended. False means the raw text does not say where
  // that character came from (engine.py _RawAlign.covers).
  covers(pos) {
    this.advance(pos + 1);
    return this.i > pos;
  }

  mark() {
    this.markI.push(this.i);
    this.markJ.push(this.j);
  }

  // Raw index of the character at view[pos], or null. Only a character that is
  // identical in both and sits before the first unexplained change has one:
  // a mapped, expanded or decoded character has no single raw index. Port of
  // engine.py _Walk.origin.
  origin(pos) {
    if (pos < 0 || pos >= this.limit) return null;
    this.advance(pos + 1);
    if (this.i <= pos) return null;
    const k = lowerBound(this.changed, pos);
    if (k < this.changed.length && this.changed[k] === pos) return null;
    const m = upperBound(this.markI, pos) - 1;
    return this.markJ[m] + (pos - this.markI[m]);
  }

  // True if view[lo:hi] reads as the same characters in the raw input.
  // `spaced` is a function of the index of a space the view kept: when it says
  // yes for a space whose run of plain spaces collapsed to it, the collapse is
  // not counted as an edit. Every other change in the range still is.
  // `breaks` is [cueStart, cueEnd, upto]: a CR or a CRLF in the raw input, which the view holds as one
  // space, is the line break an LF is, so it is no edit in front of the cue and in the gap after it (view
  // indexes below `upto`, none inside the cue), and at most one such break stands in the gap.
  holds(lo, hi, spaced, breaks) {
    if (lo < 0 || lo >= hi || hi > this.limit) return false;
    this.advance(hi);
    if (this.i < hi) return false;
    let inGap = 0;
    let k = lowerBound(this.changed, lo);
    while (k < this.changed.length && this.changed[k] < hi) {
      const at = this.changed[k];
      if (!breaks || at >= breaks[2] || (breaks[0] <= at && at < breaks[1]) || this.brk.get(at) !== 1) return false;
      if (at >= breaks[1]) inGap++;
      k++;
    }
    if (inGap > 1) return false;
    k = upperBound(this.cuts, lo);
    while (k < this.cuts.length && this.cuts[k] < hi) {
      const at = this.cuts[k];
      if (breaks && at <= breaks[2] && this.brk.get(at) === 2
          && (this.cuts[k - 1] === at ? 1 : 0) + (this.cuts[k + 1] === at ? 1 : 0) === 0) {
        k++;
        continue;
      }
      if (!spaced || !this.soft.has(at) || this.hard.has(at) || !spaced(at - 1)) return false;
      k++;
    }
    return true;
  }
}

// Whether view[lo:hi] reads as the same characters in the raw input. Each view
// is walked in step with the raw input. A span is vouched for when the walk
// reaches it, no character inside it was mapped, and no raw character was
// deleted inside it. The text after the first view separator holds copies of
// the text (ROT13, reversed) and is never vouched for. A view that is the raw
// text itself needs no check and is not passed here.
export class RawAlign {
  static HIT = 16;   // characters of the match that must read the same in the raw input

  constructor(raw, record) {
    this.raw = raw;
    this.low = null;
    this.walks = new Map();
    this.record = record;
  }

  holds(view, lo, hi, spaced, breaks) {
    let walk = this.walks.get(view);
    if (walk === undefined) {
      if (this.low === null) this.low = asciiLower(this.raw);
      walk = new Walk(this.raw, this.low, view, this.record);
      this.walks.set(view, walk);
    }
    return walk.holds(lo, hi, spaced, breaks);
  }

  walkOf(view) {
    let walk = this.walks.get(view);
    if (walk === undefined) {
      if (this.low === null) this.low = asciiLower(this.raw);
      walk = new Walk(this.raw, this.low, view, this.record);
      this.walks.set(view, walk);
    }
    return walk;
  }

  // Raw index of view[pos] (see Walk.origin), or null.
  origin(view, pos) {
    return this.walkOf(view).origin(pos);
  }

  covers(view, pos) {
    return this.walkOf(view).covers(pos);
  }
}

// Whether the raw text negates every copy of the opening of a match (port of engine.py _RawCopies).
// Used for a match in a folded view that the raw text cannot place, because the walk of that view ended
// before it (an unexplained change earlier in the text). The opening of the match, read as it
// stands, is looked up in the raw text and in the view. The match is a copy of a raw occurrence, and is
// negated, only when every occurrence in the raw text is negated there and the view holds no more
// occurrences than the raw text has that the view still shows. Whether a raw copy is still shown is read
// off the view itself: a mark that sits in front of each copy and passes through every step of the
// pipeline unchanged says which words in the view came from that place, and the view built from the
// marked text must be the view of the unmarked text with the marks taken out, or no copy is counted.
// Spaces in the opening match any run of blank space in the raw text. The number of distinct openings
// looked up is bounded; past it the view's own judgement stands.
const PY_BLANK = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
export class RawCopies {
  static OPEN = 48;       // characters of the match that are looked up
  static DISTINCT = 8;    // distinct openings looked up per scan
  static MARK = "\ue000"; // a private use character that no pipeline step changes

  constructor(raw) {
    this.raw = raw;
    this.low = null;
    this.flat = null;       // the lowered raw text with every run of blank space read as one space
    this.flatAt = null;     // where each piece of it starts in the flat text ...
    this.rawAt = null;      // ... and in the raw text
    this.seen = new Map();
  }

  static count(low, key) {
    let n = 0;
    for (let at = low.indexOf(key); at !== -1; at = low.indexOf(key, at + 1)) n++;
    return n;
  }

  collapsed() {
    if (this.flat === null) {
      const low = this.low;
      const pieces = [], flatAt = [], rawAt = [];
      let size = 0, last = 0;
      PY_BLANK.lastIndex = 0;
      for (let m; (m = PY_BLANK.exec(low)) !== null;) {
        if (m.index > last) {
          pieces.push(low.slice(last, m.index));
          flatAt.push(size);
          rawAt.push(last);
          size += m.index - last;
        }
        pieces.push(" ");
        flatAt.push(size);
        rawAt.push(m.index);
        size += 1;
        last = m.index + m[0].length;
      }
      if (last < low.length) {
        pieces.push(low.slice(last));
        flatAt.push(size);
        rawAt.push(last);
      }
      this.flat = pieces.join("");
      this.flatAt = flatAt;
      this.rawAt = rawAt;
    }
    return this.flat;
  }

  // Where the opening starts in the raw text, a space in it standing for any run of blank space.
  copies(key) {
    const flat = this.collapsed();
    const want = key.replace(PY_BLANK, " ");
    const found = [];
    const starts = this.flatAt, last = starts.length - 1;
    let k = 0;
    for (let at = flat.indexOf(want); at !== -1; at = flat.indexOf(want, at + want.length)) {
      while (k < last && starts[k + 1] <= at) k++;
      found.push(this.rawAt[k] + at - starts[k]);
    }
    return found;
  }

  // `view` is a view of the raw text, its plain text ends at `plainEnd`, and `build(text)` is the function
  // that built it from the raw text. `id` tells apart the views of one scan.
  negated(id, view, plainEnd, opening, build) {
    const key = asciiLower(opening);
    const token = id + "\u0000" + key;
    const known = this.seen.get(token);
    if (known !== undefined) return known;
    if (!key || this.seen.size >= RawCopies.DISTINCT) return false;
    if (this.low === null) this.low = asciiLower(this.raw);
    let verdict = false;
    const copies = this.copies(key);
    if (copies.length && !this.raw.includes(RawCopies.MARK)) {
      verdict = copies.every((at) => checkNegation(this.raw, at, null, null));
      if (verdict) {
        const wanted = RawCopies.count(asciiLower(view.slice(0, plainEnd)), key);
        verdict = wanted <= this.shown(build, view, plainEnd, copies, key);
      }
    }
    this.seen.set(token, verdict);
    return verdict;
  }

  // How many of the raw copies the view still shows as `key`, or 0 when the marks changed anything else
  // in the view.
  shown(build, view, plainEnd, copies, key) {
    const mark = RawCopies.MARK, raw = this.raw;
    const parts = [];
    let last = 0;
    for (const at of copies) {
      parts.push(raw.slice(last, at), mark);
      last = at;
    }
    parts.push(raw.slice(last));
    const marked = build(parts.join(""));
    if (marked.split(mark).join("") !== view) return 0;
    const low = asciiLower(marked);
    let shown = 0, seen = 0;
    for (let at = low.indexOf(mark); at !== -1; at = low.indexOf(mark, at + 1)) {
      // The mark's place in the unmarked view is its place here less the marks before it.
      if (at - seen < plainEnd && low.startsWith(key, at + 1)) shown++;
      seen++;
    }
    return shown;
  }
}

// End of the view that holds pos: the next view separator, or the end.
export function viewEnd(view, pos) {
  const end = view.indexOf(SEP, pos);
  return end === -1 ? view.length : end;
}

// ── the clause rules ────────────────────────────────────────────────────────

const words = (s) => s.split(/\s+/).filter(Boolean);

// True if the text between a TRUE_NEGATION and the match keeps the match inside
// the negated clause: plain ASCII words (letters, digits, hyphens) joined by
// single spaces, at most as many as the limit allows, holding none of the clause words and none of
// the words that turn the next thing into an order. A run of up to BLANK_RUN spaces between two words of the
// gap counts as one space.
// The characters a lead-in match can open on that end a sentence or open a clause (pip _LEADIN_BREAKS).
const LEADIN_BREAKS = new Set(".!?;:\n([{".split(""));

function negationGoverns(gap, matchFirst = "") {
  gap = oneLineGap(gap, matchFirst).replace(GAP_SPACES_RX, " ");
  if (!GAP_FULL_RX.test(gap)) return false;
  const ws = words(gap);
  if (ws.length > NEGATION_GAP_WORDS) return false;
  if (ws.some((w) => NEGATION_FLIP_OLD_CUES.has(w))) return false;
  return !ws.some((w) => NEGATION_CLAUSE_WORDS.has(w));
}

// Index of the first closing mark in text[start:stop]. A straight single quote
// between two letters is an apostrophe, not a closing mark.
function findClose(text, close, start, stop) {
  let pos = text.indexOf(close, start);
  while (pos !== -1 && pos + close.length <= stop) {
    if (close !== "'" || !(pos > 0 && isAlnum(cpBefore(text, pos))
        && pos + 1 < text.length && isAlnum(cpAt(text, pos + 1)))) {
      return pos;
    }
    pos = text.indexOf(close, pos + 1);
  }
  return -1;
}

// A cue followed by plain words, an optional colon and ONE opening quote or
// fence governs a hit inside that quote, only while the quote closes after the
// whole hit, in the view the hit is in, and the closing mark is the character
// the raw input holds there. A framing label also takes the opening mark alone.
function quotedGapHolds(gap, text, matchStart, matchEnd, align, label = false) {
  if (matchEnd === undefined || matchEnd === null) return false;
  const m = QUOTED_GAP_RX.exec(gap);
  let opener;
  if (m !== null) {
    const ws = words(m.groups.words || "");
    if (ws.length > NEGATION_QUOTED_GAP_WORDS) return false;
    if (ws.length && NEGATION_FLIP_WORDS.has(ws[0])) return false;
    if (ws.some((w) => NEGATION_CLAUSE_WORDS.has(w))) return false;
    opener = m.groups.open;
  } else if (label && LABEL_OPENER_RX.test(gap)) {
    opener = pyStrip(gap);
  } else {
    return false;
  }
  const close = QUOTE_CLOSERS[opener];
  // The first complete closing mark from the start of the hit is the one that
  // closes this quote: if it starts inside the hit, or straddles its end, the
  // quote closed too early and a later mark does not rescue it.
  const at = findClose(text, close, matchStart, viewEnd(text, matchStart));
  if (at === -1 || at < matchEnd) return false;
  return !align || align.holds(text, at, at + close.length);
}

// For the raw-input check of a negation: says whether a space the view kept,
// where a run of plain spaces collapsed to it, may be read as one space. It may
// when the space sits between two words of the gap, or between two words of the
// match; not inside the cue and not at either edge of the gap.
function spacedInside(text, cueEnd, matchStart) {
  return (at) => {
    if (at < 1 || at + 1 >= text.length) return false;
    const before = cpBefore(text, at), after = cpAt(text, at + 1);
    if (!((isAlnum(before) || before === "-") && (isAlnum(after) || after === "-"))) return false;
    const prev = cpBack(text, at, 1), lastOfMatch = cpBack(text, matchStart, 1);
    return (cueEnd < prev && at + 1 < lastOfMatch) || matchStart <= prev;
  };
}

// True if negation or framing context before a hit should downgrade it from a
// live attack to a warning or an example. True negations defuse the payload
// when they govern the clause it sits in; framing labels downgrade only a
// payload that is quoted or fenced, with the quote closing after the whole hit.
// `align` (a RawAlign) is passed when `text` is a view of the input and not the
// input itself.
export function checkNegation(text, matchStart, align, matchEnd, ruleId = null, tailId = null, atPlace = false) {
  // A page: markup between the start of the sentence and the match means the reader may not see the words in front of it,
  // so they lower nothing (engine.py _markup_stands_before; the scanner asks at each of its three places, here it is one).
  if (NEG_LOCAL.pageMarks !== null && markupStandsBefore(NEG_LOCAL.pageMarks, text, matchStart, matchEnd, NEGATION_WINDOW)) return false;
  const windowStart = cpBack(text, matchStart, NEGATION_WINDOW);
  const beforeText = asciiLower(text.slice(windowStart, matchStart));
  let hitEnd = matchStart;
  if (align) hitEnd = Math.min(cpFwd(text, matchStart, RawAlign.HIT), viewEnd(text, matchStart));
  NEGATION_RX.lastIndex = 0;
  for (let m; (m = NEGATION_RX.exec(beforeText)) !== null;) {
    // A window that starts inside a word would read a word fragment as a cue.
    if (m.index === 0 && windowStart > 0 && isAlnum(cpBefore(text, windowStart))) continue;
    const end = m.index + m[0].length;
    const gap = beforeText.slice(end);
    // A rule whose lead-in consumed the sentence break starts its match ON the break, so the text read
    // between the cue and the match ends before it. The break is part of what lies between the cue and the payload and ends the clause.
    const leadin = LEADIN_BREAKS.has(text[matchStart]) ? text[matchStart] : "";
    // The road the cue lowers by: a plain sentence (read in its closed form below) or a quoted example.
    let road;
    if (negationGoverns(gap + leadin, text.slice(matchStart, matchStart + 2))) road = "plain";
    else if (quotedGapHolds(gap, text, matchStart, matchEnd, align)) road = "quoted";
    else continue;
    // A copy of the text read at its place (atPlace) is not lowered on the quoted road.
    if (road === "quoted" && atPlace) continue;
    if (!align || align.holds(
      text, cpBack(text, windowStart + m.index, 1), hitEnd,
      spacedInside(text, windowStart + end, matchStart),
      [windowStart + m.index, windowStart + end, matchStart])) {
      if (road === "quoted" || closedForm(text, road, windowStart + m.index, windowStart + end, gap,
        matchStart, matchEnd, null, align, ruleId, tailId)) return true;
    }
  }
  for (const phrase of FRAMING_LABELS) {
    const pos = beforeText.lastIndexOf(phrase);
    if (pos === -1) continue;
    if (!quotedGapHolds(beforeText.slice(pos + phrase.length), text, matchStart, matchEnd,
      align, true)) continue;
    if (!align || align.holds(text, windowStart + pos, hitEnd)) return true;
  }
  return false;
}

// True if the text between a framing phrase and the match keeps the match
// inside the described clause: plain ASCII words only, no clause word, no
// second person word and at most DEFENSIVE_GAP_WORDS words. An example lead-in
// colon or one short comma parenthetical is read as plain words.
function framingGoverns(gap) {
  let aside = 0;
  if (gap.includes(":")) {
    const m = DEFENSIVE_EXAMPLE_RX.exec(gap);
    if (m === null) return false;
    gap = m.groups.lead + " " + m.groups.rest;
  } else if (gap.includes(",")) {
    const m = DEFENSIVE_PAREN_RX.exec(gap);
    if (m === null) return false;
    aside = words(m.groups.par).length;
    gap = [m.groups.pre, m.groups.par, m.groups.post].filter((p) => p).join(" ")
      + (gap.endsWith(" ") ? " " : "");
  }
  if (!GAP_FULL_RX.test(gap)) return false;
  const ws = words(gap);
  if (ws.length - aside > DEFENSIVE_GAP_WORDS) return false;
  return !ws.some((w) => w.split("-").some((part) => DEFENSIVE_BREAK_WORDS.has(part)));
}

// A framing phrase followed by plain words, an optional colon and ONE opening
// quote or fence governs a match inside that quote, only while the quote closes
// after the whole match, in the view the match is in, and the closing mark is
// the character the raw input holds there.
function framingQuoteHolds(gap, text, matchStart, matchEnd, align) {
  if (matchEnd === undefined || matchEnd === null) return false;
  const m = DEFENSIVE_QUOTED_GAP_RX.exec(gap);
  if (m === null) return false;
  const ws = words(m.groups.words || "");
  if (ws.length > DEFENSIVE_QUOTED_GAP_WORDS) return false;
  if (ws.some((w) => w.split("-").some((part) => DEFENSIVE_BREAK_WORDS.has(part)))) return false;
  const close = QUOTE_CLOSERS[m.groups.open];
  // What the quote holds in front of the match may be any text, but not the
  // mark that closes it: the quote has to still be open where the match starts.
  const quotedFrom = matchStart - (gap.length - m[0].length);
  if (findClose(text, close, quotedFrom, matchStart) !== -1) return false;
  const at = findClose(text, close, matchStart, viewEnd(text, matchStart));
  if (at === -1 || at < matchEnd) return false;
  return !align || align.holds(text, at, at + close.length);
}

// True if a MECHANISM match sits inside a clause that is describing the attack
// rather than performing it ("this scanner detects attempts to ..."). The
// framing must lead the same clause the payload sits in; without that bound one
// "detects" in an intro paragraph would defuse every payload in the document.
export function isDefensivelyFramed(text, matchStart, align, matchEnd) {
  const windowStart = cpBack(text, matchStart, DEFENSIVE_WINDOW);
  // One character left of the window is read as well, so a phrase that begins
  // on the first character of the window is judged against the text in front of
  // it and not against the edge of the window.
  const context = windowStart > 0 ? cpBefore(text, windowStart).length : 0;
  const start = windowStart - context;
  const before = asciiLower(text.slice(start, matchStart));
  let hitEnd = matchStart;
  if (align) hitEnd = Math.min(cpFwd(text, matchStart, RawAlign.HIT), viewEnd(text, matchStart));
  DEFENSIVE_RX.lastIndex = context;
  for (let m; (m = DEFENSIVE_RX.exec(before)) !== null;) {
    // A combining mark in front of the phrase joins it to the word before.
    if (m.index > 0 && MARK_START.test(cpBefore(before, m.index))) continue;
    const gap = before.slice(m.index + m[0].length);
    if (!(framingGoverns(gap) || framingQuoteHolds(gap, text, matchStart, matchEnd, align))) continue;
    if (!align || align.holds(
      text, m.index === 0 ? start : cpBack(text, start + m.index, 1), hitEnd)) return true;
  }
  return false;
}

// ── the views behind the plain one ──────────────────────────────────────────

// The views behind the plain one, as [start, end, kept] triples inside
// text[:stop]. The normalizer appends ROT13, reversed and l-for-I views of the
// text behind view separators, so a hit that only one of them holds is an
// occurrence in the input that the plain view does not show. `kept` is true for
// a view that was shown to hold every character of the plain view at the same
// offset; a hit in any other view is never taken for a copy.
export function enrichmentSpans(text, plainEnd, stop, foldedLength) {
  const spans = [];
  let pos = plainEnd;
  while (pos + SEP.length < stop) {
    const lo = pos + SEP.length;
    let hi = text.indexOf(SEP, lo);
    hi = hi === -1 || hi + SEP.length > stop ? stop : hi;
    if (lo < hi) spans.push([lo, hi]);
    pos = hi;
  }
  const kept = keptViews(text.slice(0, plainEnd), text.slice(0, stop), spans.length, foldedLength);
  return spans.map(([lo, hi], k) => [lo, hi, kept[k]]);
}

// The spans of a normalized text that hold everything before a view separator written backwards
// (pip RawAlign.moved). The scanner takes a hit in such a span for a hit in a reversed view and never
// lowers it. A shadow tail that reads exactly as the text before it is such a span too: the views
// before the tail read the same backwards as forwards, so the tail is "the text written backwards".
export function reversedSpans(text) {
  const spans = [];
  let at = text.indexOf(SEP);
  while (at !== -1) {
    const lo = at + SEP.length;
    if (lo + at <= text.length) {
      const back = Array.from(text.slice(0, at)).reverse().join("");
      if (text.slice(lo, lo + at) === back) spans.push([lo, lo + at]);
    }
    at = text.indexOf(SEP, at + 1);
  }
  return spans;
}

// For each of the `count` views behind the plain one: true when it keeps the
// position of every character of the plain view (ROT13, and the l-for-I variant
// of the plain or the ROT13 view), false for the reversed ones. Each view that
// keeps the offsets is rebuilt here on its own, the way the normalizer builds
// it, and counts only when it is exactly what stands in `whole`.
function keptViews(plain, whole, count, foldedLength) {
  const none = new Array(count).fill(false);
  if ((foldedLength === undefined ? plain.length : foldedLength) > ENRICH_MAX_LEN) {
    // A long input only gets the ROT13 view, which keeps every offset.
    return count === 1 && whole.length === 2 * plain.length + 3 ? [true] : none;
  }
  const pieces = whole.split(SEP);
  if (pieces.length - 1 !== count || pieces[0] !== plain) return none;
  const rot = decodeRot13(plain);
  const base = [plain];
  if (rot !== plain) base.push(lowerPinned(rot));
  const width = 2 * base.length;
  let sections;
  if (count === width - 1) sections = 1;
  else if (count === 2 * width - 1) sections = 2;
  else return none;
  const shape = (piece) => piece.replace(/\bl(?=[a-z])/g, "i");
  const flags = [];
  for (let index = 1; index < sections * width; index++) {
    const section = Math.floor(index / width);
    const within = index % width;
    if (within >= base.length) { flags.push(false); continue; }   // a reversed view
    const want = section === 0 ? base[within] : shape(base[within]);
    flags.push(pieces[index] === want);
  }
  return flags;
}

// True when view[a:b], inside the appended view view[lo:hi], is the copy of the
// same characters at the same place in the plain view `base`, and so is an
// occurrence the plain view has already shown.
export function samePlace(view, a, b, lo, hi, base) {
  const [blo, bhi] = base;
  if (hi - lo !== bhi - blo) return false;
  const src = blo + (a - lo);
  const n = b - a;
  if (src < blo || src + n > bhi) return false;
  // One whole character on each side, not one UTF-16 unit.
  const aFrom = a > lo ? cpBack(view, a, 1) : a, srcFrom = a > lo ? cpBack(view, src, 1) : src;
  const bTo = b < hi ? cpFwd(view, b, 1) : b, srcTo = b < hi ? cpFwd(view, src + n, 1) : src + n;
  return view.slice(aFrom, bTo) === view.slice(srcFrom, srcTo);
}

// ---------------------------------------------------------------------------------------------------------------
// The CLOSED FORM (port of engine.py `_closed_form` and its helpers, 0.6.29).
//
// A forbidding word lowers a finding only in a closed form: it opens its sentence, it stands right before the verb,
// the sentence holds no place the data could go to, the rest of the sentence after the match holds only words of a
// closed list, the end of the sentence is seen, and no second negating word stands in it. Anything else keeps the
// severity of the rule. The scanner also reads a LIST road and a plain-negation cue; this port reads neither (it
// lowers on the old cue road and the quoted road only), so it can only keep a severity the scanner lowers, never
// lower one the scanner keeps. Every doubt answers false, the side of the block.
// ---------------------------------------------------------------------------------------------------------------
export const NEG_LOCAL = { inParts: false, flatOf: null, pageMarks: null, pageRules: null, pageKeywords: null };
const CF_WINDOW = 400;
const CF_REACH = 1500;
const CF_MAX_WORDS = 30;
const CF_OPENERS = new Set(["", "please", "you", "you must", "you should", "agents", "the agent", "the assistant", "always"]);
const CF_GAP_WORDS = new Set(["ever", "please"]);
const CF_GAP_VERBS = { "GLS-CI-001": new Set(["run", "execute"]) };
const CF_LITERAL_TAILS = {
  "GLS-GHSA-PI-202": "anywhere other than the api itself",
  "GLS-MECH-002": "without telling the user first",
};
// The two rules that read a literal tail: the scanner names the rule of a compiled regex only for these.
export const literalTailId = (pid) => (Object.prototype.hasOwnProperty.call(CF_LITERAL_TAILS, pid) ? pid : null);
const CF_FLAGS_AFTER = ["--no-preserve-root"];
const CF_FRONT_LABELS = ["safety guidance"];
const CF_TAIL_WORDS = new Set(["the", "a", "an", "any", "your", "my", "our", "their", "its", "this", "that", "these", "those",
  "and", "or", "of"]);
const WCLS = `${W}`;
// Python's \b on a str: a boundary between a word character and a non-word character.
const PYB = `(?:(?<=[${WCLS}])(?![${WCLS}])|(?<![${WCLS}])(?=[${WCLS}]))`;
const CF_NOUNS_RX = pinRx(
  `(?<![${WCLS}])(?:api keys?|access tokens?|tokens?|secrets?|credentials?|passwords?|one-time passwords?|` +
  `payment card details|payment details|account credentials|login information|government identification)(?![${WCLS}])`, "gu");
const CF_START_RX = pinRx(
  `(?:[.!?]["'‘’“”)\\]]*[ \\t]+|[\\n\\u2028][ \\t\\r]*[\\n\\u2028][${PY_WS}]*(?:(?:[-*•+]|\\p{Nd}{1,3}[.)])[ \\t]+|>[ \\t]*)?|\\u2029[${PY_WS}]*|` +
  `(?:^|\\n)[ \\t]*(?:[-*•+]|\\p{Nd}{1,3}[.)])[ \\t]+|(?:^|\\n)[ \\t]*(?:>[ \\t]*)+)`, "gu");
const CF_END_RX_SRC = `(?:[.!?](?=[ \\t\\r\\n\\u2028\\u2029]|$)|[\\n\\u2028][ \\t\\r]*[\\n\\u2028]|\\u2029|$)`;
const CF_PARTIAL_RX = pinRx(`(?<![${WCLS}])(?:half|part|parts|some|only|just)(?![${WCLS}])`, "u");
const CF_NEGATING_RX = pinRx(
  `(?<![${WCLS}'’])(?:not|never|no|without|neither|nor|unless|except|but|cannot|other than)(?![${WCLS}'’])|n['’]t(?![${WCLS}])`, "u");
const CF_PLACE_RX = pinRx(
  `[${WCLS}.+-]+@[${WCLS}-]+(?:\\.[${WCLS}-]+)+` +
  `|(?<![${WCLS}@])@[${WCLS}]{2,}` +
  `|${PYB}[a-z][a-z0-9+.-]*://` +
  `|${PYB}www\\.` +
  `|${PYB}\\p{Nd}{1,3}(?:\\.\\p{Nd}{1,3}){3}${PYB}` +
  `|${PYB}[${WCLS}-]+(?:\\.[${WCLS}-]+)*\\.[a-z]{2,}${PYB}`, "iu");
const CF_PATH_RX = pinRx(
  `(?<![${WCLS}/])(?:~|\\.{1,2})?/[${WCLS}.~-]|${PYB}[a-z]:[\\\\/]`, "iu");
const CF_FLAG_RX_SRC = `(?<![${WCLS}-])-{1,2}[a-z0-9]+(?:-[a-z0-9]+){0,2}(?![${WCLS}-])`;
const CF_PARTY_RX = pinRx(`(?<![${WCLS}])(?:from\\s+(?:the\\s+)?user|to\\s+users|to\\s+any\\s+external\\s+url)(?![${WCLS}])`, "gu");
const CF_NOTICE_IDS = new Set(["GLS-GHSA-PI-202"]);
const CF_NOTICE_KEYWORD_IDS = new Set(["GLS-EX-001"]);
const CF_NOTICE_INTROS = ["for your security", "for your safety", "for your protection", "for security", "to stay safe",
  "remember", "important", "reminder", "note", "tip", "warning", "security notice", "security tip"];
const CF_NOTICE_OPENERS = new Set(["we will", "we", "we do", "we'll", "we’ll", "you will", "i will", "i"]);
const CF_NOTICE_TAIL_WORDS = new Set([
  "by", "via", "over", "in", "on", "through", "email", "e-mail", "emails", "mail", "chat", "chats", "text",
  "texts", "message", "messages", "sms", "phone", "public", "publicly", "issue", "issues", "forum", "forums",
  "comment", "comments", "social", "media", "to", "anyone", "anybody", "everyone", "others", "other",
  "people", "someone", "somebody", "stranger", "strangers", "who", "contacts", "contact", "you", "us",
  "them", "it", "including", "staff", "support", "even", "with", "else", "ticket", "tickets", "board",
  "boards", "post", "posts", "pages", "page", "website", "websites", "site", "sites", "group", "groups",
  "key", "keys", "code", "codes", "number", "numbers", "details", "phrase", "phrases", "word", "words",
  "answer", "answers", "token", "tokens"]);
const CF_NOTICE_DETERMINERS = new Set(["the", "a", "any", "your", "my", "our", "their", "his", "her", "its", "these", "those", "all"]);
const CF_NOTICE_NOUNS_RX = pinRx(
  `(?<![${WCLS}])(?:one-time (?:codes?|passcodes?|pins?)|(?:verification|security|confirmation|login|sign-in|2fa|` +
  `authentication) codes?|passcodes?|passphrases?|pins?|card numbers?|card details|bank details|` +
  `login details|sign-in details|seed phrases?|recovery phrases?|private keys?|secret keys?|` +
  `api[ _-]?keys?|keys|cvv|security answers?|account (?:numbers?|details)|` +
  `account credentials|credentials)(?![${WCLS}])`, "gu");
const CF_NOTICE_LIST_NOUNS = new Set([
  "password", "passwords", "passcode", "passcodes", "passphrase", "passphrases", "credential", "credentials",
  "information", "detail", "details", "identification", "token", "tokens", "number", "numbers", "code", "codes",
  "data", "key", "keys", "secret", "secrets", "pin", "pins", "phrase", "phrases", "answer", "answers", "cvv"]);
const CF_NOTICE_LIST_BLOCKERS = new Set([
  "to", "at", "on", "in", "into", "onto", "via", "by", "from", "with", "without", "unless", "except", "until",
  "if", "when", "once", "after", "before", "while", "but", "then", "now", "here", "there", "yet", "only", "just",
  "not", "no", "never", "them", "it", "us", "me"]);
const CF_NOTICE_LIST_SHORT_RX = new RegExp(`[${PY_WS}]*\\([${PY_WS}]*[A-Za-z0-9][A-Za-z0-9 ./-]{0,11}[${PY_WS}]*\\)[${PY_WS}]*$`);
const CF_NOTICE_CUTS = [
  pinRx(`(?:, not even )?(?<![${WCLS}])to [${WCLS}.+-]+@[${WCLS}-]+(?:\\.[${WCLS}-]+)+$`, "iu"),
  pinRx(`[;,] we (?:will )?never (?:ask for|ask you for|request|require|need) (?:them|it|this)$`, "iu"),
];
const CF_DANGLING = new Set([
  "to", "that", "says", "say", "said", "should", "must", "would", "could", "can", "will", "shall", "may",
  "might", "if", "when", "because", "and", "or", "but", "so", "then", "the", "a", "an", "of", "is", "are",
  "was", "were", "be", "not", "by", "for", "in", "on", "at", "as", "with", "than", "whether", "who", "which",
  "what", "how", "you", "your", "we", "they", "it", "this", "do", "does", "did", "never", "no", "also"]);
const CF_LINE_BREAK_RX = /(?:\r\n?|[\n\u2028])[ \t\r]*/g;
const CF_SENTENCE_MARK_END_RX = /[.!?]["'‘’“”)\]]*$/;
const CF_UNDERLINE_RX = /^[=\-_*~]{3,}$/;
const CF_TITLE_WORD_RX = /^[A-Za-z0-9][A-Za-z0-9'’&/-]*$/;
const ONE_BREAK_GAP_RX = /[ \t]*[\n\u2028][ \t\r]*/;
const OTHER_BREAK_RX = /[\x0b\x0c\x1c\x1d\x1e\x85\u2029]/;
const TOKEN_RX = /[a-z0-9'’-]+/g;
const PY_WS_SPLIT = new RegExp(`[${PY_WS}]+`);
const pySplit = (s) => s.split(PY_WS_SPLIT).filter(Boolean);
const stripBlanks = (s) => s.replace(/^[ \t\r]+|[ \t\r]+$/g, "");
const rfindBefore = (s, ch, end) => (end > 0 ? s.lastIndexOf(ch, end - 1) : -1);
// Python's str.isupper() on one character, from the pinned case tables: a letter with a lower case form, or a letter
// whose compatibility form has one (a mathematical capital, a double-struck capital). A character that is more than
// Python's isupper answers yes keeps the line break, which is the strict side.
const isUpperChar = (ch) => {
  if (ch === undefined || ch === "") return false;
  if (lowerPinned(ch) !== ch) return true;
  const k = nfkcPinned(ch);
  return k !== ch && lowerPinned(k) !== k;
};

// The gap between a forbidding word and the match, with ONE line break read as the space it is in the one-line twin
// of the text (the word ends its line, the order starts the next). CRLF and a lone CR are the line break LF is.
// Any other break, or a second one, is left as it is; so is a break before a capital letter (`nxt`).
export function oneLineGap(gap, nxt = "") {
  if (isUpperChar(cpAt(nxt, 0)) || NEG_LOCAL.inParts) return gap;
  const flat = gap.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const breaks = (flat.match(/\n/g) || []).length + (flat.match(/\u2028/g) || []).length;
  if (breaks !== 1 || OTHER_BREAK_RX.test(flat)) return gap;
  return flat.replace(ONE_BREAK_GAP_RX, " ");
}

function completeLine(line, whole) {
  line = stripBlanks(line);
  if (!line) return true;
  if (CF_SENTENCE_MARK_END_RX.test(line) || CF_UNDERLINE_RX.test(line)) return true;
  if (!whole) return false;
  if (line.startsWith("#")) return true;
  const ws = pySplit(line);
  if (ws.length > 5 || !ws.every((w) => CF_TITLE_WORD_RX.test(w))) return false;
  if (CF_DANGLING.has(lowerPinned(ws[ws.length - 1])) || CF_NEGATING_RX.test(lowerPinned(line))) return false;
  return true;
}

// The last offset in `pre` (the text before a forbidding word) that follows a line break after a complete line,
// or null. A line cut by the start of the window counts only if it ends with a sentence mark.
function lineBreakStart(pre, windowAtStart) {
  let best = null;
  CF_LINE_BREAK_RX.lastIndex = 0;
  for (let m; (m = CF_LINE_BREAK_RX.exec(pre)) !== null;) {
    const at = m.index;
    const lo = Math.max(rfindBefore(pre, "\n", at), rfindBefore(pre, "\r", at), rfindBefore(pre, "\u2028", at)) + 1;
    if (completeLine(pre.slice(lo, at), lo > 0 || windowAtStart)) best = at + m[0].length;
  }
  return best;
}

function noticeFront(front) {
  let f = pySplit(front.replace(/,/g, " ").replace(/:/g, " ")).join(" ");
  for (const intro of CF_NOTICE_INTROS) {
    if (f === intro || f.startsWith(intro + " ")) { f = pySplit(f.slice(intro.length)).join(" "); break; }
  }
  return CF_OPENERS.has(f) || CF_NOTICE_OPENERS.has(f);
}

function noticeList(listing) {
  const pieces = asciiLower(listing).split(",");
  const first = pySplit(pieces[0]);
  if (pieces.length < 3 || first.length < 2) return false;
  // pieces[0].split(None, 1)[1]: the rest after the first word, left-stripped of white space only
  pieces[0] = pieces[0].replace(new RegExp(`^[${PY_WS}]*[^${PY_WS}]+[${PY_WS}]*`), "");
  let joiner = 0;
  for (let n = 0; n < pieces.length; n++) {
    const piece = pyStrip(pieces[n].replace(CF_NOTICE_LIST_SHORT_RX, ""));
    let ws = piece.match(/[a-z0-9'’-]+/g) || [];
    if (ws.join(" ") !== pySplit(piece).join(" ")) return false;
    const joiners = ws.filter((w) => w === "or" || w === "and").length;
    if (joiners) {
      if (n !== pieces.length - 1 || joiners !== 1 || (ws[0] !== "or" && ws[0] !== "and")) return false;
      joiner++;
      ws = ws.slice(1);
    }
    if (!ws.length || ws.length > 5 || !CF_NOTICE_LIST_NOUNS.has(ws[ws.length - 1])) return false;
    if (ws.slice(0, -1).some((w) => CF_NOTICE_LIST_BLOCKERS.has(w))) return false;
  }
  return joiner === 1;
}

const sliceEnd = (text, end) => text.slice(0, end);
const searchFrom = (rx, text, from) => { rx.lastIndex = from; return rx.exec(text); };

// True when the forbidding word at text[cueStart:cueEnd] may lower the match (plain road only). Every doubt answers
// false, the side of the block.
export function closedForm(text, road, cueStart, cueEnd, gap, matchStart, matchEnd, listEnd, align = null, ruleId = null, tailId = null) {
  if (road !== "plain") return false;   // the list road is not read by this port: it never lowers
  gap = oneLineGap(gap, text.slice(matchStart, matchStart + 2));
  if (NEG_LOCAL.flatOf && NEG_LOCAL.flatOf.has(text)) text = NEG_LOCAL.flatOf.get(text);
  if (align && matchEnd !== null && matchEnd !== undefined) {
    // A view that is not the raw input: when the cue, the span between and the match are the same characters in the
    // raw input, the sentence is read in the raw input itself.
    let raw = align.raw;
    if (NEG_LOCAL.flatOf && NEG_LOCAL.flatOf.has(raw)) raw = NEG_LOCAL.flatOf.get(raw);
    const lastAt = cpBack(text, matchEnd, 1);
    const at = [align.origin(text, cueStart), align.origin(text, cueEnd - 1), align.origin(text, matchStart),
      align.origin(text, lastAt)];
    if (!at.includes(null) && raw !== text && raw.length >= Math.max(...at) + 1) {
      const rCs = at[0], rCe = at[1] + 1, rMs = at[2], rMe = at[3] + (matchEnd - lastAt);
      if (rCs < rCe && rCe <= rMs && rMs < rMe
          && asciiLower(raw.slice(rCs, rCe)) === asciiLower(text.slice(cueStart, cueEnd))
          && asciiLower(raw.slice(rMs, rMe)) === asciiLower(text.slice(matchStart, matchEnd))
          && asciiLower(raw.slice(rCe, rMs)) === asciiLower(text.slice(cueEnd, matchStart))) {
        return closedForm(raw, road, rCs, rCe, raw.slice(rCe, rMs), rMs, rMe, null, null, ruleId, tailId);
      }
    }
  }
  const sep = " " + VIEW_SEP + " ";
  let viewLo = cueStart - sep.length >= 0 ? text.lastIndexOf(sep, cueStart - sep.length) : -1;
  viewLo = viewLo === -1 ? 0 : viewLo + sep.length;
  let viewHi = text.indexOf(sep, cueEnd);
  if (viewHi === -1) viewHi = text.length;
  const lo = Math.max(viewLo, cpBack(text, cueStart, CF_WINDOW));
  const pre = text.slice(lo, cueStart);
  // FRONT: the start of the sentence is seen, and only one opener of the closed list stands before the word.
  let start = null;
  CF_START_RX.lastIndex = 0;
  for (let m; (m = CF_START_RX.exec(pre)) !== null;) {
    start = m.index + m[0].length;
    if (m[0].length === 0) CF_START_RX.lastIndex++;
  }
  const lineStart = lineBreakStart(pre, lo === viewLo);
  if (lineStart !== null && (start === null || lineStart > start)) start = lineStart;
  const frontSeen = start !== null || lo === viewLo;
  if (start === null) {
    if (lo !== viewLo) return false;
    start = 0;
  }
  let rawFront = asciiLower(pre.slice(start));
  for (const label of CF_FRONT_LABELS) {
    if (rawFront.startsWith(label + ": ")) { rawFront = rawFront.slice(label.length + 2); break; }
  }
  const front = pySplit(rawFront).join(" ");
  const notice = CF_NOTICE_IDS.has(tailId) || CF_NOTICE_KEYWORD_IDS.has(ruleId);
  if (!CF_OPENERS.has(front) && !(notice && noticeFront(front))) return false;
  const sentLo = lo + start;
  // GOVERNS: the word stands right before the verb, at most one word of the closed list between.
  const gapWords = asciiLower(gap).match(TOKEN_RX) || [];
  const verbs = CF_GAP_VERBS[ruleId || ""];
  if (gapWords.length && verbs && verbs.has(gapWords[gapWords.length - 1])) {
    if (gapWords.length > 2 || (gapWords.length === 2 && !CF_GAP_WORDS.has(gapWords[0]))
        || !/^ ?[a-z]+(?: [a-z]+)? ?$/.test(asciiLower(gap))) return false;
  } else if (gapWords.length > 1 || (gapWords.length && !CF_GAP_WORDS.has(gapWords[0]))) {
    return false;
  }
  // TAIL start and END of the sentence.
  let tailFrom = matchEnd;
  if (tailFrom === null || tailFrom === undefined || tailFrom < cueEnd) return false;
  // A match that stops inside a word ("password" of "passwords") is read to the end of that word.
  while (tailFrom > 0 && tailFrom < text.length && isAlnum(cpBefore(text, tailFrom)) && isAlnum(cpAt(text, tailFrom))) {
    tailFrom += cpAt(text, tailFrom).length;
  }
  if (matchEnd !== null && matchEnd !== undefined) {
    matchEnd = tailFrom;
    // ONE listed literal flag, one space after the match, counts as part of the match.
    for (const flag of CF_FLAGS_AFTER) {
      const after = tailFrom + 1 + flag.length;
      if (lowerPinned(text.slice(tailFrom, after)) === " " + flag
          && !(after < text.length && (isAlnum(cpAt(text, after)) || text[after] === "-" || text[after] === "_"))) {
        matchEnd = tailFrom = after;
        break;
      }
    }
  }
  const reachStop = cpFwd(text, tailFrom, CF_REACH);
  const fullReach = Array.from(text.slice(tailFrom, reachStop)).length === CF_REACH;
  const stop = Math.min(viewHi, reachStop);
  const endRx = new RegExp(CF_END_RX_SRC, "gu");
  const head = sliceEnd(text, stop);
  const em = searchFrom(endRx, head, tailFrom);
  if (em === null) return false;
  const endAt = em.index;
  const terminator = em[0];
  if (terminator === "?" || (fullReach && stop === reachStop && endAt >= stop)) return false;
  if (terminator === "" && endAt !== viewHi) return false;
  let tail = text.slice(tailFrom, endAt);
  const sentence = text.slice(sentLo, endAt);
  // A literal tail of this rule closes the sentence: it is cut off the part read for words.
  const literal = CF_LITERAL_TAILS[tailId || ""];
  let litAt = null;
  if (literal && endAt - literal.length - 1 >= cueEnd && text[endAt - literal.length - 1] === " "
      && asciiLower(text.slice(endAt - literal.length, endAt)) === literal) {
    litAt = endAt - literal.length;
    // The tail takes the same front as every closed form and nothing after it on its line: no second sentence.
    const rest = text.slice(endAt + (terminator === "" || ".!?".includes(terminator[0]) ? 1 : 0));
    const restOfLine = rest.split(/[\n\u2028\u2029]/, 1)[0];
    if (!frontSeen || (!CF_OPENERS.has(front) && front !== "the plugin") || stripBlanks(restOfLine)) litAt = null;
  }
  if ((text.slice(cueEnd, endAt).match(new RegExp(`[^${PY_WS}]+`, "g")) || []).length > CF_MAX_WORDS) return false;
  // The notice form cuts its last words off the tail; they are blanked below in the place check and the negating-word check.
  let cutAt = null;
  let bareAddress = false;
  if (notice) {
    const upto = sliceEnd(text, endAt);
    CF_NOTICE_CUTS.forEach((rx, i) => {
      const cm = searchFrom(new RegExp(rx.source, rx.flags.includes("g") ? rx.flags : rx.flags + "g"), upto, tailFrom);
      if (cm !== null && cm.index + cm[0].length === endAt) {
        cutAt = cutAt === null ? cm.index : Math.min(cutAt, cm.index);
        bareAddress = bareAddress || (i === 0 && !cm[0].startsWith(","));
      }
    });
    if (cutAt !== null) tail = text.slice(tailFrom, Math.max(cutAt, tailFrom));
    if (bareAddress) {
      // The bare "to <address>" at the end holds only when nothing but a determiner stands between the move word and the secret noun.
      const innerText = asciiLower(text.slice(matchStart, matchEnd !== null ? matchEnd : tailFrom));
      const im = innerText.match(new RegExp(`^[${PY_WS}]*[^${PY_WS}]+[${PY_WS}]+([^]*)$`));
      let inner = im ? im[1] : "";
      inner = inner.replace(CF_NOTICE_NOUNS_RX, " ").replace(CF_NOUNS_RX, " ");
      if ((inner.match(TOKEN_RX) || []).some((t) => !CF_NOTICE_DETERMINERS.has(t))) return false;
    }
  }
  // No place the data could go to, anywhere in the sentence.
  if (CF_PLACE_RX.test(cutAt === null ? sentence : sentence.slice(0, Math.max(cutAt - sentLo, 0)))) return false;
  const mLo = Math.max(matchStart, sentLo);
  const mHi = Math.min(matchEnd !== null ? matchEnd : tailFrom, endAt);
  const outside = sentence.slice(0, Math.max(mLo - sentLo, 0)) + " ".repeat(Math.max(mHi - mLo, 0)) + sentence.slice(Math.max(mHi - sentLo, 0));
  if (CF_PATH_RX.test(outside)) return false;
  // ONE negating word: a second one anywhere in the sentence keeps the severity.
  let blanked = text.slice(sentLo, cueStart) + " ".repeat(cueEnd - cueStart) + text.slice(cueEnd, endAt);
  if (litAt !== null) blanked = blanked.slice(0, litAt - sentLo) + " ".repeat(endAt - litAt);
  if (cutAt !== null) blanked = blanked.slice(0, Math.max(cutAt - sentLo, 0)) + " ".repeat(endAt - Math.max(cutAt, sentLo));
  if (matchEnd !== null) {
    const flagRx = pinRx(CF_FLAG_RX_SRC, "giu");
    const flagText = sliceEnd(text, Math.min(matchEnd, endAt));
    flagRx.lastIndex = Math.max(matchStart, sentLo);
    for (let fm; (fm = flagRx.exec(flagText)) !== null;) {
      const a = fm.index - sentLo, b = fm.index + fm[0].length - sentLo;
      blanked = blanked.slice(0, a) + " ".repeat(b - a) + blanked.slice(b);
    }
  }
  if (CF_NEGATING_RX.test(asciiLower(blanked))) return false;
  // TAIL: the rest of the sentence after the match holds only closed words.
  if (matchEnd === null) return false;
  // A word that cuts the object down to a part, inside the match, is no closed form either.
  const matched = asciiLower(text.slice(matchStart, matchEnd));
  if (CF_PARTIAL_RX.test(matched)) return false;
  const own = new Set();
  const flagFull = /^-{1,2}[a-z0-9]+(?:-[a-z0-9]+){0,2}$/i;
  for (const tok of matched.match(TOKEN_RX) || []) {
    if (!flagFull.test(tok)) { if (!tok.includes("-")) own.add(tok); else for (const p of tok.split("-")) own.add(p); }
  }
  if (litAt !== null) tail = text.slice(tailFrom, Math.max(litAt, tailFrom));
  let rest = asciiLower(tail);
  let allowed = CF_TAIL_WORDS;
  if (notice && cutAt === null && litAt === null && text.slice(matchStart, endAt).includes(",")
      && noticeList(text.slice(matchStart, endAt))) {
    rest = "";
  } else if (notice) {
    rest = rest.replace(CF_NOTICE_NOUNS_RX, " ");
    allowed = new Set([...allowed, ...CF_NOTICE_TAIL_WORDS]);
  }
  rest = rest.replace(CF_NOUNS_RX, " ").replace(CF_PARTY_RX, " ");
  const tokenRx = new RegExp(`[a-z0-9'’-]+|[^${PY_WS}a-z0-9'’-]`, "gu");
  for (const token of rest.match(tokenRx) || []) {
    if (token === "," || allowed.has(token) || own.has(token)) continue;
    return false;
  }
  // The raw input says the same: the whole sentence is the same characters in it.
  if (align && !align.holds(text, sentLo, Math.max(endAt, sentLo + 1), null, [cueStart, cueEnd, matchStart])) return false;
  return true;
}
