// The licence route: a granted checkout answer in, a signed licence file out;
// every other road ends in one plain line. Local only: the checkout provider is
// a stub, no secret is real, and the keys are throwaway.
//
// The real network is blocked for this whole file: the route is handed its
// provider, and any use of the global fetch outside the rows that swap it in on
// purpose is counted and fails the last row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

let globalFetchCalls = 0;
globalThis.fetch = async () => { globalFetchCalls += 1; throw new Error("network blocked in tests"); };
const BLOCKED = globalThis.fetch;

const worker = (await import("../src/index.js")).default;
const mod = await import("../src/licence.js");
const vectors = JSON.parse(readFileSync(new URL("./fixtures/licence_vectors.json", import.meta.url), "utf8"));

const URL_LICENCE = "https://sunglasses.dev/api/licence";
const ORG_ID = "11111111-2222-4333-8444-555555555555";
const BENEFIT_ID = "99999999-8888-4777-8666-555555555555";
const KEY = "SUNGLASSES-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA";
const MARKER = "RAW-PROVIDER-MARKER-9f3a";
const EMAIL = "buyer@example.invalid";
const NOW = new Date("2026-12-17T10:00:00Z");
const allow = { limit: async () => ({ success: true }) };
const deny = { limit: async () => ({ success: false }) };
const SEED_B64 = Buffer.from(vectors.seed_hex, "hex").toString("base64");

const env = (over = {}) => ({
  LICENCE_MINT_SEED: vectors.seed_hex,
  MINT_KEY_FP: vectors.fingerprint,
  POLAR_ORGANIZATION_ID: ORG_ID,
  POLAR_BENEFIT_ID: BENEFIT_ID,
  LICENCE_IP_LIMITER: allow,
  LICENCE_KEY_LIMITER: allow,
  LICENCE_ROUTE_LIMITER: allow,
  ...over,
});

// An environment that throws when the route reads the mint secret.
function explodingEnv() {
  const e = env();
  Object.defineProperty(e, "LICENCE_MINT_SEED", { get() { throw new Error("boom " + KEY + vectors.seed_hex); }, enumerable: true });
  return e;
}

const granted = (over = {}) => ({
  id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", organization_id: ORG_ID, benefit_id: BENEFIT_ID, status: "granted",
  expires_at: "2027-12-17T00:00:00Z", customer: { name: "Example Org", email: EMAIL }, extra_field: MARKER, ...over,
});

// A stub provider that records every call. A function answer gives a fresh body per call.
function provider(answer) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return typeof answer === "function" ? answer(url, init) : answer;
  };
  fn.calls = calls;
  return fn;
}
const jsonReply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const ok = () => provider(() => jsonReply(granted()));

const TYPE = { "content-type": "application/json" };
const request = (body, headers = TYPE) => new Request(URL_LICENCE, {
  method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body),
});
const post = (body, e = env(), fetchImpl = ok(), headers = TYPE, extra = {}) =>
  mod.licenceRoute(request(body, headers), e, { now: NOW, fetchImpl, ...extra });

// A request-shaped object for the rows a real Request cannot express.
const fake = (headers, stream) => ({ method: "POST", headers: new Headers(headers), body: stream });
const streamOf = (chunks, { fail = false, onPull = () => {} } = {}) => {
  const queue = [...chunks];
  return new ReadableStream({
    pull(controller) {
      onPull();
      if (queue.length) { controller.enqueue(queue.shift()); return; }
      if (fail) controller.error(new Error("read broke"));
      else controller.close();
    },
  }, { highWaterMark: 0 });
};

const acHeaders = (res) => [...res.headers.keys()].filter((h) => h.startsWith("access-control-"));
const sha32 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);

async function verifies(licence, publicHex = vectors.public_hex) {
  const { signature, ...body } = licence;
  const pub = await crypto.subtle.importKey("raw", Buffer.from(publicHex, "hex"), { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", pub, Buffer.from(signature, "hex"), mod.signingBytes(body));
}

async function viaWorker(fetchStub, run) {
  globalThis.fetch = fetchStub;
  try { return await run(); } finally { globalThis.fetch = BLOCKED; }
}

// ---- the same bytes the scanner's own check signs and reads -------------------------

test("signing bytes and signatures equal the scanner's, byte for byte, for every vector", async () => {
  assert.equal(Buffer.from("sunglasses-licence/1\0").toString("hex"), vectors.domain_hex);
  for (const c of vectors.cases) {
    assert.equal(Buffer.from(mod.signingBytes(c.body)).toString("hex"), c.signing_hex, c.body.org);
    const out = await mod.mintLicence({ seed: vectors.seed_hex, licenceId: c.body.licence_id, org: c.body.org,
      now: new Date("2026-12-17T00:00:00Z"), expiresAt: "2027-12-18T00:00:00Z" });
    assert.equal(out.key_id, vectors.fingerprint);
    assert.equal(out.signature, c.signature, c.body.org);          // Ed25519 is deterministic
  }
});

// ---- granted ------------------------------------------------------------------------

test("a granted key returns a licence file that verifies under the mint public key", async () => {
  const res = await post({ key: KEY });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /licence\.json/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(acHeaders(res).length, 0);
  const text = await res.text();
  const licence = JSON.parse(text);
  assert.deepEqual(Object.keys(licence).sort(),
    ["expires", "issued", "key_id", "licence_id", "org", "plan", "signature", "v"]);
  assert.equal(licence.v, 1);
  assert.equal(licence.org, "Example Org");
  assert.equal(licence.plan, "report-card-annual");
  assert.equal(licence.issued, "2026-12-17");
  assert.equal(licence.expires, "2027-12-17");                       // the key's own expiry
  assert.equal(licence.licence_id, "P-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  assert.equal(licence.key_id, vectors.fingerprint);
  assert.equal(await verifies(licence), true);
  assert.ok(!text.includes(EMAIL) && !text.includes(MARKER));
});

test("a base64 seed signs the same file as the hex seed", async () => {
  const hexFile = await (await post({ key: KEY })).json();
  const b64File = await (await post({ key: KEY }, env({ LICENCE_MINT_SEED: SEED_B64 }))).json();
  assert.deepEqual(b64File, hexFile);
});

// ---- expiry --------------------------------------------------------------------------

test("the provider's own expiry is used, capped at 400 days", async () => {
  const run = async (patch) => (await (await post({ key: KEY }, env(), provider(() => jsonReply(granted(patch))))).json());
  assert.equal((await run({ expires_at: "2027-03-01T00:00:00Z" })).expires, "2027-03-01");
  assert.equal((await run({ expires_at: "2027-03-01T05:00:00+00:00" })).expires, "2027-03-01");
  assert.equal((await run({ expires_at: "2027-03-01" })).expires, "2027-03-01");
  assert.equal((await run({ expires_at: "2027-03-01T00:00:00.123456Z" })).expires, "2027-03-01");
  assert.equal((await run({ expires_at: "2099-01-01T00:00:00Z" })).expires, "2028-01-21");
  assert.equal((await run({ expires_at: "2026-12-17T00:00:00Z" })).expires, "2026-12-17");   // valid through the day it ends
});

test("a granted answer with no expiry signs nothing: no default term, a fault of the service", async () => {
  const absent = granted(); delete absent.expires_at;
  for (const answer of [granted({ expires_at: null }), absent]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(answer)));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, "provider_down");
    assert.equal(body.signature, undefined);
  }
  assert.equal(mod.TERM_DAYS, undefined);                              // the 366 day default is gone, not just unused
  assert.deepEqual(mod.termDates(NOW, null), { noExpiry: true });
});

test("the same answer on two request days signs one end date", async () => {
  const same = provider(() => jsonReply(granted({ expires_at: "2027-12-17T00:00:00Z" })));
  const first = await (await mod.licenceRoute(request({ key: KEY }), env(), { now: NOW, fetchImpl: same })).json();
  const later = new Date("2027-06-17T10:00:00Z");
  const second = await (await mod.licenceRoute(request({ key: KEY }), env(), { now: later, fetchImpl: same })).json();
  assert.equal(first.expires, "2027-12-17");
  assert.equal(second.expires, "2027-12-17");
});

test("a present expiry that is malformed is an answer we cannot trust: no file, no default term", async () => {
  for (const expires_at of ["not a date", "", "  ", 12345, true, {}, [], "2026-13-45", "2026-02-30", "27-01-01", "2027-03-01 00:00:00", "tomorrow"]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ expires_at }))));
    assert.equal(res.status, 503, JSON.stringify(expires_at));
    assert.equal((await res.json()).code, "provider_down");
  }
});

test("an expiry already over is no licence, never moved forward to today", async () => {
  for (const expires_at of ["2020-01-01T00:00:00Z", "2026-12-16T23:59:59Z", "2026-12-16"]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ expires_at }))));
    assert.equal(res.status, 403, expires_at);
    assert.equal((await res.json()).code, "not_granted");
  }
});

// ---- what is asked of the provider ----------------------------------------------------

test("the provider is asked once, on its own address, with fixed headers, no redirects and a live deadline", async () => {
  const stub = ok();
  await post({ key: KEY }, env(), stub);
  assert.equal(stub.calls.length, 1);
  const { url, init } = stub.calls[0];
  assert.equal(url, "https://api.polar.sh/v1/customer-portal/license-keys/validate");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { key: KEY, organization_id: ORG_ID, benefit_id: BENEFIT_ID });
  assert.deepEqual(init.headers, { "Content-Type": "application/json", "Polar-Version": "2026-10" });
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal && init.signal.aborted === false);
});

test("a stub that follows redirects when allowed would mint, so the redirect mode is what stops it", async () => {
  const follows = provider((url, init) => {
    if (init.redirect === "error") throw new TypeError("redirect refused");
    return jsonReply(granted());                                    // what following the redirect would have given
  });
  const res = await post({ key: KEY }, env(), follows);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "provider_down");
});

test("the deadline is real: an abort before any header, and an abort while the body is read, both fail closed", async () => {
  const guard = (promise) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("hung")), 3000))]);
  const beforeHeaders = provider((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  }));
  const a = await guard(post({ key: KEY }, env(), beforeHeaders, TYPE, { timeoutMs: 40 }));
  assert.equal(a.status, 503);
  assert.equal((await a.json()).code, "provider_down");

  const duringBody = provider((url, init) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"id":"'));
      init.signal.addEventListener("abort", () => controller.error(init.signal.reason));
    },
  }), { status: 200 }));
  const b = await guard(post({ key: KEY }, env(), duringBody, TYPE, { timeoutMs: 40 }));
  assert.equal(b.status, 503);
  assert.equal((await b.json()).code, "provider_down");
  assert.equal(beforeHeaders.calls.length + duringBody.calls.length, 2);
});

// ---- the name, the product, the answer shape ---------------------------------------

test("a customer name is made safe: C0, DEL, C1, lone surrogates, length; none = the fallback", async () => {
  assert.equal(mod.cleanOrg("A\u0000B\nC\u007fD"), "ABCD");
  assert.equal(mod.cleanOrg("A\u0085B\u0080C\u009fD"), "ABCD");
  assert.equal(mod.cleanOrg("Café  Ltd"), "Café  Ltd");     // U+00A0 and above stay
  assert.equal(mod.cleanOrg(null), "Founding member");
  assert.equal(mod.cleanOrg("   "), "Founding member");
  assert.equal(mod.cleanOrg("x".repeat(500)).length, 120);
  assert.equal(mod.cleanOrg("a\ud800b"), "ab");
  const none = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ customer: null }))));
  assert.equal((await none.json()).org, "Founding member");
  const c1 = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ customer: { name: "Acme\u0085 Ltd" } }))));
  assert.equal((await c1.json()).org, "Acme Ltd");
});

test("a customer name that holds the key, also once cleaned, gets the fallback name", async () => {
  const split = `${KEY.slice(0, 9)}\u0000${KEY.slice(9, 20)}\u0085${KEY.slice(20)}`;
  for (const name of [`Acme ${KEY}`, KEY, split, `${KEY} Ltd`]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ customer: { name } }))));
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(JSON.parse(text).org, "Founding member");
    assert.ok(!text.includes(KEY));
  }
});

test("revoked, disabled, expired and unknown keys (404) and the 400 answer get the not valid line", async () => {
  for (const status of [404, 400]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply({ error: "x" }, status)));
    assert.equal(res.status, 403, String(status));
    const body = await res.json();
    assert.equal(body.error, mod.LINES.not_granted);
    assert.equal(body.licence_id, undefined);
  }
});

test("a 422 (the provider refused our request as malformed) is a fault of the service, not a bad key", async () => {
  const res = await post({ key: KEY }, env(), provider(() => jsonReply({ detail: "x" }, 422)));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "provider_down");
});

test("a 200 that is not a plain granted answer for our organization and our product is refused", async () => {
  for (const reply of [
    granted({ status: "revoked" }), granted({ status: undefined }), granted({ organization_id: "other" }),
    granted({ benefit_id: "another-benefit" }), granted({ benefit_id: undefined }), granted({ benefit_id: null }),
    granted({ organization_id: undefined }), [], null, "granted",
  ]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(reply)));
    assert.equal(res.status, 403, JSON.stringify(reply));
  }
});

test("harmless extra provider fields do not stop a grant, and are never copied out", async () => {
  const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ more: { deep: [1, 2] }, usage: 3 }))));
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes(MARKER));
});

test("a granted key of another product of ours gets no licence (red control: it passes when the product matches)", async () => {
  const other = "11111111-0000-4000-8000-000000000000";
  const stub = provider(() => jsonReply(granted({ benefit_id: other })));
  const res = await post({ key: KEY }, env(), stub);
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(stub.calls[0].init.body).benefit_id, BENEFIT_ID);   // the product is asked for, not only checked
  assert.equal((await post({ key: KEY }, env({ POLAR_BENEFIT_ID: other }), stub)).status, 200);
});

test("an answer whose record id is not a uuid string is not trusted: no file, no placeholder id", async () => {
  for (const id of [undefined, null, "", 5, "P-unknown", "not-a-uuid", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeeeX", {}]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted({ id }))));
    assert.equal(res.status, 503, String(id));
    assert.equal((await res.json()).code, "provider_down");
  }
});

// ---- the provider failing --------------------------------------------------------------

test("the provider down, wrong, odd or oversize fails closed with the try again line", async () => {
  const big = { ...granted(), padding: "x".repeat(70_000) };            // a VALID grant over the byte cap
  const cases = [
    () => { throw new TypeError("network"); },
    () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; },
    () => new Response("oops", { status: 500 }),
    () => new Response("", { status: 429 }),
    () => new Response("", { status: 302, headers: { location: "https://elsewhere.example/" } }),
    () => new Response("not json", { status: 200 }),
    () => jsonReply(big),
  ];
  for (const make of cases) {
    const res = await post({ key: KEY }, env(), provider(make));
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, mod.LINES.provider_down);
  }
});

test("a granted looking body behind any status but 200 is not trusted", async () => {
  for (const status of [201, 202, 203, 206, 500, 503]) {
    const res = await post({ key: KEY }, env(), provider(() => jsonReply(granted(), status)));
    assert.equal(res.status, 503, String(status));
  }
});

// ---- configuration: fails closed ----------------------------------------------------------

test("no secret, no organization, no product, no trusted fingerprint, or a broken one = no licence and no provider call", async () => {
  const wrongFp = "0".repeat(64);
  for (const over of [
    { LICENCE_MINT_SEED: undefined }, { POLAR_ORGANIZATION_ID: undefined }, { POLAR_BENEFIT_ID: undefined },
    { POLAR_BENEFIT_ID: "" }, { MINT_KEY_FP: undefined }, { MINT_KEY_FP: "" }, { MINT_KEY_FP: wrongFp },
    { MINT_KEY_FP: vectors.fingerprint.toUpperCase() }, { MINT_KEY_FP: vectors.fingerprint.slice(0, 63) },
    { LICENCE_MINT_SEED: "not a key" }, { LICENCE_MINT_SEED: "00".repeat(31) }, { LICENCE_MINT_SEED: "00".repeat(33) },
    { LICENCE_MINT_SEED: Buffer.alloc(31, 7).toString("base64") }, { LICENCE_MINT_SEED: Buffer.alloc(33, 7).toString("base64") },
    { LICENCE_MINT_SEED: SEED_B64.replace(/=$/, "") }, { LICENCE_MINT_SEED: SEED_B64.slice(0, 20) + "!!" + SEED_B64.slice(22) },
    { LICENCE_MINT_SEED: "x".repeat(44) },
  ]) {
    const stub = ok();
    const res = await post({ key: KEY }, env(over), stub);
    assert.equal(res.status, 503, JSON.stringify(Object.keys(over)) + JSON.stringify(Object.values(over)));
    assert.equal((await res.json()).error, mod.LINES.not_configured);
    assert.equal(stub.calls.length, 0);
  }
});

test("a seed of the right length that is not the published key signs nothing", async () => {
  const stranger = Buffer.alloc(32, 9).toString("hex");
  const stub = ok();
  const res = await post({ key: KEY }, env({ LICENCE_MINT_SEED: stranger }), stub);
  assert.equal(res.status, 503);
  assert.equal(stub.calls.length, 0);
});

// ---- the limiters ---------------------------------------------------------------------------

test("rate limits: per address, per key, an absent, throwing or odd limiter all refuse before the provider", async () => {
  const stub = ok();
  const odd = { limit: async () => ({ success: "yes" }) };
  const throws = { limit: async () => { throw new Error("x"); } };
  for (const over of [
    { LICENCE_IP_LIMITER: deny }, { LICENCE_KEY_LIMITER: deny }, { LICENCE_IP_LIMITER: undefined },
    { LICENCE_KEY_LIMITER: undefined }, { LICENCE_IP_LIMITER: throws }, { LICENCE_KEY_LIMITER: throws },
    { LICENCE_IP_LIMITER: odd }, { LICENCE_KEY_LIMITER: odd },
  ]) {
    const res = await post({ key: KEY }, env(over), stub);
    assert.equal(res.status, 429, JSON.stringify(Object.keys(over)));
    assert.equal((await res.json()).code, "rate_limited");
  }
  assert.equal(stub.calls.length, 0);
});

test("the key limiter sees a digest of the trimmed key, never the key; the address limiter sees the edge address", async () => {
  const keys = [], ips = [];
  const spyKey = { limit: async ({ key }) => { keys.push(key); return { success: true }; } };
  const spyIp = { limit: async ({ key }) => { ips.push(key); return { success: true }; } };
  const e = env({ LICENCE_KEY_LIMITER: spyKey, LICENCE_IP_LIMITER: spyIp });
  await post({ key: KEY }, e, ok(), { ...TYPE, "CF-Connecting-IP": "203.0.113.7" });
  await post({ key: `  ${KEY}\n` }, e, ok(), { ...TYPE, "CF-Connecting-IP": "203.0.113.8" });
  await post({ key: KEY + "-OTHER" }, e, ok());
  assert.deepEqual(keys, [sha32(KEY), sha32(KEY), sha32(KEY + "-OTHER")]);
  assert.notEqual(keys[0], keys[2]);
  assert.ok(keys.every((k) => /^[0-9a-f]{32}$/.test(k) && !k.includes(KEY)));
  assert.deepEqual(ips, ["203.0.113.7", "203.0.113.8", "unknown"]);          // no header = one shared bucket
});

// ---- the request ------------------------------------------------------------------------------

test("the media type must be application/json, checked before a byte of the body is read", async () => {
  for (const type of [undefined, "", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x",
    "application/jsonx", "application/json5", "text/json", "application/problem+json", "json"]) {
    const stub = ok();
    let pulled = 0;
    const headers = type === undefined ? {} : { "content-type": type };
    const req = fake(headers, streamOf([new TextEncoder().encode(JSON.stringify({ key: KEY }))], { onPull: () => { pulled += 1; } }));
    const res = await mod.licenceRoute(req, env(), { now: NOW, fetchImpl: stub });
    assert.equal(res.status, 415, String(type));
    assert.equal((await res.json()).error, mod.LINES.wrong_type);
    assert.equal(pulled, 0, "the body was read");
    assert.equal(stub.calls.length, 0);
  }
  for (const type of ["application/json", "Application/JSON", "application/json; charset=utf-8", "application/json;charset=UTF-8"]) {
    assert.equal((await post({ key: KEY }, env(), ok(), { "content-type": type })).status, 200, type);
  }
});

test("bad bodies: not JSON, not an object, no key, a key of the wrong shape", async () => {
  const stub = ok();
  for (const body of ["", "nope", "[]", "null", "{}", '{"key":5}', '{"key":""}', '{"key":"short"}',
    JSON.stringify({ key: "has spaces in it 12345" }), JSON.stringify({ key: "a".repeat(200) })]) {
    const res = await post(body, env(), stub);
    assert.equal(res.status, 400, body);
  }
  assert.equal(stub.calls.length, 0);
});

test("an oversize body is refused by its declared length, by its streamed length, and a broken stream is a bad request", async () => {
  const stub = ok();
  const small = new TextEncoder().encode(JSON.stringify({ key: KEY }));
  // Declared too large, actual small: refused on the header alone, nothing read.
  let pulled = 0;
  const declared = fake({ ...TYPE, "content-length": "5000" }, streamOf([small], { onPull: () => { pulled += 1; } }));
  const a = await mod.licenceRoute(declared, env(), { now: NOW, fetchImpl: stub });
  assert.equal(a.status, 413);
  assert.equal(pulled, 0);
  // No declared length, streamed past the cap.
  const streamed = fake(TYPE, streamOf([new Uint8Array(600), new Uint8Array(600)]));
  assert.equal((await mod.licenceRoute(streamed, env(), { now: NOW, fetchImpl: stub })).status, 413);
  // A real request over the cap.
  assert.equal((await post(JSON.stringify({ key: KEY, pad: "x".repeat(2000) }), env(), stub)).status, 413);
  // A stream that breaks.
  const broken = fake(TYPE, streamOf([small], { fail: true }));
  assert.equal((await mod.licenceRoute(broken, env(), { now: NOW, fetchImpl: stub })).status, 400);
  assert.equal(stub.calls.length, 0);
});

// ---- the worker entry: closed headers on every road --------------------------------------------

test("through the worker: a signed success, a refusal, a GET, both preflights and an unexpected error all carry closed headers", async () => {
  const closed = (res) => {
    assert.equal(acHeaders(res).length, 0, "an access-control header");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  };
  const send = (url, init, e = env()) => worker.fetch(new Request(url, init), e);

  const success = await viaWorker(async () => jsonReply(granted()), () =>
    send(URL_LICENCE, { method: "POST", headers: TYPE, body: JSON.stringify({ key: KEY }) }));
  assert.equal(success.status, 200);
  closed(success);
  const licence = await success.json();
  assert.equal(licence.issued, new Date().toISOString().slice(0, 10));
  assert.equal(await verifies(licence), true);

  const refused = await viaWorker(async () => jsonReply({}, 404), () =>
    send("https://x.workers.dev/licence", { method: "POST", headers: TYPE, body: JSON.stringify({ key: KEY }) }));
  assert.equal(refused.status, 403);
  closed(refused);

  const get = await send(URL_LICENCE, { method: "GET" });
  assert.equal(get.status, 404);
  closed(get);
  for (const url of [URL_LICENCE, "https://x.workers.dev/licence"]) {
    const pre = await send(url, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    assert.equal(pre.status, 404);
    closed(pre);
  }

  // An error nobody planned for: the route answers it itself, never the shared handler.
  const broke = await send(URL_LICENCE, { method: "POST", headers: TYPE, body: JSON.stringify({ key: KEY }) }, explodingEnv());
  assert.equal(broke.status, 500);
  closed(broke);
  const brokeText = await broke.text();
  assert.equal(JSON.parse(brokeText).error, mod.LINES.internal);
  assert.ok(!brokeText.includes(KEY));

  // The other routes keep their own preflight.
  const scan = await send("https://sunglasses.dev/api/scan", { method: "OPTIONS" }, {});
  assert.equal(scan.status, 204);
  assert.equal(scan.headers.get("access-control-allow-origin"), "*");
});

// ---- nothing kept, nothing said -------------------------------------------------------------------

test("no answer or header ever carries the key, the seed, the buyer's email or a raw provider field; nothing is logged", async () => {
  const calls = [];
  const saved = {};
  for (const name of ["log", "info", "warn", "error", "debug", "trace"]) {
    saved[name] = console[name];
    console[name] = (...args) => { calls.push([name, args]); };
  }
  let replies;
  try {
    replies = [
      await post({ key: KEY }),
      await post({ key: KEY }, env(), provider(() => jsonReply({ marker: MARKER, email: EMAIL }, 404))),
      await post({ key: KEY }, env(), provider(() => { throw new Error("boom " + KEY + MARKER); })),
      await post({ key: KEY }, env(), provider(() => jsonReply({ detail: MARKER + EMAIL }, 500))),
      await post({ key: KEY }, env({ LICENCE_MINT_SEED: undefined })),
      await post({ key: KEY }, env({ LICENCE_IP_LIMITER: deny })),
      await post({ key: KEY }, explodingEnv()),
      await post("{bad", env()),
    ];
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(calls, []);
  for (const res of replies) {
    const text = await res.text();
    for (const secret of [KEY, vectors.seed_hex, SEED_B64, EMAIL, MARKER]) {
      assert.ok(!text.includes(secret), `body carried ${secret.slice(0, 12)}`);
      for (const [name, value] of res.headers) assert.ok(!value.includes(secret), `header ${name} carried ${secret.slice(0, 12)}`);
    }
  }
});

test("every refusal is one line on the wire, a JSON object holding only the fixed line and its code", async () => {
  const refusals = [
    await post({ key: KEY }, env(), provider(() => jsonReply({}, 404))),
    await post({ key: KEY }, env(), provider(() => new Response("x", { status: 500 }))),
    await post({ key: KEY }, env({ LICENCE_IP_LIMITER: deny })),
    await post({ key: KEY }, env({ POLAR_BENEFIT_ID: undefined })),
    await post("{", env()),
    await post({ key: "x" }, env()),
    await post(JSON.stringify({ key: KEY, pad: "x".repeat(2000) }), env()),
    await post({ key: KEY }, env(), ok(), { "content-type": "text/plain" }),
    await post({ key: KEY }, explodingEnv()),
    await mod.licenceRoute(new Request(URL_LICENCE, { method: "GET" }), env()),
  ];
  for (const res of refusals) {
    const text = await res.text();
    assert.ok(!/[\r\n]/.test(text), text);
    const parsed = JSON.parse(text);
    assert.deepEqual(Object.keys(parsed).sort(), ["code", "error"]);
    assert.equal(parsed.error, mod.LINES[parsed.code]);
    assert.ok(/^[^\r\n]+\.$/.test(parsed.error));
  }
});

test("source rows: no storage binding, no console call, no outside address but the provider's", () => {
  const full = readFileSync(new URL("../src/licence.js", import.meta.url), "utf8");
  const source = full.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.ok(!/console\./.test(source));
  assert.ok(!/\b(KV|D1|R2|caches|waitUntil|localStorage)\b/.test(source));
  assert.deepEqual([...source.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]),
    ["https://api.polar.sh", "https://sandbox-api.polar.sh"]);
  const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.ok(!/(LICENCE_MINT_SEED|POLAR_ORGANIZATION_ID|POLAR_BENEFIT_ID|MINT_KEY_FP)\s*=/.test(wrangler), "no secret value in the config");
});

test("every plain line is one sentence without the words the product never uses", () => {
  for (const line of Object.values(mod.LINES)) {
    assert.ok(line.endsWith("."));
    assert.ok(!/[\r\n]/.test(line));
    assert.ok(!/audit|certified|assessment/i.test(line));
  }
});

test("the real network was never touched by this file", () => {
  assert.equal(globalThis.fetch, BLOCKED);
  assert.equal(globalFetchCalls, 0);
});

// ---- settings are plain ids; the address counter holds an IPv6 line as one; a route-wide ceiling ---------

const ID_VARIANTS = [
  ["organization slug in place of the id", { POLAR_ORGANIZATION_ID: "sunglasses-dev" }],
  ["organization id with a space inside", { POLAR_ORGANIZATION_ID: ORG_ID.slice(0, 10) + " " + ORG_ID.slice(10) }],
  ["organization id with a line break inside", { POLAR_ORGANIZATION_ID: ORG_ID.slice(0, 10) + "\n" + ORG_ID.slice(10) }],
  ["product id in quotes", { POLAR_BENEFIT_ID: `"${BENEFIT_ID}"` }],
  ["product id with a non-breaking space at the end", { POLAR_BENEFIT_ID: BENEFIT_ID + "\u00a0" }],
  ["product id with a zero byte at the end", { POLAR_BENEFIT_ID: BENEFIT_ID + "\0" }],
  ["organization id that is a number", { POLAR_ORGANIZATION_ID: 12345 }],
  ["product id that is empty", { POLAR_BENEFIT_ID: "" }],
];
for (const [name, over] of ID_VARIANTS) {
  test(`${name}: not configured, nobody is called`, async () => {
    const stub = ok();
    const res = await post({ key: KEY }, env(over), stub);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "not_configured");
    assert.equal(stub.calls.length, 0);
  });
}

test("space, tab and line breaks at the two ends of an id are cut off, and the sent id is clean", async () => {
  for (const pad of ["\n", "\r\n", " ", "\t", " \n"]) {
    for (const over of [{ POLAR_ORGANIZATION_ID: ORG_ID + pad }, { POLAR_ORGANIZATION_ID: pad + ORG_ID }, { POLAR_BENEFIT_ID: BENEFIT_ID + pad }, { POLAR_BENEFIT_ID: pad + BENEFIT_ID + pad }]) {
      const stub = ok();
      const res = await post({ key: KEY }, env(over), stub);
      assert.equal(res.status, 200, JSON.stringify(over));
      const sent = JSON.parse(stub.calls[0].init.body);
      assert.equal(sent.organization_id, ORG_ID);
      assert.equal(sent.benefit_id, BENEFIT_ID);
    }
  }
  assert.equal(mod.plainId(ORG_ID + "\n"), ORG_ID);
  assert.equal(mod.plainId(null), null);
});

test("an id typed in capitals is the same id: it is sent in lower case and the answer matches either way", async () => {
  // Ids with letters in them, so that a change of case is a change.
  const ORG = "1111aaaa-2222-4333-8444-5555bbbbcccc";
  const BEN = "9999dddd-8888-4777-8666-5555eeeeffff";
  const answer = (over = {}) => provider(() => jsonReply(granted({ organization_id: ORG, benefit_id: BEN, ...over })));
  for (const over of [{ POLAR_ORGANIZATION_ID: ORG.toUpperCase() }, { POLAR_BENEFIT_ID: BEN.toUpperCase() }]) {
    const stub = answer();
    const res = await post({ key: KEY }, env({ POLAR_ORGANIZATION_ID: ORG, POLAR_BENEFIT_ID: BEN, ...over }), stub);
    assert.equal(res.status, 200, JSON.stringify(over));
    const sent = JSON.parse(stub.calls[0].init.body);
    assert.equal(sent.organization_id, ORG);
    assert.equal(sent.benefit_id, BEN);
  }
  const upper = answer({ organization_id: ORG.toUpperCase(), benefit_id: BEN.toUpperCase() });     // the provider's own capitals match too
  assert.equal((await post({ key: KEY }, env({ POLAR_ORGANIZATION_ID: ORG, POLAR_BENEFIT_ID: BEN }), upper)).status, 200);
  const other = answer({ organization_id: ORG.replace("aaaa", "abab") });                          // a different id is still refused
  assert.equal((await post({ key: KEY }, env({ POLAR_ORGANIZATION_ID: ORG, POLAR_BENEFIT_ID: BEN }), other)).status, 403);
});

function counter(limit, seen = []) {
  const counts = new Map();
  return { seen, limit: async ({ key }) => { seen.push(key); counts.set(key, (counts.get(key) || 0) + 1); return { success: counts.get(key) <= limit }; } };
}

test("addressKey: an IPv4 address is itself, an IPv6 line is its /64, mapped IPv4 is the IPv4, junk shares one bucket", () => {
  assert.equal(mod.addressKey("203.0.113.7"), "203.0.113.7");
  assert.equal(mod.addressKey("2001:db8:1:2::5"), mod.addressKey("2001:DB8:1:2:ffff:ffff:ffff:ffff"));
  assert.notEqual(mod.addressKey("2001:db8:1:2::5"), mod.addressKey("2001:db8:1:3::5"));
  assert.equal(mod.addressKey("::ffff:1.2.3.4"), "1.2.3.4");
  assert.equal(mod.addressKey("2001:db8::1%eth0"), mod.addressKey("2001:db8::2"));
  for (const junk of [null, undefined, "", "   ", "not an address", "1:2:3:4:5:6:7:8:9", "1::2::3", "gggg::1", "1.2.3.999", "::ffff:1.2.3.999"]) {
    assert.equal(mod.addressKey(junk), "unknown", String(junk));
  }
});

test("a flood from one IPv6 /64 meets the ten-a-minute limit, one address at a time", async () => {
  const stub = provider(() => jsonReply({ error: "x" }, 404));
  const e = env({ LICENCE_IP_LIMITER: counter(10), LICENCE_KEY_LIMITER: counter(5) });
  const statuses = {};
  for (let n = 0; n < 60; n += 1) {
    const key = "SUNGLASSES-00000000-0000-4000-8000-" + String(n).padStart(12, "0");
    const res = await mod.licenceRoute(request({ key }, { ...TYPE, "CF-Connecting-IP": "2001:db8:1:2::" + (n + 1).toString(16) }), e, { now: NOW, fetchImpl: stub });
    statuses[res.status] = (statuses[res.status] || 0) + 1;
  }
  assert.equal(stub.calls.length, 10);
  assert.equal(statuses[429], 50);
});

test("the route-wide ceiling stops provider calls from any set of senders, and counts only calls it lets through", async () => {
  const ceiling = counter(7);
  const stub = provider(() => jsonReply({ error: "x" }, 404));
  const e = env({ LICENCE_ROUTE_LIMITER: ceiling, LICENCE_IP_LIMITER: allow, LICENCE_KEY_LIMITER: allow });
  const statuses = {};
  for (let n = 0; n < 20; n += 1) {
    const key = "SUNGLASSES-00000000-0000-4000-8000-" + String(n).padStart(12, "0");
    const res = await mod.licenceRoute(request({ key }, { ...TYPE, "CF-Connecting-IP": `198.51.100.${n}` }), e, { now: NOW, fetchImpl: stub });
    statuses[res.status] = (statuses[res.status] || 0) + 1;
  }
  assert.equal(stub.calls.length, 7);
  assert.equal(statuses[429], 13);
  const junk = await mod.licenceRoute(request({ key: "short" }), env({ LICENCE_ROUTE_LIMITER: ceiling }), { now: NOW, fetchImpl: stub });
  assert.equal(junk.status, 400);                                          // a request that never reaches the provider is not counted
  assert.equal(ceiling.seen.length, 20);
});

test("a ceiling that denies or throws is a rate limit; one that is not declared is not configured, and nobody is called", async () => {
  const throws = { limit: async () => { throw new Error("x"); } };
  for (const binding of [deny, throws]) {
    const stub = ok();
    const res = await post({ key: KEY }, env({ LICENCE_ROUTE_LIMITER: binding }), stub);
    assert.equal(res.status, 429);
    assert.equal(stub.calls.length, 0);
  }
  for (const binding of [undefined, null]) {
    const stub = ok();
    const res = await post({ key: KEY }, env({ LICENCE_ROUTE_LIMITER: binding }), stub);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "not_configured");
    assert.equal(stub.calls.length, 0);
  }
});

test("wrangler.toml declares the third counter and names every setting the route needs", async () => {
  const text = (await import("node:fs")).readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(text, /name = "LICENCE_ROUTE_LIMITER"/);
  for (const name of ["LICENCE_MINT_SEED", "MINT_KEY_FP", "POLAR_ORGANIZATION_ID", "POLAR_BENEFIT_ID", "POLAR_API_BASE"]) {
    assert.ok(text.includes(name), name);
  }
});
