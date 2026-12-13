// POST /licence {key} -> the buyer's licence file.
//
// The buyer pastes the licence key the checkout gave them. This route asks the
// checkout provider's public validate endpoint about it, server side, and only
// on a "granted" answer for our own organization AND our own product signs a licence file (the format the scanner's offline
// check reads) with the mint key held as a Worker secret.
//
// PRIVACY: nothing is stored and nothing is logged. The key is read from the
// request body, sent to the provider once, and dropped. There is no KV, D1 or R2
// here, and no console call in this file (a test pins both).
//
// FAILS CLOSED: no mint secret, no organization id, a provider that is down, a
// slow or oversize answer, an answer that is anything but a plain "granted"
// for our own organization, or a rate limit binding that is absent = no
// licence, one plain line.
import { readCapped } from "./github.js";
import { lowerAscii } from "./pinned.js";

// The provider's address is one of exactly two, chosen by a setting on the worker (never by a request):
// production, or Polar's separate sandbox for rehearsals with no real money. Unset or empty = production.
// Anything else, even a look-alike or the same host with a trailing slash, is not a setting we accept.
const POLAR_PRODUCTION = "https://api.polar.sh";
const POLAR_SANDBOX = "https://sandbox-api.polar.sh";
const POLAR_VALIDATE_PATH = "/v1/customer-portal/license-keys/validate";

// The public fingerprint of the throwaway key that signs rehearsal licences. Null until the key exists:
// while it is null the sandbox address is refused outright. The pairing is one rule in both directions:
// the sandbox address works ONLY with this key, and this key works ONLY with the sandbox address, so a
// worker that holds the production seed can never sign for a test-card checkout, and the throwaway key
// can never sign for a real one. A fingerprint is public; the key behind it is never in this repository.
export const SANDBOX_MINT_FP = null;

export function addressMatchesKey(base, keyId, sandboxFp = SANDBOX_MINT_FP) {
  if (base === POLAR_SANDBOX) return typeof sandboxFp === "string" && keyId === sandboxFp;
  return sandboxFp === null || keyId !== sandboxFp;
}

export function polarBase(setting) {
  if (setting === undefined || setting === null || setting === "") return POLAR_PRODUCTION;
  if (setting === POLAR_PRODUCTION || setting === POLAR_SANDBOX) return setting;
  return null;
}
const POLAR_VERSION = "2026-10";
const POLAR_TIMEOUT_MS = 5000;
const MAX_POLAR_BYTES = 65_536;
const MAX_BODY_BYTES = 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

export const LICENCE_FORMAT = 1;
export const PLAN = "report-card-annual";
// The licence ends on the day the provider says the key ends, never on a day counted from this
// request: a key with no end date of its own gets no licence (the same answer must not sign a
// different end date on every visit, or a second year for one payment). The cap below is the
// longest licence this route will sign whatever the provider says.
const MAX_TERM_DAYS = 400;
const DOMAIN = "sunglasses-licence/1\0";
const FINGERPRINT_DOMAIN = "sunglasses-receipt-key/1\0ed25519\0";
const DEFAULT_ORG = "Founding member";
const MAX_ORG = 120;

// The same plain lines the page shows. None carries the key or any provider text.
export const LINES = {
  bad_request: "Paste the licence key from your purchase.",
  too_big: "That request is too large.",
  not_granted: "That key is not valid for a licence.",
  provider_down: "The checkout service did not answer. Try again in a minute.",
  not_configured: "Licences are not available right now.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  not_found: "Not found.",
  wrong_type: "Send the key as JSON.",
  internal: "Something went wrong. Try again in a minute.",
};

// Plain headers: no CORS, on every answer including a preflight (OPTIONS = 404).
// The page that calls this is on the same origin.
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function refuse(code, status) {
  return new Response(JSON.stringify({ error: LINES[code], code }), {
    status,
    headers: { "Content-Type": "application/json", ...HEADERS },
  });
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text) => Uint8Array.from(text.match(/../g) || [], (h) => parseInt(h, 16));
const utf8 = (text) => new TextEncoder().encode(text);

async function sha256Hex(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

// The scanner's canonical line: sorted keys, compact, UTF-8, not escaped past
// what JSON requires, one trailing LF. Every member here is a string or the
// integer `v`, so JSON.stringify over a sorted object is that encoding.
export function canonical(record) {
  const sorted = {};
  for (const name of Object.keys(record).sort()) sorted[name] = record[name];
  return JSON.stringify(sorted) + "\n";
}

export function signingBytes(body) {
  return utf8(DOMAIN + canonical(body));
}

// Control characters (C0, DEL, C1) and lone surrogates cannot be signed bytes; text longer
// than the field allows is cut on a character boundary. Empty = the default.
export function cleanOrg(value) {
  if (typeof value !== "string") return DEFAULT_ORG;
  let text = "";
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) continue;
    text += ch;
  }
  text = [...text.trim()].slice(0, MAX_ORG).join("").trim();
  return text || DEFAULT_ORG;
}

const dayOf = (date) => date.toISOString().slice(0, 10);

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

// The licence's dates. The end is the provider's own expiry for the key. An expiry that is ABSENT
// or null is {noExpiry}: no licence, a fault of the service and not of the buyer. A malformed one
// is an answer we cannot trust ({malformed}), one already over is no licence ({ended}).
export function termDates(now, expiresAt) {
  const issued = dayOf(now);
  if (expiresAt === undefined || expiresAt === null) return { noExpiry: true };
  const parts = typeof expiresAt === "string" ? ISO_DAY.exec(expiresAt) : null;
  const given = parts ? new Date(expiresAt) : null;
  const real = given && !Number.isNaN(given.getTime())
    && dayOf(new Date(Date.UTC(+parts[1], +parts[2] - 1, +parts[3]))) === `${parts[1]}-${parts[2]}-${parts[3]}`;
  if (!real) return { malformed: true };
  let end = given;
  const cap = new Date(now.getTime() + MAX_TERM_DAYS * 86_400_000);
  if (end > cap) end = cap;
  if (dayOf(end) < issued) return { ended: true };
  return { issued, expires: dayOf(end) };
}

// The mint key is a 32 byte Ed25519 seed, base64 or hex, held as a secret.
function seedBytes(secret) {
  const text = String(secret).trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return fromHex(text);
  // Strict base64 for exactly 32 bytes (44 characters, one pad); atob alone forgives too much.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return null;
  try {
    const raw = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    return raw.length === 32 ? raw : null;
  } catch {
    return null;
  }
}

const PKCS8_PREFIX = fromHex("302e020100300506032b657004220420");

async function mintKey(secret) {
  const seed = seedBytes(secret);
  if (!seed) return null;
  const der = new Uint8Array(PKCS8_PREFIX.length + 32);
  der.set(PKCS8_PREFIX);
  der.set(seed, PKCS8_PREFIX.length);
  try {
    const privateKey = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", privateKey);
    const x = jwk.x.replace(/-/g, "+").replace(/_/g, "/");
    const publicRaw = Uint8Array.from(atob(x + "=".repeat((4 - (x.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const keyId = await sha256Hex(new Uint8Array([...utf8(FINGERPRINT_DOMAIN), ...publicRaw]));
    return { privateKey, keyId };
  } catch {
    return null;
  }
}

export async function mintLicence({ seed, licenceId, org, now, expiresAt }) {
  const minted = await mintKey(seed);
  if (!minted) return null;
  const term = termDates(now, expiresAt);
  if (!term.issued) return null;
  const { issued, expires } = term;
  const body = {
    v: LICENCE_FORMAT,
    licence_id: String(licenceId).slice(0, 64),
    org: cleanOrg(org),
    plan: PLAN,
    issued,
    expires,
    key_id: minted.keyId,
  };
  const signature = await crypto.subtle.sign("Ed25519", minted.privateKey, signingBytes(body));
  return { ...body, signature: hex(new Uint8Array(signature)) };
}

// The key the per-address counter uses. An IPv4 address counts as itself. An IPv6 line is a /64
// (2^64 addresses a sender can walk through), so it counts as its first four groups. An IPv4
// address written inside IPv6 counts as that IPv4 address. Anything unreadable shares one bucket.
export function addressKey(raw) {
  const text = typeof raw === "string" ? lowerAscii(raw.trim()).split("%")[0] : "";
  if (!text) return "unknown";
  if (!text.includes(":")) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(text) && text.split(".").every((n) => Number(n) <= 255) ? text : "unknown";
  }
  let groups = text;
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const octets = dotted.slice(2).map(Number);
    if (octets.some((n) => n > 255)) return "unknown";
    groups = dotted[1] + ((octets[0] << 8) | octets[1]).toString(16) + ":" + ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = groups.split("::");
  if (halves.length > 2) return "unknown";
  const part = (side) => (side === "" ? [] : side.split(":"));
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return "unknown";
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return "unknown";
  const numbers = all.map((g) => parseInt(g, 16));
  if (numbers.slice(0, 5).every((n) => n === 0) && numbers[5] === 0xffff) {
    return `${numbers[6] >> 8}.${numbers[6] & 255}.${numbers[7] >> 8}.${numbers[7] & 255}`;
  }
  return numbers.slice(0, 4).map((n) => n.toString(16)).join(":") + "::/64";
}

// The organization and product settings are plain ids of the provider's form (a UUID, any letter
// case). Space, tab and line breaks at the two ends are cut off (a line break after a pasted value
// is the one innocent slip); nothing inside is repaired, and anything else that is not an id is
// not a setting: the route says not configured and calls nobody.
const SETTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETTING_EDGES = /^[ \t\r\n]+|[ \t\r\n]+$/g;
export function plainId(value) {
  if (typeof value !== "string") return null;
  const text = value.replace(SETTING_EDGES, "");
  return SETTING_ID.test(text) ? lowerAscii(text) : null;
}

// The ceiling on calls to the provider for the whole route, whoever sends them: the third
// counter. A binding that is not declared is a route that is not configured (checked before
// anybody is called); one that denies or throws refuses as a rate limit.
function routeLimited(binding) {
  return limited(binding, "licence-route");
}

async function limited(binding, key) {
  // Absent binding on a paid route = refuse. Throwing = refuse.
  if (!binding) return true;
  try {
    const { success } = await binding.limit({ key });
    return success !== true;
  } catch {
    return true;
  }
}

async function readBody(request) {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return { tooBig: true };
  try {
    const reader = request.body?.getReader();
    const chunks = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          reader.cancel().catch(() => {});
          return { tooBig: true };
        }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== "object" || Array.isArray(body)) return { bad: true };
    return { body };
  } catch {
    return { bad: true };
  }
}

// Asks the provider about one key. Returns {granted: record}, {denied: true}
// (the provider said no) or {down: true} (anything we cannot trust).
async function askProvider(base, key, organizationId, benefitId, fetchImpl, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(base + POLAR_VALIDATE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Polar-Version": POLAR_VERSION },
      body: JSON.stringify({ key, organization_id: organizationId, benefit_id: benefitId }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
  } catch {
    return { down: true };
  }
  // 404 is the provider's one answer for unknown, revoked, disabled and expired. A 422 says OUR
  // request was wrong (the provider refused what we sent): that is a fault of the service,
  // never "that key is not valid".
  if (res.status === 422) {
    res.body?.cancel?.().catch(() => {});
    return { down: true };
  }
  if (res.status === 404 || res.status === 400) {
    res.body?.cancel?.().catch(() => {});
    return { denied: true };
  }
  if (res.status !== 200) {
    res.body?.cancel?.().catch(() => {});
    return { down: true };
  }
  let record;
  try {
    const read = await readCapped(res, MAX_POLAR_BYTES);
    if (read.tooBig) return { down: true };
    record = JSON.parse(read.text);
  } catch {
    return { down: true };
  }
  if (!record || typeof record !== "object" || record.status !== "granted") return { denied: true };
  const same = (given, ours) => typeof given === "string" && lowerAscii(given) === ours;
  if (!same(record.organization_id, organizationId)) return { denied: true };
  // The product: a granted key of any other benefit of ours is not this licence.
  if (!same(record.benefit_id, benefitId)) return { denied: true };
  // An answer without a proper record id is an answer we cannot trust.
  if (typeof record.id !== "string" || !UUID.test(record.id)) return { down: true };
  return { granted: record };
}

// Any error out of the route is answered here, with this route's own closed
// headers, so nothing reaches the worker's shared 500 (which is cross-origin).
export async function licenceRoute(request, env, options = {}) {
  try {
    return await handle(request, env, options);
  } catch {
    return refuse("internal", 500);
  }
}

const isJson = (type) => /^application\/json\s*(;.*)?$/i.test(type || "");

async function handle(request, env, { now = new Date(), fetchImpl = fetch, timeoutMs = POLAR_TIMEOUT_MS, sandboxFp = SANDBOX_MINT_FP } = {}) {
  if (request.method !== "POST") return refuse("not_found", 404);

  const ip = addressKey(request.headers.get("CF-Connecting-IP"));
  if (await limited(env?.LICENCE_IP_LIMITER, ip)) return refuse("rate_limited", 429);

  // The media type is checked before a byte of the body is read.
  if (!isJson(request.headers.get("content-type"))) return refuse("wrong_type", 415);

  const read = await readBody(request);
  if (read.tooBig) return refuse("too_big", 413);
  if (read.bad) return refuse("bad_request", 400);
  const key = typeof read.body.key === "string" ? read.body.key.trim() : "";
  if (!KEY_PATTERN.test(key)) return refuse("bad_request", 400);

  // Per key, on a hash: the limiter never sees the key itself.
  const keyDigest = (await sha256Hex(utf8(key))).slice(0, 32);
  if (await limited(env?.LICENCE_KEY_LIMITER, keyDigest)) return refuse("rate_limited", 429);

  const base = polarBase(env?.POLAR_API_BASE);
  const organizationId = plainId(env?.POLAR_ORGANIZATION_ID);
  const benefitId = plainId(env?.POLAR_BENEFIT_ID);
  if (!base || !env?.LICENCE_MINT_SEED || !organizationId || !benefitId || !env?.LICENCE_ROUTE_LIMITER) return refuse("not_configured", 503);
  // Checked before the provider is asked, so a bad secret never costs a call.
  // The key derived from the secret must be the one we published: a mistaken
  // or swapped seed signs files nobody trusts, so it signs nothing.
  const minted = await mintKey(env.LICENCE_MINT_SEED);
  if (!minted || minted.keyId !== env.MINT_KEY_FP) {
    return refuse("not_configured", 503);
  }
  // The address and the key that signs must be a matching pair, checked on the key the seed really makes.
  if (!addressMatchesKey(base, minted.keyId, sandboxFp)) return refuse("not_configured", 503);

  // Only a request that is about to spend a provider call counts against the route-wide ceiling.
  if (await routeLimited(env?.LICENCE_ROUTE_LIMITER)) return refuse("rate_limited", 429);

  const answer = await askProvider(base, key, organizationId, benefitId, fetchImpl, timeoutMs);
  if (answer.down) return refuse("provider_down", 503);
  if (!answer.granted) return refuse("not_granted", 403);

  const term = termDates(now, answer.granted.expires_at);
  if (term.malformed || term.noExpiry) return refuse("provider_down", 503);
  if (term.ended) return refuse("not_granted", 403);

  const customer = answer.granted.customer;
  // A name that carries the key itself would put the key into the file.
  let org = cleanOrg(customer && typeof customer === "object" ? customer.name : null);
  if (org.includes(key)) org = DEFAULT_ORG;
  const licence = await mintLicence({
    seed: env.LICENCE_MINT_SEED,
    licenceId: `P-${answer.granted.id}`,
    org,
    now,
    expiresAt: answer.granted.expires_at,
  });
  if (!licence) return refuse("not_configured", 503);

  return new Response(JSON.stringify(licence, null, 2) + "\n", {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="licence.json"',
      ...HEADERS,
    },
  });
}
