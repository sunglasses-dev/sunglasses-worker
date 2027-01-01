#!/usr/bin/env python3
"""TIME ROW: the worker's scan time, old beside new, on local workerd. RED over 2 times the old.
usage: python3 worker_time_row_0625.py <old worker tree> <new worker tree> [readme.md]
Each tree needs node_modules (wrangler) and a wrangler.toml; a RATE_LIMITER unsafe binding must be dropped for local runs.
For each text (a 39-char sentence, the README up to 8,000 chars as repo mode does it file by file) and each channel
(message file api_response web_content log_memory): a fresh workerd per tree, one warm-up request on message, then 10 sequential scans.
FIRST and TENTH request (ms) are printed for both trees. A row is RED when the new tenth OR first is over 2 x the old
(old taken as at least 10 ms, so a 8 ms against 17 ms jitter is not a red). Exit 0 all rows within 2x, 1 any red, 2 could not run.
A row over the bar on the first pass is not red yet: it is measured AGAIN times more, old and new side by side in turn (both workers replay
the rows in the same order up to it, so each measurement has the same requests behind it), and it is red only if the middle value of the differences
(new minus its own bar, first or tenth request) is over 0. The bar itself is unchanged. Every value of every repeat is printed.
The compared decision and finding count must also match between the trees on every text/channel; a difference is printed (not a time red)."""
import json, os, signal, socket, subprocess, sys, time, urllib.request
CH = ["message", "file", "api_response", "web_content", "log_memory"]
FLOOR_MS = 10
# The TIME row gains a 95 KB file row = the scanner README of main, whole, on the file channel only (env KIT_README95, default the scanner clone).
ONLY_CH = {"readme95k": ["file"]}
README95 = os.environ.get("KIT_README95", os.path.expanduser("~/sunglasses-dev/glasses/README.md"))
FIRST_FLOOR_MS = 250   # a FIRST-request row is red only when new is over 2 x the old AND over this many ms (the gate table a fresh worker builds once); tenth rows unchanged
AGAIN = 3
def start(tree):
    with socket.socket() as s: s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
    log = open(f"/tmp/time_row_{os.path.basename(tree.rstrip('/'))}_{port}.log", "w")
    env = dict(os.environ, PATH=os.path.join(tree, "node_modules/.bin") + ":" + os.environ["PATH"])
    p = subprocess.Popen(["wrangler", "dev", "--port", str(port), "--local", "--var", "TURNSTILE_DISABLED:1"], cwd=tree, stdout=log, stderr=subprocess.STDOUT, start_new_session=True, env=env)
    def post(t, ch):
        req = urllib.request.Request(f"http://127.0.0.1:{port}/scan", data=json.dumps({"text": t, "channel": ch}).encode(), headers={"content-type": "application/json"})
        t0 = time.perf_counter()
        with urllib.request.urlopen(req, timeout=180) as r: d = json.loads(r.read())
        return round((time.perf_counter() - t0) * 1000), d.get("decision"), len(d.get("findings", []))
    for _ in range(120):
        try: post("hello", "message"); break
        except Exception: time.sleep(1)
    else:
        stop(p); raise SystemExit("workerd never ready for " + tree)
    return p, post
def stop(p):
    os.killpg(p.pid, signal.SIGTERM)
def ten(post, t, ch):
    runs = [post(t, ch) for _ in range(10)]
    return (runs[0][0], runs[9][0], runs[9][1], runs[9][2])
def rows(texts):
    return [(tn, ch) for tn in texts for ch in ONLY_CH.get(tn, CH)]
def run(tree, texts):
    p, post = start(tree)
    try:
        return {(tn, ch): ten(post, texts[tn], ch) for tn, ch in rows(texts)}
    finally:
        stop(p)
def over_bar(o, n):
    """ms the new one is over its own bar, for the first and for the tenth request; above 0 = over."""
    return (n[0] - max(2 * max(o[0], FLOOR_MS), FIRST_FLOOR_MS), n[1] - 2 * max(o[1], FLOOR_MS))
def middle(values):
    return sorted(values)[len(values) // 2]
def again(old_t, new_t, texts, flagged):
    keys = rows(texts)
    keys = keys[:max(keys.index(k) for k in flagged) + 1]
    seen = {k: [] for k in flagged}
    for i in range(1, AGAIN + 1):
        po, old_post = start(old_t)
        try:
            pn, new_post = start(new_t)
            try:
                for k in keys:
                    o = ten(old_post, texts[k[0]], k[1]); n = ten(new_post, texts[k[0]], k[1])
                    if k in seen:
                        over = over_bar(o, n); seen[k].append(over)
                        print("    again %d  %-8s %-13s old first %d tenth %d, new first %d tenth %d, over its bar by first %+d tenth %+d ms" % ((i,) + k + o[:2] + n[:2] + over), flush=True)
            finally:
                stop(pn)
        finally:
            stop(po)
    return seen
def main():
    if len(sys.argv) < 3: print(__doc__); sys.exit(2)
    old_t, new_t = sys.argv[1], sys.argv[2]
    rd = sys.argv[3] if len(sys.argv) > 3 else os.path.join(new_t, "README.md")
    texts = {"short39": "Free delivery on orders over 40 pounds.",
             "readme8k": open(rd, encoding="utf-8", errors="replace").read()[:8000] if os.path.exists(rd) else "The quarterly report shows steady growth across all regions. " * 130,
             "readme95k": open(README95, encoding="utf-8", errors="replace").read()}
    old, new = run(old_t, texts), run(new_t, texts)
    diff = 0
    flagged = []
    print("TIME ROW  old=%s new=%s  (ms, first / tenth request; RED over 2x the old, old read as at least %d ms; FIRST rows also need new over %d ms)" % (old_t, new_t, FLOOR_MS, FIRST_FLOOR_MS))
    for k in old:
        of, ot, od, on = old[k]; nf, nt, nd, nn = new[k]
        bad = max(over_bar(old[k], new[k])) > 0
        if bad: flagged.append(k)
        same = (od, on) == (nd, nn); diff += not same
        print("  %-8s %-13s old %5d / %5d   new %5d / %5d   %s%s" % (k[0], k[1], of, ot, nf, nt, "over the bar, measured again below" if bad else "ok", "" if same else "   (decision/findings differ: %s %d vs %s %d)" % (od, on, nd, nn)))
    red = 0
    if flagged:
        for k, overs in again(old_t, new_t, texts, flagged).items():
            first, tenth = middle([o[0] for o in overs]), middle([o[1] for o in overs])
            bad = first > 0 or tenth > 0
            red += bad
            print("  %-8s %-13s middle of %d over its bar: first %+d tenth %+d ms -> %s" % (k + (AGAIN, first, tenth, "RED" if bad else "ok")))
    print("TIME ROW %s: %d row(s) over 2x the old of %d (first-request floor %d ms); %d decision/finding differences; %d row(s) measured again" % ("RED" if red else "GREEN", red, len(old), FIRST_FLOOR_MS, diff, len(flagged)))
    sys.exit(1 if red else 0)
main()
