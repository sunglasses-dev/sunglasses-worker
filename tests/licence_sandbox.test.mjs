// Which Polar address the licence route may call: production by default, or Polar's separate sandbox
// when the worker's own setting names it, and nothing else. Local only: the provider is a stub.
//
// Polar's pages (polar.sh/docs, read 2026-12-12): the sandbox is "a separate Polar environment" with "its own API at
// `https://sandbox-api.polar.sh`" and "its own accounts, organizations, products, customers and access tokens";
// "Production tokens don't work in the sandbox"; the validate path is the same under both servers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

globalThis.fetch = async () => { throw new Error("network blocked in tests"); };

const mod = await import("../src/licence.js");
const worker = (await import("../src/index.js")).default;
const vectors = JSON.parse(readFileSync(new URL("./fixtures/licence_vectors.json", import.meta.url), "utf8"));

const PRODUCTION = "https://api.polar.sh";
const SANDBOX = "https://sandbox-api.polar.sh";
const PATH = "/v1/customer-portal/license-keys/validate";
const ORG_ID = "11111111-2222-4333-8444-555555555555";
const BENEFIT_ID = "99999999-8888-4777-8666-555555555555";
const KEY = "SUNGLASSES-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA";
const NOW = new Date("2026-12-17T10:00:00Z");
const allow = { limit: async () => ({ success: true }) };

const env = (over = {}) => ({
  LICENCE_MINT_SEED: vectors.seed_hex, MINT_KEY_FP: vectors.fingerprint,
  POLAR_ORGANIZATION_ID: ORG_ID, POLAR_BENEFIT_ID: BENEFIT_ID,
  LICENCE_IP_LIMITER: allow, LICENCE_KEY_LIMITER: allow, LICENCE_ROUTE_LIMITER: allow, ...over,
});
const granted = () => ({
  id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", organization_id: ORG_ID, benefit_id: BENEFIT_ID, status: "granted",
  expires_at: "2027-12-17T00:00:00Z", customer: { name: "Example Org", email: "buyer@example.invalid" },
});
const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
function provider(answer = () => reply(granted())) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return answer(url, init); };
  fn.calls = calls;
  return fn;
}
const request = (body = { key: KEY }, headers = { "content-type": "application/json" }, url = "https://sunglasses.dev/api/licence") =>
  new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
// The test key stands in for the throwaway sandbox key: its fingerprint is handed to the route as the pairing
// constant, so the rows can exercise the sandbox address. The shipped constant stays null until the real key exists.
const SANDBOX_KEY_FP = vectors.fingerprint;
const OTHER_SEED = "ab".repeat(32);
const run = (environment, stub = provider(), req = request(), options = { sandboxFp: SANDBOX_KEY_FP }) =>
  mod.licenceRoute(req, environment, { now: NOW, fetchImpl: stub, ...options });

test("unset, empty or null: the production address", async () => {
  for (const setting of [undefined, null, ""]) {
    const stub = provider();
    const res = await run(env({ POLAR_API_BASE: setting }), stub, request(), { sandboxFp: null });
    assert.equal(res.status, 200, String(setting));
    assert.deepEqual(stub.calls.map((c) => c.url), [PRODUCTION + PATH]);
  }
});

test("the sandbox address is used only when the setting names exactly it, and the call is otherwise the same", async () => {
  const prod = provider();
  const box = provider();
  const a = await run(env(), prod, request(), { sandboxFp: null });
  const b = await run(env({ POLAR_API_BASE: SANDBOX }), box);
  assert.deepEqual(box.calls.map((c) => c.url), [SANDBOX + PATH]);
  const [p, s] = [prod.calls[0].init, box.calls[0].init];
  assert.equal(s.method, p.method);
  assert.deepEqual(s.headers, p.headers);
  assert.equal(s.body, p.body);
  assert.equal(s.redirect, "error");
  assert.deepEqual(Object.keys(JSON.parse(s.body)).sort(), ["benefit_id", "key", "organization_id"]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
});

test("the answer to a buyer is the same bytes under both addresses", async () => {
  const a = await (await run(env(), provider(), request(), { sandboxFp: null })).text();
  const b = await (await run(env({ POLAR_API_BASE: SANDBOX }))).text();
  assert.equal(a, b);
  for (const patch of [{ status: "revoked" }, { organization_id: "00000000-0000-4000-8000-000000000000" }]) {
    const stub = () => reply({ ...granted(), ...patch });
    const x = await run(env(), provider(stub), request(), { sandboxFp: null });
    const y = await run(env({ POLAR_API_BASE: SANDBOX }), provider(stub));
    assert.equal(x.status, y.status);
    assert.equal(await x.text(), await y.text());
  }
});

const REFUSED = [
  PRODUCTION + "/", SANDBOX + "/", PRODUCTION + PATH, "http://api.polar.sh", "http://sandbox-api.polar.sh",
  "HTTPS://API.POLAR.SH", "https://API.polar.sh", "https://sandbox-api.polar.sh:443", "https://api.polar.sh:8443",
  "https://api.polar.sh@evil.example", "https://evil.example@api.polar.sh", "https://user:pw@sandbox-api.polar.sh",
  "https://api.polar.sh.evil.example", "https://sandbox-api.polar.sh.evil.example", "https://evilapi.polar.sh",
  "https://sandbox.polar.sh", "https://polar.sh", "https://docs.polar.sh", "https://api.polar.sh#x", "https://api.polar.sh?x=1",
  " " + PRODUCTION, PRODUCTION + " ", PRODUCTION + "\n", "​" + PRODUCTION, PRODUCTION + "​",
  "api.polar.sh", "//api.polar.sh", "polar", "sandbox", "production", "null", "undefined", "https://", "https://localhost",
  "https://127.0.0.1", "https://[::1]", "file:///etc/passwd", "javascript:alert(1)",
  0, 1, true, false, {}, [], [PRODUCTION], { toString: () => PRODUCTION },
];

test("anything else is refused as not configured, with no call to anyone", async () => {
  for (const setting of REFUSED) {
    const stub = provider();
    const res = await run(env({ POLAR_API_BASE: setting }), stub);
    assert.equal(res.status, 503, JSON.stringify(setting));
    assert.equal((await res.json()).code, "not_configured", JSON.stringify(setting));
    assert.deepEqual(stub.calls, [], JSON.stringify(setting));
  }
});

test("polarBase answers the two addresses and nothing else", () => {
  assert.equal(mod.polarBase(undefined), PRODUCTION);
  assert.equal(mod.polarBase(""), PRODUCTION);
  assert.equal(mod.polarBase(SANDBOX), SANDBOX);
  for (const setting of REFUSED) assert.equal(mod.polarBase(setting), null, JSON.stringify(setting));
});

test("a request cannot choose the address: not by body, header, query string or path", async () => {
  const stub = provider();
  const res = await run(env(), stub, request(
    { key: KEY, polar_api_base: SANDBOX, base: "https://evil.example", POLAR_API_BASE: SANDBOX },
    { "content-type": "application/json", "x-polar-api-base": SANDBOX, "polar-api-base": SANDBOX, host: "sandbox-api.polar.sh" },
    "https://sunglasses.dev/api/licence?polar_api_base=" + SANDBOX + "&base=https://evil.example"), { sandboxFp: null });
  assert.equal(res.status, 200);
  assert.deepEqual(stub.calls.map((c) => c.url), [PRODUCTION + PATH]);
});

test("through the real entry point the shipped pairing constant decides: the sandbox address is refused until it names a key", async () => {
  const stub = provider();
  globalThis.fetch = stub;
  try {
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const prod = await worker.fetch(request(), env(), ctx);
    assert.equal(prod.status, 200);
    assert.deepEqual(stub.calls.map((c) => c.url), [PRODUCTION + PATH]);
    // The test key is not the sandbox key, so the sandbox address answers not available and nobody is called.
    assert.notEqual(mod.SANDBOX_MINT_FP, vectors.fingerprint);
    const box = await worker.fetch(request(), env({ POLAR_API_BASE: SANDBOX }), ctx);
    assert.equal(box.status, 503);
    assert.equal(stub.calls.length, 1);
    const bad = await worker.fetch(request(), env({ POLAR_API_BASE: "https://evil.example" }), ctx);
    assert.equal(bad.status, 503);
    assert.equal(stub.calls.length, 1);
  } finally {
    globalThis.fetch = async () => { throw new Error("network blocked in tests"); };
  }
});

test("the shipped pairing constant is unset or a plain 64-character fingerprint", () => {
  assert.ok(mod.SANDBOX_MINT_FP === null || /^[0-9a-f]{64}$/.test(mod.SANDBOX_MINT_FP));
});

// ---- the pairing: the sandbox address works only with the sandbox key, and that key only with the sandbox address

async function pair(base, useSandboxKey, stub = provider(), options) {
  let environment = env({ POLAR_API_BASE: base });
  if (!useSandboxKey) {
    // a second key, standing for the production key: the fingerprint its seed really makes
    const probe = await mod.mintLicence({ seed: OTHER_SEED, licenceId: "P-x", org: "x", now: NOW, expiresAt: "2027-12-18T00:00:00Z" });
    environment = env({ POLAR_API_BASE: base, LICENCE_MINT_SEED: OTHER_SEED, MINT_KEY_FP: probe.key_id });
  }
  const res = await run(environment, stub, request(), options ?? { sandboxFp: SANDBOX_KEY_FP });
  return { res, stub };
}

test("pair 1: sandbox address with the sandbox key goes through", async () => {
  const { res, stub } = await pair(SANDBOX, true);
  assert.equal(res.status, 200);
  assert.deepEqual(stub.calls.map((c) => c.url), [SANDBOX + PATH]);
});

test("pair 2: sandbox address with any other key is refused before any call", async () => {
  const { res, stub } = await pair(SANDBOX, false);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "not_configured");
  assert.deepEqual(stub.calls, []);
});

test("pair 3: the production address with the sandbox key is refused before any call", async () => {
  for (const base of [undefined, "", PRODUCTION]) {
    const { res, stub } = await pair(base, true);
    assert.equal(res.status, 503, String(base));
    assert.equal((await res.json()).code, "not_configured");
    assert.deepEqual(stub.calls, [], String(base));
  }
});

test("pair 4: the production address with any other key goes through", async () => {
  const { res, stub } = await pair(PRODUCTION, false);
  assert.equal(res.status, 200);
  assert.deepEqual(stub.calls.map((c) => c.url), [PRODUCTION + PATH]);
});

test("while the pairing constant is unset, the sandbox address is refused with every key and production is not affected", async () => {
  for (const useSandboxKey of [true, false]) {
    const { res, stub } = await pair(SANDBOX, useSandboxKey, provider(), { sandboxFp: null });
    assert.equal(res.status, 503);
    assert.deepEqual(stub.calls, []);
  }
  const { res } = await pair(PRODUCTION, false, provider(), { sandboxFp: null });
  assert.equal(res.status, 200);
});

test("addressMatchesKey is the whole rule", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);
  assert.equal(mod.addressMatchesKey(SANDBOX, A, A), true);
  assert.equal(mod.addressMatchesKey(SANDBOX, B, A), false);
  assert.equal(mod.addressMatchesKey(PRODUCTION, A, A), false);
  assert.equal(mod.addressMatchesKey(PRODUCTION, B, A), true);
  assert.equal(mod.addressMatchesKey(SANDBOX, A, null), false);
  assert.equal(mod.addressMatchesKey(PRODUCTION, A, null), true);
  assert.equal(mod.addressMatchesKey(SANDBOX, undefined, A), false);
  assert.equal(mod.addressMatchesKey(SANDBOX, A, undefined), false);
});

test("control: with the guard cut out, the two wrong pairs go through, so the rows above can fail", async () => {
  const path = fileURLToPath(new URL("../src/licence.js", import.meta.url));
  const github = pathToFileURL(fileURLToPath(new URL("../src/github.js", import.meta.url))).href;
  const source = readFileSync(path, "utf8");
  const guard = '  if (!addressMatchesKey(base, minted.keyId, sandboxFp)) return refuse("not_configured", 503);\n';
  assert.equal(source.split(guard).length, 2, "the guard line is present exactly once");
  const pinned = pathToFileURL(fileURLToPath(new URL("../src/pinned.js", import.meta.url))).href;
  const copy = source.replace(guard, "").replace('from "./github.js"', `from "${github}"`).replace('from "./pinned.js"', `from "${pinned}"`);
  const dir = mkdtempSync(join(tmpdir(), "licence-control-"));
  const file = join(dir, "licence_without_guard.mjs");
  writeFileSync(file, copy);
  try {
    const bare = await import(pathToFileURL(file).href);
    const probe = await mod.mintLicence({ seed: OTHER_SEED, licenceId: "P-x", org: "x", now: NOW, expiresAt: "2027-12-18T00:00:00Z" });
    const wrongSandbox = await bare.licenceRoute(request(), env({ POLAR_API_BASE: SANDBOX, LICENCE_MINT_SEED: OTHER_SEED, MINT_KEY_FP: probe.key_id }),
      { now: NOW, fetchImpl: provider(), sandboxFp: SANDBOX_KEY_FP });
    const wrongProduction = await bare.licenceRoute(request(), env({ POLAR_API_BASE: PRODUCTION }),
      { now: NOW, fetchImpl: provider(), sandboxFp: SANDBOX_KEY_FP });
    assert.equal(wrongSandbox.status, 200);
    assert.equal(wrongProduction.status, 200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mint seed that is not the published key signs nothing, in the sandbox as anywhere", async () => {
  const other = { ...vectors, fingerprint: "0".repeat(64) };
  const res = await run(env({ POLAR_API_BASE: SANDBOX, MINT_KEY_FP: other.fingerprint }));
  assert.equal(res.status, 503);                         // a seed that is not the published key signs nothing
});

test("source rows: the two addresses are the only outside addresses, redirects are refused, and the setting is not a secret name", () => {
  const source = readFileSync(new URL("../src/licence.js", import.meta.url), "utf8")
    .split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.deepEqual([...source.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]), [PRODUCTION, SANDBOX]);
  assert.ok(/redirect:\s*"error"/.test(source));
  assert.ok(!/request\.(url|headers)[^;]*POLAR/i.test(source), "the route never reads the address from the request");
  const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.ok(!/POLAR_API_BASE\s*=/.test(wrangler.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n")),
    "production config does not name a sandbox address");
});
