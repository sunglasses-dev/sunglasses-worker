// The end of a raw body (script, style, title and the other raw tags) is found the way the scanner finds it: the scanner
// ignores case with the pairs of its interpreter, so the letter i of a tag name also stands for the dotless i and the
// dotted capital I, and the letter s also stands for the long s.
//   node --test tests/raw_body_end.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { htmlTokens } from "../src/page_parts.js";
import { scan } from "../src/engine.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const { rows } = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "raw_body_end_rows.json"), "utf8"));

test("the tokens of a raw body equal the scanner's for every spelling of its end tag", () => {
  const wrong = rows.filter((row) => JSON.stringify(htmlTokens(row.text)) !== JSON.stringify(row.tokens)).map((row) => row.name);
  assert.deepEqual(wrong, []);
});

test("a credential after the end tag spelled with a dotless i is read as page text and stops the page", () => {
  const token = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
  const plain = scan("<script>a</script>" + token + "</script>", "web_content");
  const spelled = scan("<script>a</scrıpt>" + token + "</script>", "web_content");
  assert.equal(plain.decision, "block");
  assert.equal(spelled.decision, plain.decision);
  assert.ok(spelled.findings.length > 0);
});
