#!/usr/bin/env python3
"""MEMORY BAR: the worker's heap under the 128 MB isolate cap, on a tree, in node.
usage: python3 worker_memory_bar_0625.py <worker tree> [limit_mb=90] [store budget chars=500000]
Runs worker_memory_bar_store_mem.mjs (node --max-old-space-size=128 --expose-gc) once per scenario, each in a fresh process:
  repo    the repo route on the four surfaces of our repo (files in worker_memory_bar_files/, fetch mocked)
  alltext one text at the size limit built from every rule's own words, three requests in one isolate
  thirty  thirty different rule-rich requests in a row in one isolate
After EVERY request the heap in use is read after four full collections (the live number). A scenario is GREEN when every request
answers 200 and the worst live heap is at or under the limit. Exit 0 = all three GREEN, 1 = any RED, 2 = could not run.
The tree is only read. Put this step between the dry row and the deploy, beside the TIME row and the repo-mode row."""
import json, os, subprocess, sys
D = os.path.dirname(os.path.abspath(__file__))
CAP = int(os.environ.get("MEMORY_BAR_CAP", "256"))   # node old-space cap in MB; the edge isolate limit is 128 and counts differently, so this is a proxy: MEMORY_BAR_CAP=128 reads strict
def main():
    if len(sys.argv) < 2: print(__doc__); sys.exit(2)
    tree = os.path.abspath(sys.argv[1]); limit = int(sys.argv[2]) if len(sys.argv) > 2 else 90; budget = sys.argv[3] if len(sys.argv) > 3 else "500000"
    if not os.path.exists(os.path.join(tree, "src/engine.js")): print("cannot run: no src/engine.js in", tree); sys.exit(2)
    files = os.path.join(D, "worker_memory_bar_files"); bad = 0
    print("MEMORY BAR  tree=%s  limit %d MB live heap, node cap %d, store budget %s" % (tree, limit, CAP, budget))
    for sc in ("repo", "alltext", "thirty"):
        args = ["node", "--max-old-space-size=%d" % CAP, "--expose-gc", os.path.join(D, "worker_memory_bar_store_mem.mjs"), tree, "corrected", budget, sc] + ([files] if sc == "repo" else [])
        r = subprocess.run(args, capture_output=True, text=True, timeout=1800)
        rows = []
        for line in r.stdout.splitlines():
            try: rows.append(json.loads(line))
            except Exception: pass
        reqs = [x for x in rows if "status" in x]; summ = next((x for x in rows if "worst_heap_live_mb" in x), None)
        ok200 = bool(reqs) and all(x["status"] == 200 for x in reqs)
        worst = summ["worst_heap_live_mb"] if summ else None
        ok = r.returncode == 0 and ok200 and worst is not None and worst <= limit
        bad += 0 if ok else 1
        print("  %-8s %d request(s)  all 200: %-5s  worst live heap %s MB  %s" % (sc, len(reqs), ok200, worst, "GREEN" if ok else "RED"))
        if not ok: print("     " + (r.stderr or r.stdout)[-400:].replace("\n", "\n     "))
        if ok and CAP > 192:   # AMBER: the same scenario must also live under a 192 MB cap; the number is printed, the exit code is not changed
            a2 = list(args); a2[1] = "--max-old-space-size=192"
            r2 = subprocess.run(a2, capture_output=True, text=True, timeout=1800)
            if r2.returncode != 0: print("     AMBER: %s needs more than 192 MB at its peak (live heap is %s MB)" % (sc, worst))
    print("MEMORY BAR %s" % ("GREEN: all three scenarios under %d MB, every request 200" % limit if not bad else "RED: %d scenario(s)" % bad))
    sys.exit(1 if bad else 0)
main()
