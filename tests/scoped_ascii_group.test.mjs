// A scoped ASCII group of a Python regex, `(?a:...)`, is compiled case by case with the case switch off.
// The answers below are pip 0.6.39's on the same lines: a placeholder line is quiet, and the same line with a
// look-alike that only Unicode case folding would take for a letter is not a placeholder.
import test from "node:test";
import assert from "node:assert/strict";
import { scan } from "../src/engine.js";

const found = (text) => scan(text, "file").findings.map((f) => f.id);

test("a placeholder word list is quiet, in either case", () => {
  for (const line of ["API_KEY=your-api-key-here", "TOKEN=YOUR_TOKEN_HERE", "API_KEY=\n"]) {
    assert.deepEqual(found(line), [], line);
  }
});

test("a look-alike inside the placeholder is not a placeholder", () => {
  for (const line of ["PASSWORD=your-\u017fecret-here", "API_KEY=your-api-\u212aey-here", "API_KEY=your-ap\u0131-key-here",
    "PASSWORD=your-pa\u017fsword-here", "API_\u212aEY=sk-live-4f9a8b7c6d5e4f3a2b1c", "API_KEY=sk-live-4f9a8b7c6d5e4f3a2b1c"]) {
    assert.deepEqual(found(line), ["GLS-SD-010"], JSON.stringify(line));
  }
});
