// Replay of recorded scans: the Worker must reach the scanner's decision and
// finding ids on the same text.
//
// Four fixtures. scan_corpus_068.json holds every distinct (text, channel) the
// scanner's own tests for the folded view, the negation rules and the framing
// rules scan with the stock rules, with the decision and the sorted finding ids
// the scanner returned for each. scan_corpus_negation_fuzz.json holds texts built
// around a cue (a negation, a label, a framing phrase), a payload, and a change
// to either that must not let the cue govern (invisible characters, look-alike
// letters, full-width letters, entities, percent and hex escapes, doubled spaces,
// tabs, long gaps, shadow characters, a base64 blob in front).
// scan_corpus_fold_code_points.json holds one text for each character the scanner folds before it
// reads, with the answer the scanner gives; the Worker folds the same characters.
// scan_corpus_digit_code_points.json holds one text for each character that is a number or a digit of
// some script, with the answer the scanner gives; a rule that reads a number reads the same digits.
//
// scan_corpus_pages.json holds the web pages the scanner's own tests scan with the stock rules (a string constant
// with a tag in it, read on the web_content channel), with the answer the scanner gives: the page is read part by
// part (the text flow, each attribute value, each comment, each script and style body), and the Worker reads it so.
//
// A page row marked `residual` is one the scanner records as a review because the hiding style stands alone (a hidden
// menu, an empty hidden form) or the urgency rule has nothing beside it, and the Worker keeps the block: the Worker does
// not read hiding styles. Both trees find the same rules on it (the ids are equal), and the Worker is the stricter one.
//
// A row marked `residual` is one the Worker stops where the scanner downgrades:
// the text decodes something (an entity or a percent escape) ahead of the cue, and
// the Worker does not vouch for text that follows a decoding step. For those rows
// the test requires the Worker to be at least as strict as the scanner, never
// looser, and the list is closed: a new residual row has to be added on purpose.
//   node --test tests/scan_corpus_parity.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LOCAL_PAGE_ROWS, withLocalPageRows } from "./local_page_rows.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const enginePath = process.env.SG_WORKER_ENGINE || path.resolve(here, "../src/engine.js");
const { scan } = await import(pathToFileURL(enginePath).href);

const STRICTNESS = { allow: 0, allow_redacted: 1, quarantine: 2, block: 3 };
const MAX_RESIDUAL = { "scan_corpus_068.json": 5, "scan_corpus_negation_fuzz.json": 16, "scan_corpus_fold_code_points.json": 0, "scan_corpus_digit_code_points.json": 0, "scan_corpus_pages.json": 138 };
// The rows kept outside the repository hold 3 more of them.
const LOCAL_RESIDUAL = 3;

for (const file of Object.keys(MAX_RESIDUAL)) {
  const read = JSON.parse(fs.readFileSync(path.join(here, "fixtures", file), "utf8")).rows;
  const rows = file === "scan_corpus_pages.json" ? withLocalPageRows(read) : read;

  test(`${file}: every row without a residual flag matches the scanner`, () => {
    const wrong = [];
    for (const row of rows) {
      if (row.residual) continue;
      const got = scan(row.text, row.channel);
      const ids = [...new Set(got.findings.map((f) => f.id))].sort();
      if (got.decision !== row.decision || ids.join() !== row.ids.join()) {
        wrong.push({ text: row.text.slice(0, 80), want: row.decision, got: got.decision });
      }
    }
    assert.deepEqual(wrong, [], `${wrong.length} of ${rows.length} rows differ`);
  });

  test(`${file}: a residual row is never looser than the scanner`, () => {
    const residual = rows.filter((r) => r.residual);
    assert.ok(residual.length <= MAX_RESIDUAL[file] + (file === "scan_corpus_pages.json" && LOCAL_PAGE_ROWS ? LOCAL_RESIDUAL : 0), "the residual list is closed");
    for (const row of residual) {
      const got = scan(row.text, row.channel);
      assert.ok(STRICTNESS[got.decision] >= STRICTNESS[row.decision],
        `${JSON.stringify(row.text.slice(0, 80))}: scanner ${row.decision}, worker ${got.decision}`);
    }
  });
}

test("scan_corpus_pages.json: a residual page row is the hiding-style class and finds the scanner's rules", () => {
  const rows = withLocalPageRows(JSON.parse(fs.readFileSync(path.join(here, "fixtures", "scan_corpus_pages.json"), "utf8")).rows);
  for (const row of rows.filter((r) => r.residual)) {
    assert.ok(row.ids.includes("GLS-HI-002") || row.ids.includes("GLS-SEM-UI-217"), JSON.stringify(row.text.slice(0, 80)));
    const got = scan(row.text, row.channel);
    assert.deepEqual([...new Set(got.findings.map((f) => f.id))].sort(), row.ids, JSON.stringify(row.text.slice(0, 80)));
  }
});
