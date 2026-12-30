// What can reach Cloudflare's logs from the licence route: nothing the buyer, the checkout
// provider or the mint secret put in. Local only: the provider is a stub and the keys are throwaway.
//
// What Cloudflare itself records for a request is stated by its own page
// (developers.cloudflare.com/workers/observability/logs/workers-logs/, read 2026-12-12):
//   "Each Workers invocation returns a single invocation log that contains details such as
//    the Request, Response, and related metadata."
//   "Invocation logs do not include request bodies, response headers, or response bodies."
//   the request URL is recorded "including any query string, after redaction"; header values are
//   redacted when the name is `cookie`/`set-cookie` or contains `auth`, `jwt`, `key`, `secret`
//   or `token`; "Redaction uses heuristic rules" and addresses stay in headers such as
//   `cf-connecting-ip`; "Any `console.log` statements within your Worker will be visible".
// So the licence key must travel in the request BODY only, and this worker must never call console.
// The rows below hold both, through the real entry point and over every road the route has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

globalThis.fetch = async () => { throw new Error("network blocked in tests"); };
const BLOCKED = globalThis.fetch;

const worker = (await import("../src/index.js")).default;
const vectors = JSON.parse(readFileSync(new URL("./fixtures/licence_vectors.json", import.meta.url), "utf8"));

const ORG_ID = "11111111-2222-4333-8444-555555555555";
const BENEFIT_ID = "99999999-8888-4777-8666-555555555555";
const KEY = "SUNGLASSES-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA";
const MARKER = "RAW-PROVIDER-MARKER-9f3a";
const EMAIL = "buyer@example.invalid";
const CUSTOMER_ID = "cccccccc-dddd-4eee-8fff-000000000001";
const BEARER = "Bearer SENTINEL-TOKEN-5521";
const SEED_B64 = Buffer.from(vectors.seed_hex, "hex").toString("base64");
const SENTINELS = [KEY, vectors.seed_hex, SEED_B64, EMAIL, MARKER, CUSTOMER_ID, BEARER, "SENTINEL-TOKEN-5521"];

const URL_LICENCE = "https://sunglasses.dev/api/licence";
const TYPE = { "content-type": "application/json" };
const ctx = { waitUntil() {}, passThroughOnException() {} };

const seen = [];                                   // every key the limiters were asked about
const allow = { limit: async (arg) => { seen.push(arg); return { success: true }; } };
const deny = { limit: async (arg) => { seen.push(arg); return { success: false }; } };
const env = (over = {}) => ({
  LICENCE_MINT_SEED: vectors.seed_hex, MINT_KEY_FP: vectors.fingerprint,
  POLAR_ORGANIZATION_ID: ORG_ID, POLAR_BENEFIT_ID: BENEFIT_ID,
  LICENCE_IP_LIMITER: allow, LICENCE_KEY_LIMITER: allow, LICENCE_ROUTE_LIMITER: allow, ...over,
});
function explodingEnv() {
  const e = env();
  Object.defineProperty(e, "LICENCE_MINT_SEED", { get() { throw new Error("boom " + KEY + vectors.seed_hex); }, enumerable: true });
  return e;
}

const granted = (over = {}) => ({
  id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", organization_id: ORG_ID, benefit_id: BENEFIT_ID, status: "granted",
  expires_at: "2027-12-17T00:00:00Z", customer_id: CUSTOMER_ID, customer: { id: CUSTOMER_ID, name: "Example Org", email: EMAIL },
  extra_field: MARKER, ...over,
});
const jsonReply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const asProvider = (answer) => async () => (typeof answer === "function" ? answer() : answer);

const post = (body, headers = TYPE, url = URL_LICENCE) =>
  new Request(url, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });

// Every road the route has, each carrying the secrets it could leak: [name, request, env, provider].
const ROADS = [
  ["granted", () => post({ key: KEY }), env(), () => jsonReply(granted())],
  ["granted, key also in the query string", () => post({ key: KEY }, TYPE, URL_LICENCE + "?key=" + KEY), env(), () => jsonReply(granted())],
  ["granted, with an Authorization header", () => post({ key: KEY }, { ...TYPE, authorization: BEARER }), env(), () => jsonReply(granted())],
  ["provider says not found", () => post({ key: KEY }), env(), () => jsonReply({ marker: MARKER, email: EMAIL, customer_id: CUSTOMER_ID }, 404)],
  ["provider throws with the key in its message", () => post({ key: KEY }), env(), () => { throw new Error("boom " + KEY + MARKER); }],
  ["provider throws an abort naming the key", () => post({ key: KEY }), env(), () => { throw new DOMException("aborted " + KEY, "AbortError"); }],
  ["provider server error with a body", () => post({ key: KEY }), env(), () => jsonReply({ detail: MARKER + EMAIL + CUSTOMER_ID }, 500)],
  ["provider answers with something that is not JSON", () => post({ key: KEY }), env(), () => new Response("<html>" + KEY + MARKER + "</html>", { status: 200 })],
  ["provider answers for another organization", () => post({ key: KEY }), env(), () => jsonReply(granted({ organization_id: "00000000-0000-4000-8000-000000000000" }))],
  ["provider answers for another product", () => post({ key: KEY }), env(), () => jsonReply(granted({ benefit_id: "00000000-0000-4000-8000-000000000001" }))],
  ["provider answers with a term that already ended", () => post({ key: KEY }), env(), () => jsonReply(granted({ expires_at: "2020-01-01T00:00:00Z" }))],
  ["provider answers with a status that is not granted", () => post({ key: KEY }), env(), () => jsonReply(granted({ status: "revoked " + KEY }))],
  ["provider answers with a record id that is not an id", () => post({ key: KEY }), env(), () => jsonReply(granted({ id: "not-an-id " + KEY + CUSTOMER_ID }))],
  ["provider answers with a malformed term", () => post({ key: KEY }), env(), () => jsonReply(granted({ expires_at: "not a date " + KEY }))],
  ["mint seed absent", () => post({ key: KEY }), env({ LICENCE_MINT_SEED: undefined }), () => jsonReply(granted())],
  ["mint seed in a form nobody uses", () => post({ key: KEY }), env({ LICENCE_MINT_SEED: "not-a-seed-" + KEY }), () => jsonReply(granted())],
  ["fingerprint pin does not match the seed", () => post({ key: KEY }), env({ MINT_KEY_FP: "0".repeat(64) }), () => jsonReply(granted())],
  ["organization setting absent", () => post({ key: KEY }), env({ POLAR_ORGANIZATION_ID: undefined }), () => jsonReply(granted())],
  ["product setting absent", () => post({ key: KEY }), env({ POLAR_BENEFIT_ID: undefined }), () => jsonReply(granted())],
  ["address limiter denies", () => post({ key: KEY }), env({ LICENCE_IP_LIMITER: deny }), () => jsonReply(granted())],
  ["key limiter denies", () => post({ key: KEY }), env({ LICENCE_KEY_LIMITER: deny }), () => jsonReply(granted())],
  ["limiter throws with the key in its message", () => post({ key: KEY }),
    env({ LICENCE_IP_LIMITER: { limit: async () => { throw new Error("limiter " + KEY); } } }), () => jsonReply(granted())],
  ["limiter answers something odd", () => post({ key: KEY }),
    env({ LICENCE_KEY_LIMITER: { limit: async () => ({ success: "yes " + KEY }) } }), () => jsonReply(granted())],
  ["limiter absent", () => post({ key: KEY }), env({ LICENCE_KEY_LIMITER: undefined }), () => jsonReply(granted())],
  ["environment that throws when read", () => post({ key: KEY }), explodingEnv(), () => jsonReply(granted())],
  ["body is not JSON and holds the key", () => post('{"key":"' + KEY), env(), () => jsonReply(granted())],
  ["body too big and holds the key", () => post(JSON.stringify({ key: KEY, pad: "x".repeat(4000) })), env(), () => jsonReply(granted())],
  ["wrong content type", () => post(JSON.stringify({ key: KEY }), { "content-type": "text/plain" }), env(), () => jsonReply(granted())],
  ["no key", () => post({ other: KEY }), env(), () => jsonReply(granted())],
  ["key is not text", () => post({ key: [KEY] }), env(), () => jsonReply(granted())],
  ["GET with the key in the query string", () => new Request(URL_LICENCE + "?key=" + KEY, { method: "GET" }), env(), () => jsonReply(granted())],
  ["preflight", () => new Request(URL_LICENCE, { method: "OPTIONS", headers: { origin: "https://example.invalid", "access-control-request-method": "POST" } }), env(), () => jsonReply(granted())],
];

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace", "dir", "dirxml", "table", "group", "groupCollapsed",
  "groupEnd", "assert", "count", "countReset", "time", "timeLog", "timeEnd"];

// Run a road through the real entry point with every console method, and every unhandled failure, recorded.
async function run([, makeRequest, environment, provider]) {
  const calls = [];
  const failures = [];
  const saved = {};
  for (const name of CONSOLE_METHODS) {
    saved[name] = console[name];
    console[name] = (...args) => { calls.push([name, args]); };
  }
  const onReject = (reason) => failures.push(["unhandledRejection", String(reason)]);
  const onThrow = (error) => failures.push(["uncaughtException", String(error)]);
  process.on("unhandledRejection", onReject);
  process.on("uncaughtException", onThrow);
  globalThis.fetch = asProvider(provider);
  let response;
  let thrown = null;
  try {
    response = await worker.fetch(makeRequest(), environment, ctx);
    await new Promise((resolve) => setTimeout(resolve, 5));          // let any stray promise settle
  } catch (error) {
    thrown = error;
  } finally {
    globalThis.fetch = BLOCKED;
    Object.assign(console, saved);
    process.off("unhandledRejection", onReject);
    process.off("uncaughtException", onThrow);
  }
  return { calls, failures, response, thrown };
}

test("through the real entry point, no road writes anything to the console", async () => {
  for (const road of ROADS) {
    const { calls } = await run(road);
    assert.deepEqual(calls, [], road[0]);
  }
});

test("no road lets an error escape the route, so no exception record is ever written for it", async () => {
  for (const road of ROADS) {
    const { thrown, failures, response } = await run(road);
    assert.equal(thrown, null, `${road[0]}: ${thrown && thrown.message}`);
    assert.deepEqual(failures, [], road[0]);
    assert.ok(response instanceof Response, road[0]);
  }
});

test("no answer, header or limiter key on any road carries a secret the road put in", async () => {
  seen.length = 0;
  for (const road of ROADS) {
    const { response } = await run(road);
    const text = await response.text();
    for (const secret of SENTINELS) {
      assert.ok(!text.includes(secret), `${road[0]}: body carried ${secret.slice(0, 14)}`);
      for (const [name, value] of response.headers) {
        assert.ok(!name.includes(secret) && !value.includes(secret), `${road[0]}: header ${name} carried ${secret.slice(0, 14)}`);
      }
    }
  }
  assert.ok(seen.length > 0, "the limiters were asked");
  for (const arg of seen) {
    const text = JSON.stringify(arg);
    for (const secret of SENTINELS) assert.ok(!text.includes(secret), `a limiter was asked about ${secret.slice(0, 14)}`);
  }
});

test("a key in the query string grants nothing, and the answer to a granted key is the same with it there", async () => {
  const withQuery = await run(ROADS[1]);
  const plain = await run(ROADS[0]);
  assert.equal(withQuery.response.status, plain.response.status);
  const fresh = await run(["no body key", () => post({}, TYPE, URL_LICENCE + "?key=" + KEY), env(), () => jsonReply(granted())]);
  assert.equal(fresh.response.status, 400);                          // the query string alone grants nothing
});

test("every road answers with the fixed no-store headers and no cross-origin header", async () => {
  for (const road of ROADS) {
    const { response } = await run(road);
    assert.equal(response.headers.get("cache-control"), "no-store", road[0]);
    assert.equal([...response.headers.keys()].filter((h) => h.startsWith("access-control-")).length, 0, road[0]);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer", road[0]);
  }
});

// ---- the source and the config, which the entry-point rows cannot see ----------------------------

function code(path) {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
}

test("no source file of the worker calls a console method, writes to stdout, or keeps a handle on logging", () => {
  const dir = new URL("../src/", import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith(".js") && name !== "patterns.js");
  assert.ok(files.includes("licence.js") && files.includes("index.js") && files.includes("github.js"));
  for (const name of files) {
    const source = code(new URL(name, dir));
    // one line only may log: the kind of an error and its place in our code (tests/route_error_log.test.mjs proves what it can carry)
    const rest = name === "route_error.js" ? source.replace("console.error(routeErrorLine(e));", "") : source;
    assert.ok(!/\bconsole\s*[.\[]/.test(rest), `${name} calls console`);
    assert.ok(!/\bprocess\s*\.\s*(stdout|stderr)\b/.test(source), `${name} writes to a stream`);
    assert.ok(!/\b(waitUntil|passThroughOnException)\s*\(/.test(source) || name === "index.js", `${name} schedules work after the answer`);
  }
});

test("the licence route reads the key from the body only, never from the address or a header", () => {
  const source = code(new URL("../src/licence.js", import.meta.url));
  assert.ok(!/searchParams|\.search\b|URLSearchParams/.test(source), "the route reads the query string");
  assert.ok(!/headers\.get\(\s*["'](authorization|cookie|x-)/i.test(source), "the route reads a credential header");
});

test("the config turns on invocation logs only: no trace export, no log push, no tail worker, no persist switch", () => {
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8")
    .split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.match(toml, /\[observability\.logs\]\s*\nenabled = true\s*\ninvocation_logs = true\s*\n/);
  assert.ok(!/\[observability\.traces\]|\[\[?tail_consumers\]?\]|tail_consumers\s*=|logpush\s*=|persist\s*=|\[\[logpush/i.test(toml));
  assert.ok(!/head_sampling_rate/.test(toml), "sampling is the documented default and is not changed here");
});
