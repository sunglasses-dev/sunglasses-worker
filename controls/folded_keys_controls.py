#!/usr/bin/env python3
"""CONTROLS for the derived `folded_keywords` key of gate (c): each refusal seen red before the green is believed.

  python3 controls/folded_keys_controls.py <scanner dir at the tag> <compiled patterns.js>

  green    the artefact as compiled, written back unchanged                        exit 0
  red      one rule loses all its folded pairs                                      exit 1  LOST
  red      a rule that has none gains one                                           exit 1  INVENTED
  red      a pair names a written key the rule does not carry                       exit 1  names a written key
  red      a pair is not a [written, folded] pair of strings                        exit 1  not a [written, folded] pair
  red      one folded reading is swapped for another string, the count unchanged    exit 1  LOST and INVENTED
  red      the contract has no folded_keywords row                                  exit 1  no `folded_keywords` row
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    scanner, artefact = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    work = tempfile.mkdtemp(prefix="folded_controls_")
    try:
        sys.exit(run(scanner, artefact, work))
    finally:
        shutil.rmtree(work, ignore_errors=True)


def run(scanner, artefact, work):
    for f in ("_source_parity.py", "_dump_compiled.mjs", "pattern_field_contract.json"):
        shutil.copy(os.path.join(ROOT, f), os.path.join(work, f))
    dump = subprocess.run(["node", os.path.join(work, "_dump_compiled.mjs"), artefact], capture_output=True, text=True)
    if dump.returncode != 0:
        print("  cannot read the artefact:", dump.stderr[:300]); return 2

    def fresh():
        return json.loads(dump.stdout)

    def write(doc, name="m.js"):
        path = os.path.join(work, name)
        with open(path, "w") as f:
            f.write("export const PATTERNS_VERSION = %s;\n" % json.dumps(doc["patterns_version"]))
            f.write("export const COMPILED_FROM = %s;\n" % json.dumps(doc["compiled_from"]))
            f.write("export const PATTERNS = %s;\n" % json.dumps(doc["patterns"], separators=(",", ":")))
        return path

    def gate(path, contract=None):
        env = dict(os.environ, SG_SCANNER_ROOT=scanner, SUNGLASSES_SRC=scanner)
        cpath = os.path.join(work, "pattern_field_contract.json")
        if contract is not None:
            with open(cpath, "w") as f:
                json.dump(contract, f)
        r = subprocess.run([sys.executable, os.path.join(work, "_source_parity.py"), path], capture_output=True, text=True, env=env)
        shutil.copy(os.path.join(ROOT, "pattern_field_contract.json"), cpath)
        return r.returncode, r.stdout + r.stderr

    base = fresh()["patterns"]
    with_pairs = [c for c in base if c.get("folded_keywords")]
    without = [c for c in base if not c.get("folded_keywords") and c.get("keywords")]
    if not (with_pairs and without):
        print("  the artefact does not hold the shapes these controls need (a rule with folded pairs, a keyword rule with none)")
        return 2
    bad = [0]

    def row(name, rc, out, want_rc, needles):
        ok = rc == want_rc and all(n in out for n in needles)
        bad[0] += 0 if ok else 1
        print("  %-5s %-70s exit %d (want %d)" % ("OK" if ok else "WRONG", name, rc, want_rc))
        if not ok:
            print("        " + out[-400:].replace("\n", "\n        "))

    def mutate(fn):
        d = fresh(); fn(d["patterns"]); return write(d)

    def by(ps, rid):
        return next(c for c in ps if c["id"] == rid)

    a, b = with_pairs[0]["id"], without[0]["id"]
    rc, out = gate(write({**json.loads(dump.stdout)}))
    row("green: the artefact as compiled, written back unchanged", rc, out, 0, ("derived folded keys equal",))
    rc, out = gate(mutate(lambda ps: by(ps, a).pop("folded_keywords")))
    row("red: one rule loses all its folded pairs", rc, out, 1, ("LOST in compilation",))
    rc, out = gate(mutate(lambda ps: by(ps, b).__setitem__("folded_keywords", [[by(ps, b)["keywords"][0].lower(), "zzzz qqqq"]])))
    row("red: a rule that has none gains one", rc, out, 1, ("INVENTED by the compiler",))
    rc, out = gate(mutate(lambda ps: by(ps, a).__setitem__("folded_keywords", by(ps, a)["folded_keywords"] + [["no such key here", "zzzz qqqq"]])))
    row("red: a pair names a written key the rule does not carry", rc, out, 1, ("names a written key the rule does not carry",))
    rc, out = gate(mutate(lambda ps: by(ps, a).__setitem__("folded_keywords", ["not a pair"])))
    row("red: a pair is not a [written, folded] pair of strings", rc, out, 1, ("not a [written, folded] pair",))
    rc, out = gate(mutate(lambda ps: by(ps, a).__setitem__("folded_keywords", [[p[0], "zzzz qqqq"] for p in by(ps, a)["folded_keywords"][:1]] + by(ps, a)["folded_keywords"][1:])))
    row("red: one folded reading is swapped for another string, count unchanged", rc, out, 1, ("LOST in compilation", "INVENTED by the compiler"))
    c = json.load(open(os.path.join(ROOT, "pattern_field_contract.json")))
    del c["derived"]["folded_keywords"]
    rc, out = gate(write(fresh()), contract=c)
    row("red: the contract has no folded_keywords row", rc, out, 1, ("no `folded_keywords` row",))
    print("  FOLDED KEY CONTROLS %s" % ("OK" if not bad[0] else "FAILED (%d wrong)" % bad[0]))
    return 1 if bad[0] else 0


sys.exit(main())
