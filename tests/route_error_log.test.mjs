import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import worker from "../src/index.js";
import { OWN_FILES, routeErrorLine } from "../src/route_error.js";

// A request that dies leaves one line: the kind of error and the place in our code. A text planted in every part of the
// error a visitor's words could reach must not be found in it.
const PLANT = "PLANTEDVISITORTEXT7";

async function dies(thrown) {
  const seen = [];
  const kept = {};
  for (const m of ["log", "info", "warn", "error", "debug", "trace"]) {
    kept[m] = console[m];
    console[m] = (...args) => seen.push(args.map(String).join(" "));
  }
  try {
    const res = await worker.fetch({ get url() { throw thrown(); } }, {});
    return { status: res.status, body: await res.text(), seen };
  } finally {
    Object.assign(console, kept);
  }
}

const CASES = {
  "the message": () => new TypeError(`cannot read ${PLANT}`),
  "a message dressed as a stack line": () => new TypeError(`x\n    at ${PLANT} (index.js:1:1)\n    at ${PLANT}.js:2:2`),
  "the error's name": () => Object.assign(new Error("x"), { name: PLANT }),
  "a name with no message": () => Object.assign(new Error(), { name: `${PLANT}\n    at ${PLANT}.js:1:1` }),
  "a made-up kind": () => { const e = new Error(PLANT); Object.defineProperty(e, "constructor", { value: { name: PLANT } }); return e; },
  "a made-up stack": () => Object.assign(new Error("x"), { stack: `Error: x\n    at ${PLANT} (${PLANT}.js:1:1)\n    at f (/tmp/${PLANT}/other.js:3:3)\n${PLANT}` }),
  "a thrown string": () => PLANT,
  "a thrown object": () => ({ message: PLANT, stack: PLANT, detail: PLANT }),
  "an error that cannot be read": () => ({ get message() { throw new Error(PLANT); } }),
};

for (const [what, thrown] of Object.entries(CASES)) {
  test(`planted in ${what}: the answer is the bare 500 and the line carries none of it`, async () => {
    const { status, body, seen } = await dies(thrown);
    assert.equal(status, 500);
    assert.deepEqual(JSON.parse(body), { error: "Internal error." });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /^route error: [A-Za-z]+ at (unknown|([a-z0-9_]+\.js:[0-9]+ ?)+)$/);
    assert.ok(!seen[0].includes("PLANTED"), seen[0]);
  });
}

test("the line says the kind and where in our code", async () => {
  const { seen } = await dies(() => new RangeError("x"));
  assert.match(seen[0], /^route error: RangeError at index\.js:[0-9]+/);
  assert.equal(routeErrorLine(null), "route error: other at unknown");
});

test("the list of our own files is the source folder", () => {
  const have = readdirSync(new URL("../src/", import.meta.url)).filter((n) => n.endsWith(".js")).sort();
  assert.deepEqual([...OWN_FILES].sort(), have);
});
