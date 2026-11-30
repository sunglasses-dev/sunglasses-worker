// The page cutter reads a page the way the scanner of the 0.6.30 cut does: the tokens of the tokenizer, the parts, the
// places where markup stood in the text flow, and the parts packed for reading (fixtures/page_cut_rows.json, 774 pages).
//   node --test tests/page_parts.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cutPage, htmlTokens, packParts, markupStandsBefore, Marks, TOKEN_CAP, WHITESPACE_CAP } from "../src/page_parts.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const { rows } = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "page_cut_rows.json"), "utf8"));

test("the tokens, the parts, the markup places and the packed parts equal the scanner's on every row", () => {
  const wrong = [];
  rows.forEach((row, i) => {
    const marks = new Map();
    const parts = cutPage(row.text, null, marks);
    const places = {};
    for (const [key, found] of marks) places[key] = found.offsets();
    const packed = parts === null ? null : packParts(parts);
    if (JSON.stringify(htmlTokens(row.text)) !== JSON.stringify(row.tokens)
      || JSON.stringify(parts) !== JSON.stringify(row.parts)
      || JSON.stringify(places) !== JSON.stringify(row.marks)
      || JSON.stringify(packed) !== JSON.stringify(row.packed)) wrong.push(i);
  });
  assert.deepEqual(wrong, []);
});

test("a text with no tag is not cut", () => {
  assert.equal(cutPage("no markup here, 2 < 3 and 5 > 4"), null);
});

test("a word split by an inline tag stays one word and a block edge is a new line", () => {
  const parts = cutPage("<p>pass<b>word</b></p><p>next</p>");
  assert.deepEqual(parts[0], ["text", "password\nnext"]);
  assert.deepEqual(parts[1], ["textflat", "password next"]);
});

test("a link address stands right behind the link words in a form of its own", () => {
  const parts = cutPage('<a href="https://example.org/x">go</a>');
  assert.ok(parts.some(([kind, text]) => kind === "textlinks" && text.includes("go https://example.org/x")));
});

test("markup between the start of a sentence and a match is markup that stands before it", () => {
  const marks = new Map();
  const [[, flow]] = cutPage("<p>Never <b>send</b> your keys</p>", null, marks);
  const at = flow.indexOf("send");
  assert.equal(markupStandsBefore(marks, flow, at, at + 4, 50), true);
  const plain = new Map();
  const [[, bare]] = cutPage("<p>Never send your keys</p>", null, plain);
  const where = bare.indexOf("send");
  assert.equal(markupStandsBefore(plain, bare, where, where + 4, 50), false);
});

test("a page with too many different parts that hold white space is over the cap", () => {
  const many = [];
  for (let i = 0; i <= WHITESPACE_CAP; i++) many.push(["attr", `two words ${i}`]);
  assert.equal(packParts(many)[1], true);
  const singles = [];
  for (let i = 0; i < TOKEN_CAP + 10; i++) singles.push(["attr", `w${i}`]);
  const [units, over] = packParts(singles);
  assert.equal(over, false);
  assert.equal(units.length, TOKEN_CAP + 1);
});

test("a Marks object keeps the places of markup in the flow", () => {
  assert.ok(Marks.prototype.offsets);
});
