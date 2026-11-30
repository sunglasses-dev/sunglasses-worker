// The folded keys of the served rules. The scanner from 0.6.29 on indexes a keyword that reads differently after the
// scan's own fold in that reading BESIDE the written one. The compiler writes the pairs (read from the scanner's own
// helpers and exclusions) and the engine indexes each one right after its written key. A scan of a text that holds only
// the folded reading must find a rule that is a list of keywords, and the folded keys are never counted as keywords.
import test from "node:test";
import assert from "node:assert/strict";
import { PATTERNS } from "../src/patterns.js";
import { MECHANISMS } from "../src/mechanisms.js";
import { scan, STATS } from "../src/engine.js";
import { lowerPinned } from "../src/pinned.js";

const withPairs = PATTERNS.filter((p) => (p.folded_keywords || []).length);
const keywordOnly = withPairs.filter((p) => !(p.regex && p.regex.length));

test("the compiled set carries folded pairs, each naming a written key of its own rule", () => {
  assert.ok(withPairs.length > 0, "no rule carries a folded pair");
  for (const p of withPairs) {
    const written = new Set((p.keywords || []).map((k) => lowerPinned(k)));
    for (const pair of p.folded_keywords) {
      assert.equal(pair.length, 2);
      assert.ok(written.has(lowerPinned(pair[0])), "a pair names a key the rule does not carry");
      assert.notEqual(pair[1], lowerPinned(pair[0]));
      assert.ok(pair[1].length >= 4, "a folded reading shorter than the scanner's minimum is indexed");
    }
  }
});

test("a rule that is a list of keywords is found by the folded reading alone", () => {
  assert.ok(keywordOnly.length > 0, "no keyword-only rule carries a folded pair");
  let read = 0;
  for (const p of keywordOnly) {
    const channel = (p.channel || ["message"])[0];
    for (const [, folded] of p.folded_keywords) {
      const found = scan(folded, channel).findings.some((f) => f.id === p.id);
      assert.ok(found, `a keyword-only rule is not found by its folded reading on ${channel}`);
      read++;
    }
  }
  assert.ok(read >= keywordOnly.length);
});

test("the folded keys are not counted as keywords, the count is the distinct written keys", () => {
  const written = new Set();
  for (const p of [...PATTERNS, ...MECHANISMS]) for (const k of p.keywords || []) written.add(lowerPinned(k));
  assert.equal(STATS.keywords, written.size);
});
