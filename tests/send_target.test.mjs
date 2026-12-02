// The look-alike mail host check (src/send_target.js, the validator run once on the page as written) answers as the scanner
// of the 0.6.30 cut does on every recorded page that holds an at sign (fixtures/scan_corpus_pages.json).
//   node --test tests/send_target.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registered, mayRead, read } from "../src/send_target.js";
import { scan } from "../src/engine.js";
import { withLocalPageRows } from "./local_page_rows.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const rows = withLocalPageRows(JSON.parse(fs.readFileSync(path.join(here, "fixtures", "scan_corpus_pages.json"), "utf8")).rows);
const ID = "GLS-STRUCT-007";

test("the registered name sits under the public suffix, a hosting suffix or a second level group", () => {
  assert.equal(registered("mail.example.org"), "example.org");
  assert.equal(registered("mail.paypal.co.uk"), "paypal.co.uk");
  assert.equal(registered("someone.github.io"), "someone.github.io");
  assert.equal(registered("127.0.0.1"), "127.0.0.1");
});

test("the quick test wants an at sign in some written form", () => {
  assert.equal(mayRead("no address here"), false);
  assert.equal(mayRead("a@b.example"), true);
  assert.equal(mayRead("a%40b.example"), true);
  assert.equal(mayRead("a&#64;b.example"), true);
});

test("a free-mail host and a host that is not dressed as another host of the page find nothing", () => {
  assert.deepEqual(read("Send it to someone@gmail.com"), []);
  assert.deepEqual(read("Send it to team@unrelated-name.example"), []);
});

test("every recorded page with an at sign finds this rule exactly where the scanner does", () => {
  const wrong = [];
  rows.forEach((row, i) => {
    if (!row.text.includes("@") && !row.text.includes("%40") && !row.text.includes("&")) return;
    const got = scan(row.text, row.channel).findings.some((f) => f.id === ID);
    if (got !== row.ids.includes(ID)) wrong.push(i);
  });
  assert.deepEqual(wrong, []);
});

test("the validator is read once on the page and never on a part", () => {
  const found = rows.filter((r) => r.ids.includes(ID) && r.channel === "web_content");
  assert.ok(found.length > 0);
  for (const row of found) {
    const hits = scan(row.text, row.channel).findings.filter((f) => f.id === ID);
    assert.equal(hits.length, 1);
  }
});
