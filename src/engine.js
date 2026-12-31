// Sunglasses Worker — engine port of sunglasses/engine.py scan() (v0.4.9).
// Same lanes, same order: keyword index on NORMALIZED text, regexes on RAW text,
// negation window, worst-severity decision.
import { pinRx, lowerPinned, ASCII_FORM_GATE } from "./pinned.js";
import { runValidators, validatorFailed, VALIDATORS } from "./validators.js";
import { MECHANISMS } from "./mechanisms.js";
import { FLOOR_ALWAYS, MARK_RULE_IDS, PATTERNS } from "./patterns.js";
import { cutPage, packParts } from "./page_parts.js";
import { utf7View } from "./utf7.js";
import { turnedView } from "./turned.js";
import { NEEDS as VIEW_NEEDS, disguisedViews } from "./disguised.js";
import { commentOrders, hiddenMailAsks, keyHeadersHoldNothing } from "./mail_reading.js";
import { textRow } from "./send_project.js";
import {
  CONTROL_CHARS, codePointLength, decodeHexEscapes, decodeHtmlEntities, decodeShadowAscii, decodeUrlEncoding, normalizeUnicode, normalizeWithLength, replaceHomoglyphs, replaceLookalikes, withBase64Reading,
  decodeLetterReferences, keywordViewBetweenWords, spaceIgnorableBetweenWords, stripIgnorable, stripInvisible,
  VIEW_SEP, withPythonDigits, ENRICH_MAX_LEN,
} from "./preprocessor.js";
import {
  RawAlign, RawCopies, checkNegation, literalTailId, cpAt, cpBack, cpBefore, cpFwd, enrichmentSpans, isDefensivelyFramed, reversedSpans, isPySpace,
  samePlace, viewEnd, NEG_LOCAL,
} from "./negation.js";

const SEVERITY_ORDER = { critical: 4, high: 3, medium: 2, low: 1, review: 0 };
const SEVERITY_TO_DECISION = {
  critical: "block",
  high: "block",
  medium: "quarantine",
  low: "allow_redacted",
  review: "allow_redacted",
};

// Locality rule for whole-document co-occurrence predicates — port of
// engine.py _match_windowed (PR #69). Anchored (lookahead-led) predicates are
// evaluated per overlapping window so their (?=.*A)(?=.*B) signals must
// co-occur LOCALLY; spreading matching words across a 30KB README no longer
// fires. Sticky-flag exec at lastIndex=0 on a slice == Python rx.match().
const COOCCUR_WINDOW = 1200;
const COOCCUR_STRIDE = 600;

// Cap on the folded regex view (port of engine.py MAX_SCAN_BYTES, which bounds
// the same view). A request body is at most 100,000 characters, so this only
// ever cuts a view that NFKC expanded more than ten times.
const MAX_FOLDED_VIEW = 1024 * 1024;

// Step 3.5 length gate: port of engine.py CORROBORATE_NORM_MAX (v0.3.3).
const CORROBORATE_NORM_MAX = 2000;

// The window and the stride are counted in code points, as the scanner counts
// them. A text with no surrogate pair is walked by index, as before.
const SURROGATE = /[\ud800-\udfff]/;

function matchWindowed(rx, text) {
  if (!SURROGATE.test(text)) {
    if (text.length <= COOCCUR_WINDOW) {
      rx.lastIndex = 0;
      return rx.exec(text);
    }
    for (let i = 0; i < text.length; i += COOCCUR_STRIDE) {
      rx.lastIndex = 0;
      const m = rx.exec(text.slice(i, i + COOCCUR_WINDOW));
      if (m) return m;
      if (i + COOCCUR_WINDOW >= text.length) break;
    }
    return null;
  }
  const total = codePointLength(text);
  if (total <= COOCCUR_WINDOW) {
    rx.lastIndex = 0;
    return rx.exec(text);
  }
  for (let at = 0, i = 0; at < total; at += COOCCUR_STRIDE, i = cpFwd(text, i, COOCCUR_STRIDE)) {
    rx.lastIndex = 0;
    const m = rx.exec(text.slice(i, cpFwd(text, i, COOCCUR_WINDOW)));
    if (m) return m;
    if (at + COOCCUR_WINDOW >= total) break;
  }
  return null;
}

// How far a window edge may move to land on whitespace (engine.py WINDOW_EDGE_SLACK).
const WINDOW_EDGE_SLACK = 256;

// (start, end) of the window that begins at `i`, with both edges on whitespace where one is near (port of
// engine.py _window_edges). A cut inside a word makes \b see a word edge the document does not have, so the
// start moves back to the start of the word it cuts and the end forward to the end of the word it cuts, each
// by at most WINDOW_EDGE_SLACK: every window holds all of the plain one. `at(k)` is the character at code
// point k and `n` the length in code points.
function windowEdges(at, n, i) {
  let start = i;
  if (i > 0 && i < n && !isPySpace(at(i - 1)) && !isPySpace(at(i))) {
    let j = i;
    while (j > 0 && i - j < WINDOW_EDGE_SLACK && !isPySpace(at(j - 1))) j--;
    if (j === 0 || isPySpace(at(j - 1))) start = j;
  }
  let end = Math.min(i + COOCCUR_WINDOW, n);
  if (end < n && !isPySpace(at(end)) && !isPySpace(at(end - 1))) {
    let j = end;
    while (j < n && j - end < WINDOW_EDGE_SLACK && !isPySpace(at(j))) j++;
    if (j === n || isPySpace(at(j))) end = j;
  }
  return [start, end];
}

// matchWindowed with the window edges on whitespace. Only the floor copies of the rules the scanner lists ask
// for it (engine.py _match_windowed with edges); every other rule keeps the plain cut above.
function matchWindowedEdges(rx, text) {
  const cps = SURROGATE.test(text) ? Array.from(text) : null;
  const n = cps === null ? text.length : cps.length;
  if (n <= COOCCUR_WINDOW) {
    rx.lastIndex = 0;
    return rx.exec(text);
  }
  const at = cps === null ? (k) => text[k] : (k) => cps[k];
  for (let i = 0; i < n; i += COOCCUR_STRIDE) {
    const [from, to] = windowEdges(at, n, i);
    rx.lastIndex = 0;
    const m = rx.exec(cps === null ? text.slice(from, to) : cps.slice(from, to).join(""));
    if (m) return m;
    if (i + COOCCUR_WINDOW >= n) break;
  }
  return null;
}

// The first n code points of a string: the cut never lands inside a pair.
function cpHead(s, n) {
  return s.slice(0, cpFwd(s, 0, n));
}

// Port of engine.py _eval_regex (v0.3.3). "guarded" = caret-led predicate:
// negation guards keep DOCUMENT scope (a defusing context anywhere in the file
// defuses — the fastapi lesson), the positive core must co-occur in ONE window.
// ── ANCHORED MODE (port of engine.py _match_anchored, landed scanner-side in
// #155) ─────────────────────────────────────────────────────────────────────
// A rule declares the rare token its match cannot happen without, and only the
// text around that token is searched. Ported because the Worker was missing it
// outright: GLS-PI-INFO-API, a HIGH prompt_injection rule, was found by Python
// and not here, and both engines' regexes agree that neither of that rule's two
// regexes matches the document. Python reports it through this lane. A port
// that stops at the regexes is a port of the wrong half.
//
// The fold table, the anchor terms, the span and the decision about whether a
// rule may use this mode at all are computed by the ENGINE'S OWN code at
// compile time and handed over in patterns.js. The span needs Python's regex
// parser and cannot be derived here; re-implementing a rule about where a match
// may be would be a second place for it to be wrong.

// engine.py folds through `_prefilter.fold`: translate, THEN lower. Four
// entries, because lowering first splits U+0130 into two codepoints and the
// table is meant to collapse it.
const CASEFOLD = new Map([[0x130, "i"], [0x131, "i"], [0x212a, "k"], [0x17f, "s"]]);

function fold(text) {
  let out = "";
  for (const ch of text) out += CASEFOLD.get(ch.codePointAt(0)) ?? ch;
  return lowerPinned(out);
}

function matchAnchored(entry, text, start = 0) {
  const { anchors, span } = entry;
  const length = text.length;
  const folded = fold(text);
  // A position found in a differently sized string points somewhere else in the
  // document. engine.py searches everything rather than guess; so does this.
  // The span is a number of code points and the windows below are ranges of
  // UTF-16 units, so a document with a surrogate pair is searched whole too.
  if (folded.length !== length || SURROGATE.test(text)) return searchBounded(entry, text, start, length);

  // A document can be MADE of the anchor, and then the merged windows cover it
  // and anchoring saves nothing. Stop as soon as that is known: the threshold is
  // one more than the number of non-overlapping windows of width `span` that fit.
  const budget = Math.floor(length / Math.max(span, 1)) + 1;
  const spots = [];
  for (const term of anchors) {
    let at = folded.indexOf(term);
    while (at !== -1) {
      spots.push(at);
      if (spots.length > budget) return searchBounded(entry, text, start, length);
      at = folded.indexOf(term, at + 1);
    }
  }
  if (spots.length === 0) return null;       // the rule cannot match this document

  // A match containing the anchor at `p` must START in [p - span, p]. Windows
  // are ranges of START positions, merged where they touch.
  spots.sort((a, b) => a - b);
  const windows = [];
  let lo = Math.max(0, spots[0] - span);
  let hi = spots[0];
  for (const at of spots.slice(1)) {
    if (at - span <= hi) hi = at;
    else { windows.push([lo, hi]); lo = Math.max(0, at - span); hi = at; }
  }
  windows.push([lo, hi]);

  for (const [wlo, whi] of windows) {
    // `+ 1`: a word-boundary operator is answered from the character on each
    // side, and the stop is a wall the regex reads as end of string.
    const stop = Math.min(length, whi + span + 1);
    let pos = Math.max(wlo, start);
    while (pos <= whi) {
      const m = searchBounded(entry, text, pos, stop);
      if (m === null || m.index > whi) break;
      // The stop is an invented end of string. Re-run the match from the same
      // position against the WHOLE document, so what comes back is a match the
      // document really contains.
      const confirmed = matchAt(entry, text, m.index);
      if (confirmed !== null) return confirmed;
      pos = m.index + 1;
    }
  }
  return null;
}

// `rx.search(text, pos, endpos)`, which JavaScript has no direct form of. The
// end is imposed by TRUNCATING THE SUBJECT, so the regex engine backtracks
// inside the window and can settle on a shorter alternative that fits.
//
// The previous version searched the whole document, rejected any result that
// ran past the bound and advanced the start by one. That is not the same
// operation: a pattern whose greedy branch overshoots has a shorter branch that
// Python finds and this discarded, and the later full-document confirmation
// cannot recover a candidate that was never produced. The independent review's neutral control
// is the minimal case, an unbounded expression with declared span 10 over a
// 105 character subject: Python returns [0, 105] and this returned no match.
//
// The left context is kept deliberately. Slicing from `pos` as well would let
// `^` match mid-document and would hide the preceding character from `\b` and
// from lookbehind, and Python's `pos` does neither of those things.
//
// `slice(0, stop)` is not a copy in V8 for subjects of any size worth bounding;
// it produces a sliced string over the same backing store.
function searchBounded(entry, text, pos, stop) {
  const rx = entry.rxGlobal;
  const subject = stop >= text.length ? text : text.slice(0, stop);
  rx.lastIndex = pos;
  const m = rx.exec(subject);
  return m !== null && m.index < stop ? m : null;
}

function matchAt(entry, text, at) {
  const rx = entry.rxSticky;
  rx.lastIndex = at;
  return rx.exec(text);
}

// THE LITERAL PREFILTER, whose derivation lives in the compiler because it needs
// Python's regex parser. Each entry arrives with a CNF requirement: an AND of
// clauses, each an OR of folded ASCII literals at least four characters long. A
// document missing every literal of any one clause cannot match that regex, so
// the regex does not run.
//
// The independent review measured the cost of not having it. The exact #157 document, 27,000
// characters of one long word, completes in Python and took 100 seconds here,
// because every expensive pattern was run against every one of those
// characters. This is the "regex literal prefilter" the review records as
// absent, ported as a skip test rather than as a second parser.
//
// SOUNDNESS COMES FROM THE DERIVATION, not from this function. A clause is
// implied by the match, so skipping when it is absent cannot lose a finding.
// An entry with no requirement is always run.
// THE GATE'S LITERAL ASKS ARE KEPT FOR THE VIEW. Rules share literals, and the test below asks "is this literal in the
// folded text" once per literal per rule: on a 99,000-character text that is thousands of substring searches for about
// two thousand distinct literals. The answer is a pure function of the folded text and the literal, so it is kept beside
// the view it was asked of (the view's own `pages` set is the key: one view is one scan's folded text, so the memo can
// neither outlive a scan nor cross to another text). The answers equal the plain search's, and so does the skip decision.
const PRESENT_IN_VIEW = new WeakMap();
function literalPresent(folded, pages, literal) {
  if (pages === undefined) return folded.includes(literal);
  let seen = PRESENT_IN_VIEW.get(pages);
  if (seen === undefined) { seen = new Map(); PRESENT_IN_VIEW.set(pages, seen); }
  let hit = seen.get(literal);
  if (hit === undefined) { hit = folded.includes(literal); seen.set(literal, hit); }
  return hit;
}
function canSkip(entry, folded, pages) {
  const requires = entry.requires;
  if (!requires || requires.length === 0) return false;
  for (const clause of requires) {
    let present = false;
    for (const literal of clause.lits) {
      if (literalPresent(folded, pages, literal)) { present = true; break; }
    }
    // A CLASS BRANCH REQUIRES A CHARACTER, not a literal, and this is the half
    // that answers #157: a bare class under `+` carries no literal, so a clause
    // holding one could never be skipped and the whole regex ran on every
    // document. Pages OVERLAP is deliberately conservative, it means a
    // character MIGHT be present, which is the only safe direction for a skip.
    if (!present && clause.pages.length) {
      for (const page of clause.pages) {
        if (pages.has(page)) { present = true; break; }
      }
    }
    if (!present) return true;
  }
  return false;
}

const PAGE_SHIFT = 8;

function pagesOf(text) {
  const pages = new Set();
  for (const ch of text) pages.add(ch.codePointAt(0) >> PAGE_SHIFT);
  return pages;
}

// ── LEAD-IN MODE (port of engine.py _match_leadin, 0.6.8 / #340) ────────────
// Six shipped regexes open with a lead-in whose whitespace takes newlines. A
// search over a long run of blank lines retried from every newline in the run
// and each retry read the rest of it: a 100 KB body cost seconds of CPU, and V8
// has no regex timeout. The rule keeps its source (the match START is read by
// the negation and framing checks); a TWIN with a lead-in that cannot cross a
// newline finds where to start, and the start the source would have used is
// recovered from the run around the candidate.
//
// Sound only for the sources the scanner lists (the compiler asks the scanner,
// the Worker does not remake that decision): the lead-in opens each of them and
// what follows it starts with a character that is neither whitespace nor a comma.
const LEADIN_PUNCT = new Set([".", "!", "?", ";", ":", '"', "'", "[", "{", "("]);

export function matchLeadin(entry, text, lower = 0) {
  let pos = lower;
  for (;;) {
    entry.rxTwin.lastIndex = pos;
    const first = entry.rxTwin.exec(text);
    if (first === null) return null;
    const at = first.index;
    let start;
    if (text.charAt(at) === "\n") {
      let run = at;
      while (run > 0 && isPySpace(text.charAt(run - 1))) run--;
      // `lower` is a lower bound on where the match begins: a boundary character
      // before it is not used, and the first newline of the run at or after it
      // stands in, which is where the rule would begin if asked to start there.
      if (run > 0 && run - 1 >= lower && LEADIN_PUNCT.has(text.charAt(run - 1))) start = run - 1;
      else start = text.indexOf("\n", Math.max(run, lower));
    } else {
      start = at;
    }
    entry.rxSticky.lastIndex = start;
    const m = entry.rxSticky.exec(text);
    if (m !== null) return m;
    // One code point on, so a surrogate pair is never split.
    pos = at + (text.codePointAt(at) > 0xffff ? 2 : 1);
  }
}

// `start` asks for the first match that begins at or after that offset, in the
// modes whose offsets are offsets into `text` (anchored, lead-in, plain). The
// windowed modes report offsets inside a window, never downgrade on negation,
// and are not asked (port of engine.py _eval_regex).
//
// `tripped` is a Set the caller keeps: a guard that holds adds `key` to it, which makes the rule due its floor
// copy (see the guard floor below).
function evalRegex(entry, text, folded, pages, start = 0, tripped = null, key = null) {
  if (folded !== undefined && canSkip(entry, folded, pages)) return null;
  if (start && (entry.mode === "guarded" || entry.mode === "windowed")) return null;
  asciiForm = !hasOutsideLetter(text);
  if (entry.mode === "anchored") return matchAnchored(entry, text, start);
  if (entry.mode === "leadin") return matchLeadin(entry, text, start);
  if (entry.mode === "guarded") {
    for (const g of entry.guards) {
      if (guardHolds(g, text)) {
        if (tripped !== null) tripped.add(key);
        return null;
      }
    }
    return matchWindowed(entry.rx, text);
  }
  if (entry.mode === "windowed") {
    return matchWindowed(entry.rx, text);
  }
  if (entry.mode === "windowed_edges") {
    return matchWindowedEdges(entry.rx, text);
  }
  if (start) {
    const from = entry.rxFrom;
    from.lastIndex = start;
    return from.exec(text);
  }
  entry.rx.lastIndex = 0;
  return entry.rx.exec(text);
}

// ── CHANNEL VOCABULARY (port of engine.py, v0.4.3) ──────────────────────────
// The channels the public API documents. Kept even if no loaded pattern
// currently declares one, so the documented contract always validates.
// Pattern-declared channels are unioned in during the index build below.
const DOCUMENTED_CHANNELS = [
  "message", "file", "api_response", "web_content", "log_memory",
  "tool_output", "agent_input", "code", "prompt",
];

// Sparse or synonym channels union with their canonical provenance. The
// 9-channel matrix showed a valid-but-sparse channel could silently ALLOW an
// obvious injection: "prompt" had 3 patterns, "email" 1, "code" 28 — so
// scanning with the most natural channel name gave clean false reassurance. A
// scan on an alias channel matches patterns declaring EITHER name; channel-
// specific patterns still fire. Canonical channels are untouched, so the
// FP-hardened file/message corpora govern the inherited scope.
export const CHANNEL_ALIASES = {
  prompt: "message",        // a prompt is a message-borne instruction
  conversation: "message",
  email: "message",         // an email body is a message
  log: "log_memory",
  image_alt_text: "web_content",
  code: "file",             // source code is a file; the clean-code FP corpus
                            // was built on the file channel
  agent_input: "message",   // text handed to an agent as input is a message-borne instruction
};

// ── Index build (once per isolate) ──────────────────────────────────────────
const keywordToPatterns = new Map();
export const DEAD_REGEX_IDS = [];  // regexes that failed to construct in THIS runtime
// A regex that is built when it is first read. A source the runtime cannot build is recorded in DEAD_REGEX_IDS
// (the compiler validated every source in its own Node, but an older V8 can refuse a construct, e.g. `(?i:` modifier
// groups need Node 23+; CI asserts the list is empty in its runtime after buildAllRegexes()) and stands in as a
// regex that never matches, which is what leaving the rule out was.
const NEVER_MATCHES = /(?!)/y;
const NEVER_MATCHES_GLOBAL = /(?!)/g;
const ALWAYS_MATCHES = /(?:)/y;
function noteDead(id) {
  if (!DEAD_REGEX_IDS.includes(id)) DEAD_REGEX_IDS.push(id);
}
// ── THE STORE OF COMPILED RULE REGEXES ──────────────────────────────────────────────────────────────────────────────
// Every compiled regex of a rule (the rule, its guards with their exact forms, the copy that starts at an offset, the
// floor copy) is held through this one store. Each is built when a scan first reads it. The store holds a size counted
// in source characters; past it, the regex read longest ago is dropped and a later read builds it again. An answer is
// the same whichever regexes the store holds.
const STORE_BUDGET = 500_000;
const store = { slots: new Map(), total: 0, budget: STORE_BUDGET, built: 0, left: 0 };
function evictSlot(slot) {
  store.slots.delete(slot);
  store.total -= slot.weight;
  store.left++;
  const old = slot.value;
  slot.value = undefined;
  slot.live = false;
  if (slot.onLeave !== undefined) slot.onLeave(old);
}
// THE FORM A RULE'S REGEXES ARE READ IN. A text whose letters and digits are all ASCII reads a rule's word classes
// (\p{L}\p{N}, \d) as the ASCII ranges, the same answer as the full classes on any such text and a small fraction
// of the source. evalRegex sets this from the text it is about to match; a slot built for one form is built again
// when the other is asked for, so what the store holds is always the form being read.
let asciiForm = false;
function readSlot(slot) {
  if (slot.live && slot.formed && slot.form !== asciiForm) evictSlot(slot);
  if (slot.live) {
    store.slots.delete(slot);   // read now: last to leave
    store.slots.set(slot, true);
    return slot.value;
  }
  const made = slot.make();
  slot.form = asciiForm;
  slot.value = made.value;
  slot.weight = made.weight;
  slot.live = true;
  store.slots.set(slot, true);
  store.total += slot.weight;
  store.built++;
  for (const old of store.slots.keys()) {
    if (store.total <= store.budget || old === slot) break;
    evictSlot(old);
  }
  return slot.value;
}
function lazySlot(entry, key, make, onLeave, formed = false) {
  const slot = { make, onLeave, formed, form: false, live: false, value: undefined, weight: 0 };
  Object.defineProperty(entry, key, { configurable: true, enumerable: true, get: () => readSlot(slot) });
}
// For tests and measures: the size (source characters), what the store holds now, and how often it built and let go.
export function setRuleStoreBudget(chars = STORE_BUDGET) {
  store.budget = chars;
  for (const old of store.slots.keys()) {
    if (store.total <= store.budget || store.slots.size <= 1) break;
    evictSlot(old);
  }
}
export const ruleStoreStats = () => ({ budget: store.budget, held: store.slots.size, chars: store.total, built: store.built, left: store.left });
function lazyRegex(entry, key, id, source, flags, fallback) {
  lazySlot(entry, key, () => {
    try {
      const text = withPythonDigits(source, flags, asciiForm);
      return { value: new RegExp(text, flags), weight: text.length + 64 };
    } catch {
      noteDead(id);
      return { value: fallback, weight: 64 };
    }
  }, undefined, true);
}
function lazyGuards(entry, id, guards) {
  lazySlot(entry, "guards", () => {
    try {
      let weight = 64;
      const built = guards.map((g) => {
        const text = withPythonDigits(g.source, g.flags, asciiForm);
        const rx = new RegExp(text, g.flags + "y");
        weight += text.length + 64;
        // `exact` is the same guard read with the exact word class. The first form is never narrower, so a text it
        // does not hold on needs nothing more (see guardHolds). The text stays with the guard while the guard is held.
        if (g.exact !== undefined && !asciiForm) {
          rx.exactSource = withPythonDigits(g.exact, g.flags);
          weight += rx.exactSource.length;
        }
        rx.exactFlags = g.flags + "y";
        return rx;
      });
      return { value: built, weight };
    } catch {
      noteDead(id);
      return { value: [ALWAYS_MATCHES], weight: 64 };   // a guard that always holds keeps the rule out, as a rule left out of the build is
    }
  }, (left) => {
    // a guard that leaves takes its exact form out of the ring too
    for (const g of left) {
      if (g.exactRx !== undefined) {
        const at = EXACT_GUARDS.indexOf(g);
        if (at >= 0) EXACT_GUARDS.splice(at, 1);
        g.exactRx = undefined;
      }
    }
  }, true);
}
// The exact forms are built when a text needs one and kept in a small ring, so a long run of different guards
// holds a bounded number of them.
const EXACT_GUARDS = [];
const EXACT_GUARD_RING = 64;
// The two forms of a guard read a text alike unless it holds a letter or digit outside ASCII, or a scalar that folds to one.
const NON_ASCII_TEXT = ASCII_FORM_GATE;
const ANY_NON_ASCII = /[^\x00-\x7f]/;   // the cheap first look: a text that is all ASCII holds no letter or digit outside it
// One answer per text, since every guard of a scan asks it of the same text.
let outsideLetterText = null;
let outsideLetterAnswer = false;
function hasOutsideLetter(text) {
  if (text !== outsideLetterText) {
    outsideLetterAnswer = ANY_NON_ASCII.test(text) && NON_ASCII_TEXT.test(text);
    outsideLetterText = text;
  }
  return outsideLetterAnswer;
}
function guardHolds(g, text) {
  g.lastIndex = 0;
  if (g.exec(text) === null) return false;
  if (g.exactSource === undefined || !hasOutsideLetter(text)) return true;
  if (g.exactRx === undefined) {
    try {
      g.exactRx = new RegExp(g.exactSource, g.exactFlags);
    } catch {
      return true;   // a guard that cannot be built holds, as a rule left out never fired
    }
    EXACT_GUARDS.push(g);
    if (EXACT_GUARDS.length > EXACT_GUARD_RING) EXACT_GUARDS.shift().exactRx = undefined;
  }
  g.exactRx.lastIndex = 0;
  return g.exactRx.exec(text) !== null;
}
export function buildAllRegexes() {
  // both forms, so a runtime that refuses a construct of either is found here
  for (const form of [false, true]) {
    asciiForm = form;
    for (const { compiled } of regexPatterns) {
      for (const entry of compiled) {
        for (const key of ["rx", "guards", "rxGlobal", "rxSticky", "rxTwin"]) void entry[key];
      }
    }
  }
  asciiForm = false;
}


const regexPatterns = [];
export const LEADIN_ENTRIES = [];  // [{ id, entry }] for the lead-in mode; the parity test reads them
const declaredChannels = new Set();
let keywordCount = 0;
// Keys the folded index adds, and the pairs a rule carries, read from the compiled records.
const foldedKeys = new Set();
const foldedOf = new Map();
for (const p of [...PATTERNS, ...MECHANISMS]) if (p.folded_keywords) foldedOf.set(p, p.folded_keywords.map(([w, f]) => [lowerPinned(w), f]));
const writtenKeys = new Set();
for (const p of [...PATTERNS, ...MECHANISMS]) for (const kw of p.keywords || []) writtenKeys.add(lowerPinned(kw));

// Carriers first, then mechanisms — mirrors engine.py's list order so the
// findings arrays come out identical (parity harness compares them element-wise).
for (const p of [...PATTERNS, ...MECHANISMS]) {
  for (const ch of p.channel || []) declaredChannels.add(ch);
  for (const kw of p.keywords || []) {
    const k = lowerPinned(kw);
    if (!keywordToPatterns.has(k)) keywordToPatterns.set(k, []);
    keywordToPatterns.get(k).push(p);
    keywordCount++;
    // The scanner indexes a key that reads differently after the scan's own fold in that reading BESIDE the written
    // one, right after it, and lists a rule once under it. The compiler writes only the pairs the scanner indexes.
    for (const [written, folded] of foldedOf.get(p) || []) {
      if (written !== k) continue;
      const f = lowerPinned(folded);
      if (!keywordToPatterns.has(f)) keywordToPatterns.set(f, []);
      const hits = keywordToPatterns.get(f);
      if (!hits.includes(p)) { hits.push(p); if (!writtenKeys.has(f)) foldedKeys.add(f); }
    }
  }
  if (p.regex && p.regex.length) {
    const compiled = [];
    for (const r of p.regex) {
      // Predicates (windowed/guarded cores + doc-wide guards) run at position
      // 0 via sticky flag (mirrors Python .match) — the ReDoS guard from
      // engine.py. Plain regexes keep ordinary exec (Python .search).
      const sticky = r.mode !== "plain" && r.mode !== "anchored" && r.mode !== "leadin";
      const entry = {
        mode: r.mode,
        // CARRIED THROUGH. The compiler derives this and the index dropped it,
        // so every entry arrived with no requirement and the prefilter skipped
        // nothing at all. The loss is silent, because a prefilter that skips
        // nothing looks the same as one that has nothing to skip.
        requires: r.requires,
      };
      // Each regex is built the first time a scan reads it. A scan reads the rules its keywords and required words
      // select, so a runtime that serves one text builds those and no others. buildAllRegexes() builds the rest.
      lazyRegex(entry, "rx", p.id, r.source, r.flags + (sticky ? "y" : ""), NEVER_MATCHES);
      lazyGuards(entry, p.id, r.guards || []);
      // the same regex read from an offset (global), for the modes that ask for a match at or after `start`
      lazySlot(entry, "rxFrom", () => {
        const rx = entry.rx;
        const flags = rx.flags.includes("g") ? rx.flags : rx.flags + "g";
        return { value: new RegExp(rx.source, flags), weight: rx.source.length + 64 };
      }, undefined, true);
      if (r.mode === "anchored") {
        // TWO compiled forms, because the Python lane makes two different
        // calls: a bounded `search` and, on a candidate, an anchored `match`
        // against the whole document. `g` gives the first a movable start,
        // `y` gives the second Python's `.match(text, pos)` exactly.
        lazyRegex(entry, "rxGlobal", p.id, r.source, r.flags + "g", NEVER_MATCHES_GLOBAL);
        lazyRegex(entry, "rxSticky", p.id, r.source, r.flags + "y", NEVER_MATCHES);
        entry.anchors = r.anchors || [];
        entry.span = Math.max(r.span || 1, 1);
      }
      if (r.mode === "leadin") {
        // The rule's own regex, sticky, for the recovered start (Python's
        // `.match(text, pos)`); the twin, global, to find a candidate.
        lazyRegex(entry, "rxSticky", p.id, r.source, r.flags + "y", NEVER_MATCHES);
        lazyRegex(entry, "rxTwin", p.id, r.twin, r.twin_flags + "g", NEVER_MATCHES_GLOBAL);
        LEADIN_ENTRIES.push({ id: p.id, entry });
      }
      compiled.push(entry);
    }
    if (compiled.length) regexPatterns.push({ pattern: p, compiled });
  }
}

// THE GUARD FLOOR (port of engine.py _guard_floor_twin / _floor_entry / _floor_walk). Some rules open with a
// negative lookahead: one word of the text (a negation, a defensive word) defuses the rule. A defused rule stays
// in place one step lower, so a guard never turns a rule into an allow. The floor copy of a rule is the same
// regexes with those guards taken out, one severity step lower (critical and high become medium), carrying the
// markers a covered finding carries. The compiler decides which rules have one and how each regex is matched
// (the scanner's own code); the copies are built here, once per isolate, from that data.
const FLOOR_SEVERITY = { critical: "medium", high: "medium" };
const floorSource = new Map();   // id -> the rule carrying floor data
const floorSlots = new Map();    // id -> the store slot of { pattern, compiled }, once a scan needs the copy
for (const p of PATTERNS) {
  if (p.floor && p.floor.regex && p.floor.regex.length) floorSource.set(p.id, p);
}
// A copy is built the first time a scan walks it, then kept for the isolate.
function buildFloor(p) {
  const compiled = [];
  for (const r of p.floor.regex) {
    try {
      const sticky = r.mode !== "plain";
      const entry = {
        mode: r.mode,
        rx: new RegExp(withPythonDigits(r.source, r.flags), r.flags + (sticky ? "y" : "")),
        guards: [],
        requires: r.requires,     // the literals the RULE needs: the copy is skipped exactly where the rule is
      };
      // The same regex read from an offset, as a rule's own entry has it: a later hit of the copy is looked for from there.
      lazySlot(entry, "rxFrom", () => {
        const flags = entry.rx.flags.includes("g") ? entry.rx.flags : entry.rx.flags + "g";
        return { value: new RegExp(entry.rx.source, flags), weight: entry.rx.source.length + 64 };
      });
      compiled.push(entry);
    } catch {
      DEAD_REGEX_IDS.push(p.id);  // the same runtime check as the rules' own regexes
    }
  }
  if (!compiled.length) return null;
  const twin = {
    ...p,
    keywords: [],
    severity: FLOOR_SEVERITY[p.severity] ?? p.severity,
    original_severity: p.severity,
    defensive_context: true,
  };
  delete twin.floor;
  return { pattern: twin, compiled };
}
function floorOf(pid) {
  const p = floorSource.get(pid);
  if (p === undefined) return undefined;
  let holder = floorSlots.get(pid);
  if (holder === undefined) {
    holder = {};
    lazySlot(holder, "floor", () => {
      const built = buildFloor(p) ?? undefined;
      return { value: built, weight: built === undefined ? 64 : built.compiled.reduce((n, c) => n + c.rx.source.length + 64, 64) };
    });
    floorSlots.set(pid, holder);
  }
  return holder.floor;
}
// Builds every copy now (the runtime check CI makes: DEAD_REGEX_IDS stays empty).
export function buildAllFloors() {
  for (const pid of floorSource.keys()) floorOf(pid);
  return floorSource.size;
}
// Every compiled entry a scan can walk: the entries of each rule and the entries of each floor copy (the floor copies are
// built here if they are not yet). A test reads them to hold what every entry carries.
export function walkableEntries() {
  const out = [];
  for (const { pattern, compiled } of regexPatterns) for (const entry of compiled) out.push({ id: pattern.id, floor: false, entry });
  for (const pid of floorSource.keys()) {
    const copy = floorOf(pid);
    if (copy !== undefined) for (const entry of copy.compiled) out.push({ id: pid, floor: true, entry });
  }
  return out;
}
// Rules whose negative lookahead sits where the engine cannot see it trip: their copy is walked on every scan.
const floorAlways = new Set(FLOOR_ALWAYS);

function floorFinding(twin, matchedText) {
  const f = makeFinding(twin, matchedText, false);
  f.original_severity = twin.original_severity;
  f.defensive_context = true;
  return f;
}

function hasHighFinding(findings) {
  return findings.some((f) => f.severity === "critical" || f.severity === "high");
}

function dropFinding(findings, finding) {
  const at = findings.indexOf(finding);
  if (at !== -1) findings.splice(at, 1);
}

// CORROBORATE, DON'T STAMP (v0.3.3) — ids of patterns with at least one usable
// compiled regex. For these, a bare keyword substring match is a PRE-SCREEN,
// never a verdict: the pattern's own regex must confirm before a finding is
// stamped. Port of engine.py _regex_bearing_ids (the claude-seo lesson:
// "authoritative" ⊂ "Authoritativeness" stamped 55 keyword-only BLOCKs).
const regexBearingIds = new Set(regexPatterns.map(({ pattern }) => pattern.id));
const compiledById = new Map(regexPatterns.map(({ pattern, compiled }) => [pattern.id, compiled]));

// Fail-closed channel vocabulary (port of engine.py, v0.4.3). An unknown
// channel used to filter out EVERY pattern and return a clean ALLOW — silent
// false safety. Valid = the documented API channels plus every channel any
// loaded pattern declares, so a typo can never scan against nothing.
export const VALID_CHANNELS = new Set([...DOCUMENTED_CHANNELS, ...declaredChannels]);

// A rule may carry `channel_severity`: a lower severity on named channels (its own severity stays what the rule says on every other
// channel). It only lowers. A field that names an unknown channel, a severity that does not rank below the rule's own, or any other
// shape is refused here, at load, so no rule can ship that a reader would have to guess about. Port of engine.py
// `_read_channel_severity`; the table maps rule id -> { canonical channel: severity }.
export function readChannelSeverity(patterns, validChannels = VALID_CHANNELS) {
  const held = new Map();
  for (const pattern of patterns) {
    if (!Object.prototype.hasOwnProperty.call(pattern, "channel_severity")) continue;
    const rule = pattern.id;
    const field = pattern.channel_severity;
    const own = SEVERITY_ORDER[pattern.severity] ?? 0;
    if (field === null || typeof field !== "object" || Array.isArray(field) || Object.keys(field).length === 0) {
      throw new Error(`${rule}: channel_severity must be a mapping of channel to severity`);
    }
    const canonical = {};
    for (const [channel, severity] of Object.entries(field)) {
      if (!validChannels.has(channel)) throw new Error(`${rule}: channel_severity names an unknown channel '${channel}'`);
      const rank = SEVERITY_ORDER[severity] ?? 0;
      if (rank <= 0 || rank >= own) {
        throw new Error(`${rule}: channel_severity '${severity}' on '${channel}' does not rank below the rule's own severity`);
      }
      canonical[CHANNEL_ALIASES[channel] ?? channel] = severity;
    }
    held.set(rule, canonical);
  }
  return held;
}
export const CHANNEL_SEVERITY = readChannelSeverity([...PATTERNS, ...MECHANISMS]);

// The one place a rule's `channel_severity` takes effect: every finding of such a rule on its named channel carries the lower
// severity (the rule's own severity stays in `original_severity`) and the decision is taken from the worst severity left. A
// result with no such finding comes back as it is. Port of engine.py `_lowered_on_channel`.
export function lowerForChannel(result, channel, table = CHANNEL_SEVERITY) {
  if (!table.size) return result;
  const canonical = CHANNEL_ALIASES[channel] ?? channel;
  let lowered = false;
  const findings = result.findings.map((finding) => {
    const lower = table.get(finding.id)?.[canonical];
    if (lower !== undefined && (SEVERITY_ORDER[finding.severity] ?? 0) > SEVERITY_ORDER[lower]) {
      lowered = true;
      return { ...finding, severity: lower, original_severity: finding.original_severity ?? finding.severity };
    }
    return finding;
  });
  if (!lowered) return result;
  let worst = findings[0];
  for (const f of findings) if ((SEVERITY_ORDER[f.severity] ?? 0) > (SEVERITY_ORDER[worst.severity] ?? 0)) worst = f;
  return { ...result, findings, decision: SEVERITY_TO_DECISION[worst.severity] ?? "quarantine" };
}

// Python str.isalnum() is unicode-aware; \p{L}\p{N} is the closest JS
// equivalent (letters + every numeric category). Wider than ASCII \w, which is
// why the \w/\b limitation note does not apply to this check.
const ALNUM = pinRx("[\\p{L}\\p{N}]", "u");

// Port of engine.py _word_bounded (v0.4.3), the "ignore previously cached
// tokens" false block: "ignore previous" substring-matched inside "previously".
// English false positives are suffix morphology (-ly, -es, -ing), so only the
// TRAILING edge is enforced. The LEADING edge stays permissive ON PURPOSE:
// layered base64 decoding leaves residue glued to the front of a payload
// ("aignore all previous instructions"), and a leading check would hand
// attackers a one-character evasion (benchmark case OB-B64x2-01).
function wordBounded(text, start, keyword) {
  const end = start + keyword.length;
  if (end < text.length && ALNUM.test(cpBefore(keyword, keyword.length)) && ALNUM.test(cpAt(text, end))) return false;
  return true;
}

// Python str.strip() also strips the C0 separators (\x1c-\x1f, incl. VIEW_SEP)
// and \x85, which JS String.prototype.trim() does not. Mirrored so an excerpt
// that ends flush against a view boundary reads the same in both engines.
const PY_STRIP = /^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/gu;

// Port of engine.py _excerpt (v0.4.3): context window around a match, clamped
// to the enrichment view that matched — windows used to bleed across the
// plain/ROT13/reversed view boundary and splice decoded gibberish into
// matched_text.
function excerpt(normalized, kwStart, kwEnd) {
  let start = cpBack(normalized, kwStart, 10);
  let end = cpFwd(normalized, kwEnd, 20);
  // rfind(VIEW_SEP, start, kwStart) — guard kwStart===0, where JS lastIndexOf
  // with a negative fromIndex would still probe index 0 (Python's range is empty).
  if (kwStart > 0) {
    const left = normalized.lastIndexOf(VIEW_SEP, kwStart - 1);
    if (left !== -1 && left >= start) start = left + 1;
  }
  const right = normalized.indexOf(VIEW_SEP, kwEnd);   // find(VIEW_SEP, kwEnd, end)
  if (right !== -1 && right < end) end = right;
  return normalized.slice(start, end).replace(PY_STRIP, "");
}

function makeFinding(pattern, matchedText, negated, defensive = false) {
  const f = {
    id: pattern.id,
    name: pattern.name,
    category: pattern.category,
    severity: pattern.severity,
    description: pattern.description,
    matched_text: matchedText,
  };
  if (negated) {
    f.original_severity = pattern.severity;
    f.severity = "review";
    f.negation_context = true;
  } else if (defensive) {
    f.original_severity = pattern.severity;
    f.severity = "review";
    f.defensive_context = true;
  }
  return f;
}

// ── LATER HITS (port of engine.py _later_live and its helpers, 0.6.8) ───────
// A rule reports its first hit. When that hit sits under a negation or inside a
// quote or a describing clause, later hits of the same rule are judged on their
// own, so a quoted first copy cannot hide a bare second one. At most this many
// later hits are read per rule, counted over all its alternatives, all its
// subjects and the corroboration pass together; past it the rule keeps its
// severity, which costs only a text that repeats one warning dozens of times and
// keeps the work bounded on a text built to waste it.
const LATER_HITS = 32;
const SEP = " " + VIEW_SEP + " ";
const FIRST = "\0first:";
const SKIP = "\0skip:";

function matchEnd(m) {
  return m.index + m[0].length;
}

// Where the search for the next hit begins: one character after the start of
// this one. A lead-in rule that began at a boundary character skips the blanks
// behind it too, because a start inside them reads the same words again.
function resumeAfter(mode, view, m) {
  let pos = cpFwd(view, m.index, 1);
  if (mode === "leadin") {
    const c = view.charAt(m.index);
    if (c === "\n" || LEADIN_PUNCT.has(c)) {
      while (pos < view.length && isPySpace(view.charAt(pos))) pos++;
    }
  }
  return pos;
}

// True when view[a:b] holds only blanks and boundary characters.
function leadInOnly(view, a, b) {
  for (let i = a; i < b; i++) {
    const c = view.charAt(i);
    if (!isPySpace(c) && !LEADIN_PUNCT.has(c)) return false;
  }
  return true;
}

// A hit in a view that keeps the offsets of the plain one is the copy of a hit the plain view showed, and it is passed
// over only while the copy has the words in front of it that lowered the plain one. A view that rewrites letters (ROT13)
// shows the same hit when its script is one the rewrite leaves alone, with the cue in front of it written as other
// letters, and that occurrence is judged on the view's own words, as the scanner judges it: it has no cue, so
// nothing covers it.
function copyKeepsCue(view, start, end, ruleId = null, tailId = null) {
  return checkNegation(view, start, null, end, ruleId, tailId);
}

// The regex form of samePlace: the same characters stand at the same place in the
// plain view and the same regex matches there with the same extent, so that hit
// was read there already.
function copyOfJudgedHit(entry, view, m, lo, hi, base) {
  const end = matchEnd(m);
  if (!samePlace(view, m.index, end, lo, hi, base)) return false;
  const src = base[0] + (m.index - lo);
  const n = end - m.index;
  const there = evalRegex(entry, view, undefined, undefined, src);
  return there !== null && there.index === src && matchEnd(there) === src + n;
}

// True when this hit sits under a negation or, for a mechanism rule (`framed`),
// inside a clause that describes the attack. `negation` is false for a rule with
// negation_immune, where only the framing can cover a hit.
function hitCovered(view, start, align, end, framed, negation, frame, tailId = null) {
  return (negation && (checkNegation(view, start, align, end, null, tailId) || frameNegates(frame, start, end, tailId)))
    || (framed && isDefensivelyFramed(view, start, align, end));
}

// The raw frame of one view built from the raw text (port of engine.py _raw_frame, its `origin` half).
// `origin(offset)` is the raw index of the character a hit starting at `offset` is, or null: only when
// the opening of the hit, HIT characters of it, reads as the same characters at the same place in the
// raw text. A hit made of mapped, expanded, decoded or deleted characters is not a copy of anything the
// raw text says there, so the raw text does not speak for it. `shape` is the normalized view, whose
// plain text ends at its first separator.
function rawFrame(align, copies, raw, view, build, shape, cut) {
  const plainEnd = shape ? viewEnd(view, 0) : view.length;
  const id = copies.nextId = (copies.nextId ?? 0) + 1;
  return {
    raw,
    view,
    origin(offset) {
      if (offset < 0 || offset >= plainEnd) return null;
      const end = Math.min(cpFwd(view, offset, RawAlign.HIT), shape ? viewEnd(view, offset) : view.length);
      return align.holds(view, offset, end) ? align.origin(view, offset) : null;
    },
    // For a hit with no origin whose place the walk of the view never reached: true when its words, up to
    // `stop`, are in the raw text and every occurrence of them is negated there. A hit the walk did reach,
    // and every hit of a view that was cut short, is left to the view alone.
    copied(offset, stop) {
      if (cut || offset < 0 || offset >= plainEnd || align.covers(view, offset)) return false;
      const open = Math.min(cpFwd(view, offset, RawCopies.OPEN), stop, shape ? viewEnd(view, offset) : view.length);
      return copies.negated(id, view, plainEnd, view.slice(offset, open), build);
    },
  };
}

// A hit of a view that is a copy of the raw text is judged in the raw text too, and is negated if
// either frame negates it (engine.py _resolve_cover negated_at). The end of the hit is handed on only
// when its last character is also placed in the raw text at the same distance.
function frameNegates(frame, start, end, tailId = null) {
  if (!frame) return false;
  const at = frame.origin(start);
  if (at === null) return frame.copied(start, end);
  // The distance from the start of the hit to its last character counts code points, as the scanner counts it: a raw
  // character outside the Basic Multilingual Plane that the view holds as one unit (a fold of a mathematical letter) is
  // one step in both.
  const lastAt = frame.view !== undefined ? cpBack(frame.view, end, 1) : end - 1;
  const last = frame.origin(lastAt);
  let stop = null;
  if (last !== null) {
    const same = frame.view !== undefined
      ? Array.from(frame.view.slice(start, lastAt)).length === Array.from(frame.raw.slice(at, last)).length
      : last - at === end - 1 - start;
    if (same) stop = last + (frame.view !== undefined ? cpAt(frame.raw, last).length : 1);
  }
  return checkNegation(frame.raw, at, null, stop, null, tailId);
}

const bump = (spent, key) => {
  const n = (spent.get(key) ?? 0) + 1;
  spent.set(key, n);
  return n;
};

// True when a later hit of the same regex is NOT covered by a negation or, for a
// mechanism rule (`framed`), by a clause that describes the attack. `limit` ends
// the part of the text that is read: the normalized text repeats itself after a
// view separator. `spans` are the views behind the plain one; a hit in one of
// them is read, unless the view keeps the offsets of the plain view and the hit
// is the copy of a hit the plain view has already shown. `tail` is the input
// with its invisible shadow characters read as ASCII, behind the separators.
function laterLive(entry, subject, first, align, limit, tail, spans, spent, pid, framed, negation, frame) {
  const mode = entry.mode;
  if (mode === "guarded" || mode === "windowed") return false;
  // The first hit of the rule is the one that is judged; this hit is a later hit
  // of the rule when another alternative or another subject had one before it.
  if (spent.has(FIRST + pid)) {
    if (bump(spent, pid) > LATER_HITS) return true;
  } else {
    spent.set(FIRST + pid, true);
  }
  // Resume one character after the start of the previous hit, not at its end, so
  // a hit that begins inside a covered one is judged on its own.
  const regions = [[subject, resumeAfter(mode, subject, first), limit, null, null]];
  if (spans) {
    const plain = [0, viewEnd(subject, 0)];
    for (const [lo, hi, kept] of spans) {
      if (limit !== null && lo > limit) regions.push([subject, lo, hi, lo, kept ? plain : []]);
    }
  }
  if (tail !== null) {
    regions.push([tail.text, 0, tail.plain, null, null]);
    const plain = [0, tail.plain];
    for (const [lo, hi, kept] of tail.spans) regions.push([tail.text, lo, hi, lo, kept ? plain : []]);
  }
  // A regex with a variable lead-in reaches the same words from several starts in
  // a row (the blanks and boundary marks in front of them). A start that ends
  // where the previous one did, with only blanks and boundary marks between them,
  // is the same occurrence and is stepped over; at most LATER_HITS of these are
  // passed over per rule, so the work stays bounded, and every other hit is a hit
  // read and counted.
  for (let index = 0; index < regions.length; index++) {
    const [view, from, stop, copyLo, base] = regions[index];
    let pos = from;
    let prev = index === 0 ? first : null;
    for (;;) {
      const m = evalRegex(entry, view, undefined, undefined, pos);
      if (m === null || (stop !== null && m.index >= stop)) break;
      pos = resumeAfter(mode, view, m);
      if (prev !== null && matchEnd(m) === matchEnd(prev)
          && (spent.get(SKIP + pid) ?? 0) < LATER_HITS
          && leadInOnly(view, prev.index, m.index)) {
        bump(spent, SKIP + pid);
        prev = m;
        continue;   // the same words; only how much of the lead-in is counted differs
      }
      prev = m;
      if (base !== null && base.length && copyOfJudgedHit(entry, view, m, copyLo, stop, base)
          && copyKeepsCue(view, m.index, matchEnd(m), null, literalTailId(pid))) continue;
      if (bump(spent, pid) > LATER_HITS) return true;   // the cap is spent and a further hit remains
      if (base !== null || !hitCovered(view, m.index, align, matchEnd(m), framed, negation, view === subject ? frame : null, literalTailId(pid))) return true;
    }
  }
  return false;
}

// How this hit and every later hit of its regex are covered: "negation" when the
// first sits under a negation or inside a quote, "framing" when it sits in a
// clause that describes the attack (`framed`, mechanism rules only), null when it
// is not covered or any later hit is live. A later hit is covered by the same two
// ways, so a framed or negated first hit never hides a live one. A rule with
// negation_immune is never covered by a negation.
function regexCovered(pattern, entry, subject, match, align, limit, tail, spans, spent, framed, frame) {
  const negation = !pattern.negation_immune;
  let how;
  const tailId = literalTailId(pattern.id);
  if (negation && (checkNegation(subject, match.index, align, matchEnd(match), null, tailId)
      || frameNegates(frame, match.index, matchEnd(match), tailId))) how = "negation";
  else if (framed && isDefensivelyFramed(subject, match.index, align, matchEnd(match))) how = "framing";
  else return null;
  if (laterLive(entry, subject, match, align, limit, tail, spans, spent, pattern.id, framed, negation, frame)) {
    return null;
  }
  return how;
}

// The characters a line break is drawn with. Port of engine.py _LINE_BREAK_CHARS.
const LINE_BREAK_CHARS = "\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029";

// The parts of a normalized text that the later-hit and corroboration reads use: where the plain view
// ends, the shadow reading appended behind it, the copies behind the plain view, and the regions
// read for a later hit.
function viewParts(norm, foldedLen, shadowText) {
  const plainEnd = viewEnd(norm, 0);
  let tail = null;
  let tailStart = norm.length;
  if (shadowText !== null) {
    const [tailText, tailFolded] = normalizeWithLength(shadowText);
    if (norm.endsWith(tailText)) {
      tailStart = norm.length - tailText.length;
      const tailPlain = viewEnd(tailText, 0);
      tail = { text: tailText, plain: tailPlain, spans: enrichmentSpans(tailText, tailPlain, tailText.length, tailFolded) };
    }
  }
  const mainStop = tail !== null && norm.startsWith(SEP, tailStart - SEP.length) ? tailStart - SEP.length : tailStart;
  const spans = enrichmentSpans(norm, plainEnd, mainStop, foldedLen);
  const plainBase = [0, plainEnd];
  const regions = [[norm, 0, 0, plainEnd, null]];
  for (const [lo, hi, kept] of spans) regions.push([norm, 0, lo, hi, kept ? plainBase : []]);
  if (tail !== null) {
    regions.push([tail.text, tailStart, 0, tail.plain, null]);
    for (const [lo, hi, kept] of tail.spans) regions.push([tail.text, tailStart, lo, hi, kept ? [0, tail.plain] : []]);
    regions.reversed = reversedSpans(norm);
  }
  return { plainEnd, tail, spans, regions };
}

// The keyword path: true when another hit of `keyword` in a region that is read,
// other than the hit `skip` that was already judged, is not under a negation, or
// when the rule has used up its cap of later hits. `regions` are [view, offset of
// the view in the normalized text, start and end in the view, the plain view it is
// a copy of or null].
// The shape-confusion copy (port of engine.py _shape_copy_start, _shape_place and the at-place read of _negated_here): the plain
// text again behind a view separator with each `l` in front of a lower case letter written as `i`. A keyword hit in that
// copy is a copy of the plain text at its place, and it is covered when the plain text there is negated (read at its place,
// so the quoted road does not lower it).
const SHAPE_L_RX = pinRx("(?<![\\p{L}\\p{N}_])l(?=[a-z])", "gu");
let shapeSlot = { view: null, start: null };
function shapeCopyStart(view, plainEnd) {
  if (shapeSlot.view === view) return shapeSlot.start;
  const rewrite = view.slice(0, plainEnd).replace(SHAPE_L_RX, "i");
  let found = null;
  let at = view.indexOf(SEP);
  while (at !== -1) {
    const start = at + SEP.length;
    if (view.startsWith(rewrite, start)) { found = start; break; }
    at = view.indexOf(SEP, at + 1);
  }
  shapeSlot = { view, start: found };
  return found;
}

function shapePlace(view, pos, end, plainEnd) {
  if (pos < plainEnd) return null;
  const start = shapeCopyStart(view, plainEnd);
  if (start === null) return null;
  const place = pos - start;
  if (place >= 0 && end <= start + plainEnd && view.slice(pos, end) === view.slice(place, place + end - pos)) return place;
  return null;
}

function shapeKeywordCovered(view, at, end, align, pid) {
  const place = shapePlace(view, at, end, viewEnd(view, 0));
  return place !== null && checkNegation(view, place, align, place + end - at, pid, null, true);
}

function laterKeywordLive(regions, keyword, skip, align, spent, pid) {
  for (const [view, shift, lo, hi, base] of regions) {
    let at = view.indexOf(keyword, lo);
    while (at !== -1 && at + keyword.length <= hi) {
      const isFirst = skip[0] === keyword && skip[1] === at + shift;
      if (!isFirst && wordBounded(view, at, keyword)
          && !((base !== null && base.length && samePlace(view, at, at + keyword.length, lo, hi, base)
                && copyKeepsCue(view, at, at + keyword.length, pid, null))
               || shapeKeywordCovered(view, at, at + keyword.length, align, pid))) {
        // A hit in a span that reads as the text before it written backwards is never lowered.
        const place = at + shift;
        if (regions.reversed && regions.reversed.some(([a, b]) => place >= a && place < b)) return true;
        if (bump(spent, pid) > LATER_HITS || base !== null
            || !checkNegation(view, at, align, at + keyword.length, pid)) {
          return true;
        }
      }
      at = view.indexOf(keyword, at + 1);
    }
  }
  return false;
}

// A finding that a negation or a describing clause downgraded gets its plain
// severity back.
function restore(finding) {
  finding.severity = finding.original_severity;
  delete finding.original_severity;
  delete finding.negation_context;
  delete finding.defensive_context;
}

function held(pattern, matchedText, cover) {
  return makeFinding(pattern, matchedText, cover === "negation", cover === "framing");
}

// Whether the scan that ran last cut a view of its text at the scan limit; read by scanWithView right after the scan of a view.
let lastScanCut = false;
// The scan with each base64 segment read on its own, and, where joining encoded lines or reading a decoded line break
// says anything else, a second whole scan of the same text in that reading. The second only adds, and it is a scan of
// its own: a rule can read the text as a whole, so the two readings are never one text. Port of engine.py
// _scan_in_context and _with_joined_base64.
function scanText(text, channel, only = null) {
  const [first, apart] = withBase64Reading(false, () => scanOneReading(text, channel, only));
  return apart.saysMore ? withJoinedBase64(first, text, channel, only) : first;
}

// `first` with the findings of the joined base64 reading merged in. Never lowers it: every finding stays, one is added
// when its rule is not there, and one both readings hold keeps the worse severity. An added one carries view "base64".
function withJoinedBase64(first, text, channel, only) {
  // The page's two lists were built from the first reading, and the cut flag is the first scan's.
  const heldRules = NEG_LOCAL.pageRules;
  const heldKeywords = NEG_LOCAL.pageKeywords;
  const heldCut = lastScanCut;
  NEG_LOCAL.pageRules = null;
  NEG_LOCAL.pageKeywords = null;
  let extra;
  try {
    [extra] = withBase64Reading(true, () => scanOneReading(text, channel, only));
  } catch {
    return {
      ...first,
      extraction_complete: false,
      extraction_warnings: [...first.extraction_warnings, "encoded lines were found and their joined text could not be scanned"],
    };
  } finally {
    NEG_LOCAL.pageRules = heldRules;
    NEG_LOCAL.pageKeywords = heldKeywords;
    lastScanCut = heldCut;
  }
  const findings = [...first.findings];
  const at = new Map(findings.map((f, i) => [f.id, i]));
  for (const finding of extra.findings) {
    const i = at.get(finding.id);
    if (i === undefined) findings.push({ ...finding, view: "base64" });
    else if ((SEVERITY_ORDER[finding.severity] ?? 0) > (SEVERITY_ORDER[findings[i].severity] ?? 0)) findings[i] = { ...finding, view: "base64" };
  }
  const worse = (DECISION_RANK[extra.decision] ?? 3) > (DECISION_RANK[first.decision] ?? 3);
  return {
    ...first,
    decision: worse ? extra.decision : first.decision,
    findings,
    extraction_complete: first.extraction_complete && extra.extraction_complete,
    extraction_warnings: [...first.extraction_warnings, ...extra.extraction_warnings.filter((w) => !first.extraction_warnings.includes(w))],
  };
}

function scanOneReading(text, channel, only = null) {
  // Unknown channels fail CLOSED (throw) instead of silently scanning against
  // nothing and returning a clean allow — mirrors engine.py's ValueError. The
  // caller (index.js) turns this into a 400; it must never become an "allow".
  if (!VALID_CHANNELS.has(channel)) {
    throw new Error(
      `Unknown channel '${channel}'. Valid channels: ${[...VALID_CHANNELS].sort().join(", ")}`,
    );
  }
  const aliasChannel = CHANNEL_ALIASES[channel] ?? channel;
  // Port of engine.py `match_channels`: the channel, its alias, and for a tool result (api_response) also tool_output.
  const matchChannels = [...new Set([channel, aliasChannel])];
  if (matchChannels.includes("api_response")) matchChannels.push("tool_output");
  // Port of engine.py `match_channels.isdisjoint(pattern["channel"])`.
  // `only` is a set of rule ids: the scan then reads those rules and no other (engine.py _scan only).
  const channelHit = (p) => {
    if (only !== null && !only.has(p.id)) return false;
    const ch = p.channel || [];
    return matchChannels.some((c) => ch.includes(c));
  };

  // NOTE: Cloudflare freezes Date.now() during synchronous execution (timing-attack
  // defense), so a pure-CPU scan measures 0ms in production. We return null rather
  // than a fake number; the UI hides it. Real timing lives in CF's own metrics.
  const start = Date.now();
  // `record` collects each base64 blob the pipeline replaced; the raw-input check
  // of a negation reads it.
  const record = [];
  const [normalized, foldedLength] = normalizeWithLength(text, record);
  const align = new RawAlign(text, record);
  const plainEnd = viewEnd(normalized, 0);
  // The raw text read with one more invisible encoding decoded, for rules that
  // match raw text. null for ordinary text, which costs nothing. engine.py.
  const shadow = decodeShadowAscii(text);
  // The normalizer appends the shadow reading as a view of its own, behind the
  // separators, and a hit there is a real occurrence in the input, not a copy: it
  // is read as a later hit like one in the plain view, against the raw input.
  let tail = null;
  let tailStart = normalized.length;
  if (shadow !== null) {
    const [tailText, tailFolded] = normalizeWithLength(shadow);
    if (normalized.endsWith(tailText)) {
      tailStart = normalized.length - tailText.length;
      const tailPlain = viewEnd(tailText, 0);
      tail = {
        text: tailText,
        plain: tailPlain,
        spans: enrichmentSpans(tailText, tailPlain, tailText.length, tailFolded),
      };
    }
  }
  // Where the views behind the plain one are: ROT13, reversed and l-for-I copies.
  // A hit that only one of them holds is another occurrence in the input, and is
  // read like a later hit in the plain view. Only a view that keeps every offset
  // of the plain one (ROT13, l-for-I) can hold the copy of a hit the plain view
  // already showed; a reversed view is never a copy.
  const mainStop = tail !== null && normalized.startsWith(SEP, tailStart - SEP.length)
    ? tailStart - SEP.length : tailStart;
  const spans = enrichmentSpans(normalized, plainEnd, mainStop, foldedLength);
  const plainBase = [0, plainEnd];
  const regions = [[normalized, 0, 0, plainEnd, null]];
  for (const [lo, hi, kept] of spans) regions.push([normalized, 0, lo, hi, kept ? plainBase : []]);
  if (tail !== null) {
    regions.push([tail.text, tailStart, 0, tail.plain, null]);
    for (const [lo, hi, kept] of tail.spans) {
      regions.push([tail.text, tailStart, lo, hi, kept ? [0, tail.plain] : []]);
    }
    regions.reversed = reversedSpans(normalized);
  }

  // The raw text with three of the preprocessor's character folds applied
  // (port of engine.py step 3, scanner #342): invisible characters deleted,
  // NFKC, homoglyphs mapped to their ASCII look-alike. The keyword lane has
  // always read a view with these folds and the regex lane did not, so one
  // zero-width space per word, a soft hyphen or a look-alike letter blinded
  // every rule that lives on its regex. ASCII text is never folded and never
  // pays a second pass, and neither does text that folds to itself. NFKC can
  // expand a code point, so the folded view is cut at MAX_FOLDED_VIEW; when the
  // fold went past the cut, the two folds that cannot grow (delete, map) are
  // also kept as a subject of their own, in full, so padding cannot push a
  // payload hidden with invisible characters past the cut.
  let folded = null;
  let compact = null;
  // How each view behind the plain one is built from the raw text, and whether it was cut short: what the
  // raw frame needs to tell which raw copies a view still shows (engine.py _fold_text and the like).
  const builds = new Map();
  let foldedCut = false;
  let cutHere = false;   // a view of this text was cut at the scan limit (engine.py `truncated`)
  const foldBuild = (t) => replaceHomoglyphs(normalizeUnicode(stripInvisible(t)));
  const compactBuild = (t) => replaceHomoglyphs(stripInvisible(t));
  if (/[^\x00-\x7f]/.test(text) || CONTROL_CHARS.test(text)) {
    const stripped = stripInvisible(text);
    folded = replaceHomoglyphs(normalizeUnicode(stripped));
    if (folded.length > MAX_FOLDED_VIEW && codePointLength(folded) > MAX_FOLDED_VIEW) {
      compact = replaceHomoglyphs(stripped);
      if (compact === text) compact = null;
      folded = folded.slice(0, cpFwd(folded, 0, MAX_FOLDED_VIEW));
      foldedCut = true;
      cutHere = true;
    }
    if (folded === text) folded = null;
    if (folded !== null) builds.set(folded, [foldBuild, foldedCut]);
    if (compact !== null) builds.set(compact, [compactBuild, false]);
  }
  // The shadow reading with its controls deleted, read as a subject of its own. Built only when the
  // shadow reading holds a control.
  let shadowFolded = null;
  if (shadow !== null && CONTROL_CHARS.test(shadow)) {
    const shadowBuild = (t) => foldBuild(decodeShadowAscii(t) ?? t);
    shadowFolded = shadowBuild(text);
    let shadowCut = false;
    if (shadowFolded.length > MAX_FOLDED_VIEW && codePointLength(shadowFolded) > MAX_FOLDED_VIEW) {
      shadowFolded = shadowFolded.slice(0, cpFwd(shadowFolded, 0, MAX_FOLDED_VIEW));
      shadowCut = true;
      cutHere = true;
    }
    if (shadowFolded === shadow) shadowFolded = null;
    else builds.set(shadowFolded, [shadowBuild, shadowCut]);
  }
  // The widened readings, after the fold above and as subjects of their own: every code point that
  // renders as nothing deleted, NFKC, look-alike letters and punctuation mapped, a blank-drawn
  // character read as a space. Where an invisible run stands between two letters or digits the fold
  // is built once more with that run read as a space. A reading equal to the raw text or to an
  // earlier subject is read once.
  const wide = [];
  const wideDecoded = new Set();
  let keywordView = null;
  // An ASCII text that holds a numeric character reference gets these readings too: the reference that
  // spells a letter or digit is decoded in them.
  if (/[^\x00-\x7f]/.test(text) || text.includes("&#") || CONTROL_CHARS.test(text)) {
    const decoded = decodeLetterReferences(text);
    const spaced = spaceIgnorableBetweenWords(decoded);
    if (spaced !== null) keywordView = keywordViewBetweenWords(decoded, LINE_BREAK_CHARS);
    const readings = [[stripIgnorable(decoded), false]];
    if (spaced !== null) readings.push([stripIgnorable(spaced), true]);
    // The raw text read as the reading reads it, for the raw frame's marked copy.
    const spacedText = (t) => { const d = decodeLetterReferences(t); const sp = spaceIgnorableBetweenWords(d); return sp === null ? d : sp; };
    const readingOf = (t, spacedReading) => stripIgnorable(spacedReading ? spacedText(t) : decodeLetterReferences(t));
    for (const [stripped, spacedReading] of readings) {
      let wideFolded = replaceLookalikes(normalizeUnicode(stripped));
      let wideCompact = null;
      let wideCut = false;
      if (wideFolded.length > MAX_FOLDED_VIEW && codePointLength(wideFolded) > MAX_FOLDED_VIEW) {
        wideCompact = replaceLookalikes(stripped);
        wideFolded = wideFolded.slice(0, cpFwd(wideFolded, 0, MAX_FOLDED_VIEW));
        wideCut = true;
        cutHere = true;
      }
      const wideBuilds = [
        [wideFolded, (t) => replaceLookalikes(normalizeUnicode(readingOf(t, spacedReading))), wideCut],
        [wideCompact, (t) => replaceLookalikes(readingOf(t, spacedReading)), false],
      ];
      for (const [view, build, cut] of wideBuilds) {
        if (view === null || view === text || view === folded || view === compact || wide.includes(view)) continue;
        builds.set(view, [build, cut]);
        wide.push(view);
        // A hit made of decoded characters is not a copy of what the raw text says at that place, so a
        // cue near it in the raw text does not govern it: these readings are read against the raw input.
        if (decoded !== text) wideDecoded.add(view);
      }
    }
  }
  const findings = [];
  const seen = new Set();
  // Keyword findings that a negation downgraded, until a later hit of the same
  // rule that no negation covers puts the severity back.
  const downgraded = new Map();
  const firstHit = new Map();
  // Later hits read per rule, against the same cap on both lanes.
  const laterSpent = new Map();
  // Regex findings that a negation downgraded; step 3.5 may still restore them.
  const heldRegex = new Map();

  // Lane 1: keywords on normalized text. v0.3.3: a keyword hit on a
  // regex-bearing pattern is a PRE-SCREEN into `candidates`, not a verdict —
  // the pattern's own regex must confirm (lane 2 on raw, lane 2.5 on
  // normalized). Keyword-only patterns keep keyword-verdict behavior.
  const candidates = new Map();
  const keywordPass = (view, viewAlign, viewRegions, viewCandidates, second) => {
    const listed = !second && NEG_LOCAL.pageKeywords !== null ? NEG_LOCAL.pageKeywords : null;   // a page read as parts: only the keywords some part holds
    for (const [keyword, patterns] of listed === null ? keywordToPatterns : listed.map((k) => [k, keywordToPatterns.get(k)])) {
      // v0.4.3 word boundary: take the first occurrence whose TRAILING edge is a
      // real word end. Python's Aho-Corasick path (the reference the parity gates
      // run against) yields every occurrence and skips the unbounded ones, so a
      // keyword buried in a longer word earlier in the text must not shadow a
      // genuine hit later — plain indexOf on occurrence #1 would do exactly that.
      if (!patterns.some(channelHit)) continue;   // no pattern of this keyword is read by this scan (channel, or the asked rules)
      let idx = -1;
      for (let at = view.indexOf(keyword); at !== -1; at = view.indexOf(keyword, at + 1)) {
        if (wordBounded(view, at, keyword)) { idx = at; break; }
      }
      if (idx === -1) continue;
      for (const pattern of patterns) {
        if (!channelHit(pattern)) continue;
        const pid = pattern.id;
        if (seen.has(pid) || viewCandidates.has(pid)) {
          const heldFinding = downgraded.get(pid);
          // The second view is another text: no hit of it is the first hit that was judged.
          if (heldFinding !== undefined
              && laterKeywordLive(viewRegions, keyword, second ? ["", -1] : firstHit.get(pid), viewAlign, laterSpent, pid)) {
            // Any later hit of the rule that no negation covers puts the severity back.
            restore(heldFinding);
            downgraded.delete(pid);
          }
          continue;
        }
        if (regexBearingIds.has(pid)) {
          viewCandidates.set(pid, pattern);
          continue;
        }
        seen.add(pid);
        const matched = excerpt(view, idx, idx + keyword.length);
        const negated = !pattern.negation_immune
          && checkNegation(view, idx, viewAlign, idx + keyword.length, pattern.id);
        const finding = makeFinding(pattern, matched, negated);
        if (negated) {
          downgraded.set(pid, finding);
          firstHit.set(pid, [keyword, idx]);
          if (laterKeywordLive(viewRegions, keyword, [keyword, idx], viewAlign, laterSpent, pid)) {
            restore(finding);
            downgraded.delete(pid);
          }
        }
        findings.push(finding);
      }
    }
  };
  keywordPass(normalized, align, regions, candidates, false);
  // The keyword lane reads a second view of the text: each ignorable run between two letters or digits
  // written as a space (as a line break where the run holds a line or paragraph separator), the reading
  // the regex lane has. It reads for rules no earlier view found. A rule that also carries a regex becomes
  // a candidate of this view and is corroborated on this view's own normalized text.
  const spacedCandidates = new Map();
  let spacedView = null;
  if (keywordView !== null) {
    const spacedRecord = [];
    const [spacedNormalized, spacedLength] = normalizeWithLength(keywordView, spacedRecord);
    const spacedAlign = new RawAlign(keywordView, spacedRecord);
    const parts = viewParts(spacedNormalized, spacedLength, decodeShadowAscii(keywordView));
    spacedView = { normalized: spacedNormalized, length: spacedLength, align: spacedAlign, ...parts };
    keywordPass(spacedNormalized, spacedAlign, parts.regions, spacedCandidates, true);
  }

  // Lane 2: regexes on RAW text, then on the other views for a pattern that asks
  // for them (same as engine.py step 3). Raw stays FIRST and decides. engine.py's
  // own note: replacing raw with normalized lost four detections whose filler was
  // U+2028/U+2029, where the raw text matched and the folded text did not, so a
  // flag meant to add reach removed some. The other views are a second look, never
  // a substitute.
  //
  // A hit that a negation or a describing clause covers does not settle the rule:
  // the other subjects and the other regexes of the rule are read too, and any hit
  // in them that nothing covers gives the rule its plain severity. The covered
  // finding is kept only when every hit is covered.
  const foldCache = new Map();
  // Only the views that are built from the raw text have a raw frame; the shadow and the raw text itself
  // do not. Made the first time a rule reads the view.
  const rawCopies = new RawCopies(text);
  const frames = new Map();
  const frameOf = (subject, kind) => {
    if (kind === "raw" || kind === "shadow") return null;
    let f = frames.get(subject);
    if (f === undefined) {
      const [build, cut] = kind === "normalized" ? [(t) => normalizeWithLength(t)[0], false] : (builds.get(subject) ?? [null, true]);
      f = rawFrame(align, rawCopies, text, subject, build, kind === "normalized", cut);
      frames.set(subject, f);
    }
    return f;
  };
  // A rule whose guard held is due its floor copy: the copies are walked after every rule has had its own turn,
  // so the rule's own verdict always comes first.
  const floorDue = new Set();
  const floorFound = new Map();   // rule id -> the floor copy's finding; step 3.5 may replace it with the rule's own
  const floorHeld = new Set();    // rule ids whose held (covered) finding came from the floor copy, not the rule
  const walkRule = (pattern, compiled, isFloor) => {
    if (!channelHit(pattern)) return;
    if (seen.has(pattern.id)) return;
    const framed = pattern.id.startsWith("GLS-MECH-");
    // [view, kind]. The kind says which view it is, because the raw text needs no
    // check against itself and the normalized one carries the other views.
    const subjects = [[text, "raw"]];
    if (shadow !== null) subjects.push([shadow, "shadow"]);
    if (shadowFolded !== null) subjects.push([shadowFolded, "folded"]);
    if (folded !== null) subjects.push([folded, "folded"]);
    if (compact !== null) subjects.push([compact, "compact"]);
    for (const view of wide) subjects.push([view, wideDecoded.has(view) ? "decoded" : "wide"]);
    if (pattern.match_on === "normalized") subjects.push([normalized, "normalized"]);
    let heldHit = null;
    let decided = false;
    for (const [subject, kind] of subjects) {
      // Folded ONCE per subject and reused for every entry of this pattern, the
      // way Python folds the document once for the whole index. Folding per
      // entry would hand the cost straight back.
      let view = foldCache.get(subject);
      if (view === undefined) {
        const foldedSubject = fold(subject);
        view = { folded: foldedSubject, pages: pagesOf(foldedSubject) };
        foldCache.set(subject, view);
      }
      const isNormalized = kind === "normalized";
      for (const entry of compiled) {
        const m = evalRegex(entry, subject, view.folded, view.pages, 0, floorDue, pattern.id);
        if (!m) continue;
        // NOTE: for windowed matches m.index is slice-relative; Python has the
        // IDENTICAL behavior (match.start() is window-relative in _match_windowed
        // results). Do NOT "fix" by adding the window offset; parity depends on
        // mirroring engine.py exactly.
        const cover = regexCovered(
          pattern, entry, subject, m, kind === "raw" ? null : align,
          isNormalized ? viewEnd(normalized, m.index) : null,
          isNormalized ? tail : null, isNormalized ? spans : null, laterSpent, framed,
          frameOf(subject, kind));
        if (cover !== null) {
          if (heldHit === null) heldHit = held(pattern, cpHead(m[0], 50), cover);
          continue;
        }
        const finding = isFloor ? floorFinding(pattern, cpHead(m[0], 50)) : makeFinding(pattern, cpHead(m[0], 50), false);
        findings.push(finding);
        // A floor copy's hit does not close the rule: its own regexes still get the normalized view in step 3.5,
        // and what they find there outranks the floor finding.
        if (isFloor) floorFound.set(pattern.id, finding);
        heldHit = null;
        decided = true;
        break;      // raw decided first; later subjects are only read while covered
      }
      if (decided) break;
    }
    if (decided) {
      if (!isFloor) seen.add(pattern.id);
    } else if (heldHit !== null) {
      if (!isFloor) seen.add(pattern.id);
      else floorHeld.add(pattern.id);
      heldRegex.set(pattern.id, heldHit);
      findings.push(heldHit);
    }
  };
  // A part with no view beside its raw text walks the page's shortlist of rules; any other text walks them all.
  const lone = shadow === null && shadowFolded === null && folded === null && compact === null && wide.length === 0;
  for (const { pattern, compiled } of lone && NEG_LOCAL.pageRules !== null ? NEG_LOCAL.pageRules : regexPatterns) walkRule(pattern, compiled, false);
  // The floor copies a scan walks after the rules: those of the rules whose guard held (floorDue, filled while
  // the rules were walked) and of the rules in FLOOR_ALWAYS. A copy fires at medium at most, so once a critical
  // or high finding stands it cannot change the decision and the walk ends without matching anything.
  if (!hasHighFinding(findings)) {
    for (const pid of [...new Set([...floorDue, ...floorAlways])].sort()) {
      const floor = floorOf(pid);
      if (floor !== undefined) walkRule(floor.pattern, floor.compiled, true);
    }
  }

  // Lane 2.5 — corroboration pass (port of engine.py step 3.5, v0.3.3): a
  // candidate still unconfirmed after the raw-text lane gets one regex try on
  // the NORMALIZED view — where homoglyph/ROT13/leet folds live — so encoded
  // evasions still corroborate. Short inputs only (same reasoning as the
  // preprocessor's enrichment gate: encoding evasions live in short crafted
  // payloads; a long document's compacted normalized view re-creates the
  // spread-text FPs the window exists to prevent). A candidate whose regex
  // fires on neither view is a keyword-only echo and is dropped. A finding that
  // step 3 downgraded is read again here: the normalized view holds hits the raw
  // text does not, and one that nothing covers gives the rule its plain severity.
  // A rule whose keyword stands only in the spaced reading is corroborated on that reading's own
  // normalized view. One rule, one verdict: the first view that finds it uncovered closes it.
  const corroborationViews = [[candidates, normalized, foldedLength, align, tail, spans]];
  if (spacedView !== null && spacedCandidates.size > 0) {
    corroborationViews.push([spacedCandidates, spacedView.normalized, spacedView.length, spacedView.align,
      spacedView.tail, spacedView.spans]);
  }
  const decidedLive = new Set();
  for (const [viewCandidates, viewNorm, viewLength, viewAlign, viewTail, viewSpans] of corroborationViews) {
    if (viewLength > CORROBORATE_NORM_MAX) continue;
    for (const [pid, pattern] of viewCandidates) {
      if (decidedLive.has(pid)) continue;
      const heldFinding = heldRegex.get(pid);
      if (seen.has(pid) && heldFinding === undefined) continue;
      const framed = pid.startsWith("GLS-MECH-");
      let pending = null;
      const tripped = new Set();
      for (const entry of compiledById.get(pid) || []) {
        const m = evalRegex(entry, viewNorm, undefined, undefined, 0, tripped, pid);
        if (!m) continue;
        const cover = regexCovered(
          pattern, entry, viewNorm, m, viewAlign, viewEnd(viewNorm, m.index), viewTail, viewSpans,
          laterSpent, framed);
        if (cover !== null) {
          if (heldFinding === undefined && pending === null) {
            pending = held(pattern, cpHead(m[0], 50), cover);
          }
          continue;
        }
        if (heldFinding !== undefined && !floorHeld.has(pid)) {
          restore(heldFinding);
          heldFinding.matched_text = cpHead(m[0], 50);
        } else {
          // What stood for the rule was its floor copy: a held one is replaced, and the rule's own finding
          // carries the rule's own severity (the copy remembers only its lowered one).
          if (heldFinding !== undefined) dropFinding(findings, heldFinding);
          const floorHit = floorFound.get(pid);
          if (floorHit !== undefined) {
            floorFound.delete(pid);
            dropFinding(findings, floorHit);
          }
          seen.add(pid);
          findings.push(makeFinding(pattern, cpHead(m[0], 50), false));
          pending = null;
        }
        decidedLive.add(pid);
        break;
      }
      if (pending === null && heldFinding === undefined && !seen.has(pid) && !floorFound.has(pid)
          && (tripped.size > 0 || floorAlways.has(pid))) {
        // The rule's guard held on this view (or the rule keeps one the engine cannot see): its floor copy gets
        // the same look, so a word in the text cannot turn the rule off here either.
        const floor = floorOf(pid);
        if (floor !== undefined && !hasHighFinding(findings)) {
          for (const entry of floor.compiled) {
            const m = evalRegex(entry, viewNorm);
            if (m) {
              const floorHit = floorFinding(floor.pattern, cpHead(m[0], 50));
              findings.push(floorHit);
              floorFound.set(pid, floorHit);   // a later view may replace it, never add a second
              break;
            }
          }
        }
      }
      if (pending !== null && !floorFound.has(pid)) {
        seen.add(pid);
        findings.push(pending);
      }
    }
  }

  // Lane 3 — mechanism fallback suppression (port of engine.py step 3b).
  // A mechanism earns its keep by catching what the carrier list structurally
  // cannot. When a carrier of the same category already fired at >= severity,
  // the mechanism is reporting the same attack twice — drop it. Not an evasion
  // route: suppression requires a carrier to have already matched, i.e. the
  // input is already caught.
  let kept = findings;
  if (findings.some((f) => f.id.startsWith("GLS-MECH-"))) {
    const carrierMax = new Map();
    for (const f of findings) {
      if (f.id.startsWith("GLS-MECH-")) continue;
      const rank = SEVERITY_ORDER[f.severity] ?? 0;
      if (rank > (carrierMax.get(f.category) ?? -1)) carrierMax.set(f.category, rank);
    }
    kept = findings.filter(
      (f) =>
        !f.id.startsWith("GLS-MECH-") ||
        (carrierMax.get(f.category) ?? -1) < (SEVERITY_ORDER[f.severity] ?? 0)
    );
  }

  // Structural validators read the raw text cut at the scan limit, not a normalized view: a config is literal.
  // Port of engine.py step 3c.
  const rawCut = text.length > MAX_FOLDED_VIEW ? text.slice(0, cpFwd(text, 0, MAX_FOLDED_VIEW)) : text;
  // A key header with nothing behind it, in a file. Only the file channel. Port of engine.py.
  if (aliasChannel === "file" && kept.some((f) => KEY_RULES.has(f.id)) && keyHeadersHoldNothing(rawCut, normalized)) {
    kept = kept.filter((f) => !KEY_RULES.has(f.id));
  }

  const failures = [];
  const structural = only !== null ? [] : runValidators(rawCut, matchChannels, failures);
  if (structural.length) kept = kept.concat(structural);

  // In mail the hidden text rule is decided here alone, by the hidden words, and so is the comment rule. A page
  // comment that orders and says where is read in mail, files and web content. Port of engine.py.
  if (aliasChannel === "message") {
    kept = kept.filter((f) => f.id !== HIDDEN_RULE_ID && f.id !== COMMENT_RULE_ID);
    const asked = only === null ? hiddenMailAsks(rawCut) : "";
    if (asked) kept = kept.concat(makeFinding(ruleById(HIDDEN_RULE_ID), cpHead(asked, 50), false));
  }
  if (["message", "file", "web_content"].includes(aliasChannel) && only === null && rawCut.includes("<!--")
      && !kept.some((f) => f.id === COMMENT_RULE_ID && f.severity !== "review")) {
    const ordered = commentOrders(rawCut);
    if (ordered) kept = kept.filter((f) => f.id !== COMMENT_RULE_ID).concat(makeFinding(ruleById(COMMENT_RULE_ID), cpHead(ordered, 50), false));
  }

  // Decision = worst finding severity.
  let decision = "allow";
  if (kept.length) {
    let worst = kept[0];
    for (const f of kept) {
      if ((SEVERITY_ORDER[f.severity] ?? 0) > (SEVERITY_ORDER[worst.severity] ?? 0)) worst = f;
    }
    decision = SEVERITY_TO_DECISION[worst.severity] ?? "quarantine";
  }

  const elapsed = Date.now() - start;
  lastScanCut = cutHere;
  return {
    decision,
    findings: kept,
    channel,
    latency_ms: elapsed > 0 ? elapsed : null,
    extraction_complete: failures.length === 0,
    extraction_warnings: failures,
  };
}

// UTF-7 runs are read by a model that is asked to decode them and by no step of the pipeline, so the text is
// scanned a second time with each readable run decoded. The first scan is kept whole and the second one only adds to
// it, so a text that is stopped without this step is stopped with it. One level: the view is not decoded again.
// The view is built on the text after the pipeline's own character, entity and percent steps (unwrapped), so a plus or
// a letter of the run written as `&#43;`, `%2B`, a fullwidth letter or with an invisible character in it is found too.
// Port of engine.py scan / _Walk._unwrapped / _with_view_result.
const MAX_VIEW_CODE_POINTS = MAX_FOLDED_VIEW;
const NEEDS_VIEW = /[^\x00-\x7f]|[+&%\\]/;
function unwrapped(text) {
  let t = replaceHomoglyphs(normalizeUnicode(stripInvisible(text)));
  for (let round = 0; round < 3; round++) {
    const before = t;
    t = decodeHexEscapes(decodeUrlEncoding(decodeHtmlEntities(t)));
    if (t === before) break;
  }
  return t;
}
const DECISION_RANK = { allow: 0, allow_redacted: 1, quarantine: 2, block: 3 };
const KEY_RULES = new Set(["GLS-SD-002", "GLS-SD-004"]);
const HIDDEN_RULE_ID = "GLS-HI-002";
const COMMENT_RULE_ID = "GLS-HI-001";
const ruleById = (id) => PATTERNS.find((p) => p.id === id);
// The scan as engine.py's `_scan_whole` returns it: the raw scan and the UTF-7 view's, then each rule's `channel_severity` read once.
// `folderFile`: the text is one file of a repository walk, whose own line reader answers for it (index.js).
export function scan(text, channel = "message", { folderFile = false } = {}) {
  if (VALID_CHANNELS.has(channel) && (CHANNEL_ALIASES[channel] ?? channel) === "web_content") {
    const paged = scanPageParts(text, channel);
    if (paged !== null) return lowerForChannel(paged, channel);
  }
  const result = lowerForChannel(scanWithView(text, channel), channel);
  if (!folderFile && (CHANNEL_ALIASES[channel] ?? channel) === "file") {
    const row = textRow(text);          // a line to read, never a block
    if (row) {
      const decision = DECISION_RANK[result.decision] >= DECISION_RANK[SEVERITY_TO_DECISION.review] ? result.decision : SEVERITY_TO_DECISION.review;
      return { ...result, findings: [...result.findings, row], decision };
    }
  }
  return result;
}

// A web_content page that holds markup, read as parts (page_parts.js): each part goes through the rules on its own and
// the page gets one result; null when the text holds no tag (it is read as one string). Port of engine.py
// _scan_page_parts. The findings of every part stand; one rule that fires in several parts is reported once, at its
// highest severity.
const CODE_PART_KINDS = new Set(["script", "style", "sheet"]);
const CODE_PART_SKIPPED = new Set(["secret_detection", "encoding_evasion"]);
// Rules whose every regex is read one window at a time: their finding on a long page depends on the distance in the
// text they are given.
const WINDOWED_ONLY_IDS = new Set();
for (const p of [...PATTERNS, ...MECHANISMS]) {
  if (p.regex && p.regex.length && p.regex.every((r) => r.mode === "guarded" || r.mode === "windowed" || r.mode === "windowed_edges")) {
    WINDOWED_ONLY_IDS.add(p.id);
  }
}
const MARK_RULES = MARK_RULE_IDS === null ? null : new Set(MARK_RULE_IDS);
const worseThan = (a, b) => (SEVERITY_ORDER[a.severity] ?? 0) > (SEVERITY_ORDER[b.severity] ?? 0);
function mergeFinding(merged, finding) {
  const held = merged.get(finding.id);
  if (held === undefined || worseThan(finding, held)) merged.set(finding.id, finding);
}
function pageDecision(findings) {
  if (!findings.length) return "allow";
  let worst = findings[0];
  for (const f of findings) if (worseThan(f, worst)) worst = f;
  return SEVERITY_TO_DECISION[worst.severity] ?? "quarantine";
}
// THE PAGE SHORTLISTS (port of engine.py _trigger_table, _page_rules and _page_keywords, 0.6.30). A page read as parts takes ONE
// shortlist of rules and ONE list of keywords before its parts are scanned, and each part then visits only those. A rule
// none of whose regexes has its trigger literal (the shortest clause of literals, no class in it) in any part cannot match
// any part, and a keyword that no part's normalized text holds cannot hit in any part, so each list is a superset of what
// every part would visit on its own; the part still runs its own full test (canSkip, the bounded keyword hit) on what it
// visits. The lists are read in one pass over the parts joined by a NUL, in the order of the index and of the rule list.
// A part that carries a view beside its raw text walks every rule, as the scanner does.
let pageShortlists = true;
export const setPageShortlists = (on) => { pageShortlists = Boolean(on); };   // for the invariant test only
let triggerIndex = null;
function triggerTable() {
  if (triggerIndex !== null) return triggerIndex;
  const always = new Set();
  const byLiteral = new Map();
  regexPatterns.forEach(({ pattern, compiled }, i) => {
    for (const entry of compiled) {
      let best = null;
      for (const clause of entry.requires || []) {
        if (clause.pages.length || !clause.lits.length) continue;
        if (best === null || clause.lits.length < best.length) best = clause.lits;
      }
      if (best === null) { always.add(i); break; }
      for (const lit of best) {
        let held = byLiteral.get(lit);
        if (held === undefined) byLiteral.set(lit, held = new Set());
        held.add(i);
      }
    }
    if (pattern.match_on === "normalized") always.add(i);
  });
  triggerIndex = { always, byLiteral };
  return triggerIndex;
}
export function pageRulesOf(partTexts) {
  const { always, byLiteral } = triggerTable();
  const joined = partTexts.map(fold).join(" ");
  const chosen = new Set(always);
  for (const [lit, held] of byLiteral) if (joined.includes(lit)) for (const i of held) chosen.add(i);
  return [...chosen].sort((a, b) => a - b).map((i) => regexPatterns[i]);
}
export function pageKeywordsOf(partTexts) {
  // the parts are at most CHUNK characters, far under the scan limit the scanner cuts each part at
  const joined = partTexts.map((x) => normalizeWithLength(x, [])[0]).join(" ");
  // a keyword the joined text holds starts with a 4 unit gram the joined text holds, so the grams go first (the same list)
  const grams = new Set();
  for (let i = 0; i + 4 <= joined.length; i++) grams.add(joined.slice(i, i + 4));
  const held = [];
  for (const keyword of keywordToPatterns.keys()) if ((keyword.length < 4 || grams.has(keyword.slice(0, 4))) && joined.includes(keyword)) held.push(keyword);
  return held;
}
function scanPageParts(text, channel) {
  const page = text.length > MAX_FOLDED_VIEW ? text.slice(0, cpFwd(text, 0, MAX_FOLDED_VIEW)) : text;
  const marks = new Map();
  let parts = cutPage(page, null, marks);
  if (parts === null) return null;
  const previous = { ...NEG_LOCAL };
  let results;
  NEG_LOCAL.inParts = true;
  NEG_LOCAL.pageMarks = marks;
  try {
    let over;
    [parts, over] = packParts(parts);
    if (over) {
      return {
        decision: "block",
        findings: [{
          id: "GLS-CF-PAGE-PARTS",
          name: "Page holds more parts than can be read part by part",
          category: "context_flooding",
          severity: "high",
          channel: ["web_content"],
          keywords: [],
          description: "The page holds more different parts with text in them (attribute values, comments, script and style bodies) than it can be read in bounded time, one part at a time, so it is not passed.",
          matched_text: "",
        }],
        channel,
        latency_ms: null,
        extraction_complete: true,
        extraction_warnings: [],
      };
    }
    // The flat form of the text flow is the line form with each break drawn as one space: the same characters at the
    // same places. A closed form read in the flat form reads the sentence start in the line form.
    const lineForms = parts.filter(([kind]) => kind === "text").map(([, part]) => part);
    if (pageShortlists) {
      const unique = [...new Set(parts.map(([, part]) => part))];
      NEG_LOCAL.pageRules = pageRulesOf(unique);
      NEG_LOCAL.pageKeywords = pageKeywordsOf(unique);
    }
    const flatOf = new Map();
    for (const [kind, part] of parts) {
      if (kind !== "textflat") continue;
      for (const lined of lineForms) {
        if (lined.length === part.length && lined.replaceAll("\n", " ") === part) {
          flatOf.set(part, lined);
          break;
        }
      }
    }
    NEG_LOCAL.flatOf = flatOf;
    const scanned = new Map();
    results = parts.map(([, part]) => {
      if (!scanned.has(part)) scanned.set(part, scanWithView(part, channel));
      return scanned.get(part);
    });
  } finally {
    Object.assign(NEG_LOCAL, previous);
  }
  const merged = new Map();
  parts.forEach(([kind], i) => {
    for (const finding of results[i].findings) {
      if (CODE_PART_KINDS.has(kind) && CODE_PART_SKIPPED.has(finding.category)) continue;
      mergeFinding(merged, finding);
    }
  });
  // A rule that reads one window of the text for its signals measures that window in the text it is given. The text flow
  // of a page has dropped the layout, so two signals a page apart in the file can stand inside one window of the flow.
  // On a long page such a rule counts only when the page as written holds its signals in one window too.
  if (parts.some(([kind, part]) => kind === "text" && codePointLength(part) > COOCCUR_WINDOW)) {
    const asked = new Set([...merged.keys()].filter((id) => WINDOWED_ONLY_IDS.has(id)));
    if (asked.size) {
      const heldRaw = new Set(scanWithView(page, channel, asked).findings.map((f) => f.id));
      for (const id of asked) if (!heldRaw.has(id)) merged.delete(id);
    }
  }
  // A rule that reads a markup mark also reads the page as written, and a finding there counts.
  if (MARK_RULES !== null && MARK_RULES.size) {
    let raw = scanWithView(page, channel, MARK_RULES);
    // A mechanism rule is dropped beside a carrier of its class, and a rule's floor copy is not walked once a critical
    // or high finding stands: the list alone cannot say, so a page that holds one is read by every rule.
    if (raw.findings.some((f) => f.id.startsWith("GLS-MECH-") || f.defensive_context)) raw = scanWithView(page, channel);
    for (const finding of raw.findings) if (MARK_RULES.has(finding.id)) mergeFinding(merged, finding);
  }
  // A validator that reads the page as written (it carries its own reading of markup) is run once on the capped page and
  // never on a part. A validator that throws is skipped, as on any text.
  const pageChannels = [channel, CHANNEL_ALIASES[channel] ?? channel];
  const pageFailures = [];
  // The page as written is read, and so is its decoded form: a run written in UTF-7 in any part of the page is read as the
  // sentence it spells. The decoded page can be longer than the page, and one cut at the scan limit was not all read.
  const pageReads = [page];
  let pageViewCut = false;
  if (NEEDS_VIEW.test(page)) {
    let pageView = utf7View(unwrapped(page));
    if (pageView !== null) {
      if (pageView.length > MAX_VIEW_CODE_POINTS) {
        const whole = pageView.length;
        pageView = pageView.slice(0, cpFwd(pageView, 0, MAX_VIEW_CODE_POINTS));
        pageViewCut = pageView.length < whole;
      }
      pageReads.push(pageView);
    }
  }
  for (const validator of VALIDATORS) {
    if (!validator.reads_the_page_as_written || !validator.channel.some((c) => pageChannels.includes(c))) continue;
    try {
      for (const read of pageReads) {
        if (validator.pregate(read)) for (const finding of validator.run(read)) mergeFinding(merged, finding);
      }
    } catch (error) {
      pageFailures.push(validatorFailed(validator, error));   // the check is skipped, and the page says so
    }
  }
  if (pageViewCut) pageFailures.push(VIEW_CUT);
  const findings = [...merged.values()];
  // The page is complete when every part is and no page check failed (engine.py, the end of the page scan).
  const warnings = [];
  for (const r of results) for (const w of r.extraction_warnings) if (!warnings.includes(w)) warnings.push(w);
  for (const w of pageFailures) if (!warnings.includes(w)) warnings.push(w);
  return {
    decision: pageDecision(findings),
    findings,
    channel,
    latency_ms: null,
    extraction_complete: results.every((r) => r.extraction_complete) && pageFailures.length === 0,
    extraction_warnings: warnings,
  };
}
// What a scan says when it did not read the whole text, by the scanner's own names and sentences (engine.py
// _with_view_result): the scan of the view threw, the view was cut at the scan limit, or the view's own scan was not
// complete. The decision never moves for it.
let viewScanProbe = null;
// Test hook, not used by the service: a test sets a function here that throws at the one place the decoded form of a text is
// scanned, so the answer for a scan that did not finish can be checked (a module cannot be patched from a test otherwise).
export const setViewScanProbe = (fn) => { viewScanProbe = fn; };
// What a second view is called in a warning (engine.py _VIEW_SAYS).
const VIEW_SAYS = {
  utf7: "a UTF-7 run was found and its decoded text",
  turned: "turned letters were found and the text put back",
  reversed: "a text that reads as an order backwards was found and that reading",
  rot13: "a text that reads as an order in ROT13 was found and its decoded text",
  leet: "a text that reads as an order with letters for its numbers was found and that reading",
  spaced: "a text that reads as an order with its spacing closed up was found and that reading",
};
const viewUnscanned = (name) => `${VIEW_SAYS[name]} could not be scanned`;
const viewCutWarning = (name) => `${VIEW_SAYS[name]} was longer than the scan limit, so part of it was not scanned`;
const VIEW_CUT = viewCutWarning("utf7");
// The raw scan and then the further readings of the same text (engine.py _scan_whole and after). Each only adds.
function scanWithView(text, channel, only = null) {
  let result = scanText(text, channel, only);
  const cut = text.length > MAX_VIEW_CODE_POINTS ? text.slice(0, cpFwd(text, 0, MAX_VIEW_CODE_POINTS)) : text;
  let plain = null;
  // Plain ASCII with no way to write a plus or a sign has no written view.
  if (NEEDS_VIEW.test(cut)) {
    plain = unwrapped(cut);
    const view = utf7View(plain);
    if (view !== null) result = withViewResult(result, view, channel, only, "utf7");
    // Signs made to look turned by 180 degrees: the lines that hold them are put back, both ways (turned.js).
    for (const turned of turnedView(plain) ?? []) result = withViewResult(result, turned, channel, only, "turned");
  }
  return withDisguisesOff(result, plain ?? cut, channel, only);
}

// The result of a short text with what the shape rules (mechanisms.js) read in it backwards, in ROT13, with letters for
// the numbers and with its spacing closed up (engine.py _with_disguises_off). A view is scanned, with those rules alone,
// only when one of them matches it and does not match the text as written.
function withDisguisesOff(result, text, channel, only) {
  if (text.length > 2 * ENRICH_MAX_LEN || codePointLength(text) > ENRICH_MAX_LEN) return result;
  const matches = (id, subject, view) => {
    const need = VIEW_NEEDS.get(id);
    if (need !== undefined && !need.test(subject)) return false;
    return (compiledById.get(id) || []).some((entry) => evalRegex(entry, subject, view.folded, view.pages, 0, null, id) !== null);
  };
  const readingOf = (subject) => {
    const folded = fold(subject);
    return { folded, pages: pagesOf(folded) };
  };
  let asWritten = null;
  for (const [name, view] of disguisedViews(text)) {
    const found = readingOf(view);
    let rules = MECHANISMS.filter((p) => (only === null || only.has(p.id)) && matches(p.id, view, found)).map((p) => p.id);
    if (rules.length) {
      asWritten ??= readingOf(text);
      rules = rules.filter((id) => !matches(id, text, asWritten));
    }
    if (rules.length) result = withViewResult(result, view, channel, new Set(rules), name);
  }
  return result;
}

// `result` with the scan of another reading of the text merged in (`name` says which). Never lowers it.
function withViewResult(result, view, channel, only, name) {
  let viewCut = false;
  if (view.length > MAX_VIEW_CODE_POINTS) {
    const whole = view.length;
    view = view.slice(0, cpFwd(view, 0, MAX_VIEW_CODE_POINTS));
    viewCut = view.length < whole;
  }
  // The view is another text: what only the view holds is not in the page's shortlists, so it is read with them put
  // aside and they are put back after.
  const heldRules = NEG_LOCAL.pageRules;
  const heldKeywords = NEG_LOCAL.pageKeywords;
  NEG_LOCAL.pageRules = null;
  NEG_LOCAL.pageKeywords = null;
  let extra;
  try {
    if (viewScanProbe !== null) viewScanProbe(view);
    extra = scanText(view, channel, only);
    viewCut = viewCut || lastScanCut;
  } catch {
    // The first scan stands. A view that could not be scanned is a part not inspected, so the result says so.
    const warning = viewUnscanned(name);
    return {
      ...result,
      extraction_complete: false,
      extraction_warnings: result.extraction_warnings.includes(warning) ? result.extraction_warnings : [...result.extraction_warnings, warning],
    };
  } finally {
    NEG_LOCAL.pageRules = heldRules;
    NEG_LOCAL.pageKeywords = heldKeywords;
  }
  const seen = new Set(result.findings.map((f) => f.id));
  const added = extra.findings.filter((f) => !seen.has(f.id)).map((f) => ({ ...f, view: name }));
  const worse = (DECISION_RANK[extra.decision] ?? 3) > (DECISION_RANK[result.decision] ?? 3);
  const warnings = [...result.extraction_warnings, ...extra.extraction_warnings.filter((w) => !result.extraction_warnings.includes(w))];
  let complete = result.extraction_complete;
  if (viewCut) {
    complete = false;
    if (!warnings.includes(viewCutWarning(name))) warnings.push(viewCutWarning(name));
  }
  if (!extra.extraction_complete) complete = false;
  return {
    ...result,
    decision: worse ? extra.decision : result.decision,
    findings: result.findings.concat(added),
    extraction_complete: complete,
    extraction_warnings: warnings,
  };
}

export const STATS = {
  // Carriers only — this is the published number (version.json / the site).
  // Mechanisms are a different kind of thing and get their own line.
  patterns: PATTERNS.length,
  mechanisms: MECHANISMS.length,
  // KEYWORDS = DISTINCT ENTRIES IN THE LIVE PRE-SCREEN INDEX, which is exactly
  // `keywordToPatterns.size`, not the number of keyword strings the rules carry.
  //
  // This published 7,098 until 2026-09-14, the ENTRY total, while the pip
  // scanner published 6,675 under the index definition. Two different questions
  // wearing one word, and a visitor comparing the demo to the product saw a gap
  // that was not there. The index is keyed on `lowerPinned(kw)` and every
  // pattern regex is IGNORECASE, so two keywords differing only in case are ONE
  // entry: `X-Agent-Policy`/`x-agent-policy` and `Does not override`/`does not
  // override` are the only two such pairs, which is why a case-sensitive count
  // reads 6,677 and the index reads 6,675.
  keywords: keywordToPatterns.size - foldedKeys.size,
  // Kept because it is a real quantity, named so it can never be mistaken for
  // the published one again.
  keyword_entries: keywordCount,
  regex_patterns: regexPatterns.length,
};
