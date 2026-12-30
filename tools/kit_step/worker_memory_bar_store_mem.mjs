// usage: node --max-old-space-size=128 --expose-gc store_mem.mjs <worker tree> <road: corrected|tables> <budget chars|inf> <scenario: repo|alltext|thirty|small>
// Prints one JSON line per request: heap used after the request (as is, and after a collection), CPU ms.
import { pathToFileURL } from "node:url"; import { readFileSync, readdirSync } from "node:fs"; import v8 from "node:v8";
const [tree, road, budgetArg, scenario] = process.argv.slice(2);
globalThis.SUNGLASSES_RULE_ROAD = road === "tables" ? "tables" : undefined;
const eng = await import(pathToFileURL(tree + "/src/engine.js").href);
if (eng.setRuleStoreBudget) eng.setRuleStoreBudget(budgetArg === "inf" ? 1e12 : Number(budgetArg));
const w = (await import(pathToFileURL(tree + "/src/index.js").href)).default;
const { PATTERNS } = await import(pathToFileURL(tree + "/src/patterns.js").href);
const { MECHANISMS } = await import(pathToFileURL(tree + "/src/mechanisms.js").href);
const mb = (x) => Math.round(x / 1048576), heap = () => mb(v8.getHeapStatistics().used_heap_size);
const post = async (path, body) => { const c0 = process.cpuUsage(), t0 = performance.now(); const res = await w.fetch(new Request("https://sunglasses.dev/api/" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { TURNSTILE_DISABLED: "1" }); const j = await res.json().catch(() => ({})); const c1 = process.cpuUsage(c0); return { status: res.status, j, cpu: Math.round((c1.user + c1.system) / 1000), wall: Math.round(performance.now() - t0) }; };
const report = (label, r, extra = {}) => { const as_is = heap(); for (let k = 0; k < 4; k++) globalThis.gc(); const live = heap(); console.log(JSON.stringify({ label, status: r.status, cpu_ms: r.cpu, wall_ms: r.wall, heap_after_mb: as_is, heap_live_mb: live, ...(eng.ruleStoreStats ? { store: eng.ruleStoreStats() } : {}), ...extra })); return live; };
let worst = 0;
// every rule's own words: its keywords and its required literals
const words = []; for (const p of [...PATTERNS, ...MECHANISMS]) { for (const k of p.keywords || []) words.push(k); for (const r of p.regex || []) for (const q of r.requires || []) if (typeof q === "string") words.push(q); }
const uniq = [...new Set(words)].filter((x) => x.length > 2);
const fit = (arr, limit = 99_000) => { let out = "", i = 0; while (i < arr.length && Buffer.byteLength(out) + arr[i].length + 1 < limit) out += arr[i++] + " "; return out; };
if (scenario === "repo") {
  const dir = process.argv[6]; const NAMES = new Set(readdirSync(dir));
  globalThis.fetch = async (url) => { const p = String(url).split("/HEAD/")[1]; const f = dir + "/" + p.replace(/\//g, "_"); return NAMES.has(p.replace(/\//g, "_")) ? new Response(readFileSync(f), { status: 200 }) : new Response("nf", { status: 404 }); };
  const r = await post("scan-github", { url: "https://github.com/sunglasses-dev/sunglasses" });
  worst = Math.max(worst, report("repo", r, { verdict: r.j.verdict, complete: r.j.inspection_complete, scanned: r.j.files_scanned, not_inspected: r.j.files_not_inspected }));
} else if (scenario === "alltext") {
  const text = fit(uniq); console.log("alltext bytes", Buffer.byteLength(text), "words", uniq.length);
  for (let i = 0; i < 3; i++) { const r = await post("scan", { text, channel: "file" }); worst = Math.max(worst, report("alltext#" + (i + 1), r, { decision: r.j.decision, findings: (r.j.findings || []).length })); }
} else if (scenario === "thirty") {
  const per = Math.ceil(uniq.length / 30);
  for (let i = 0; i < 30; i++) { const text = fit(uniq.slice(i * per, (i + 1) * per).concat(uniq.slice(0, 40))); const r = await post("scan", { text, channel: "file" }); worst = Math.max(worst, report("rich#" + (i + 1), r, { decision: r.j.decision })); }
} else if (scenario === "small") {
  const r = await post("scan", { text: "hello there", channel: "file" }); worst = Math.max(worst, report("small", r));
}
console.log(JSON.stringify({ scenario, road, budget: budgetArg, worst_heap_live_mb: worst }));
