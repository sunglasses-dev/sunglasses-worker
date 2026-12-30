"""src_hash.py <worker tree>: one hash of the tree's src/ (sorted relative path + sha256 of each file's bytes). Same files = same hash, wherever the tree lives."""
import hashlib, os, sys
def src_hash(tree):
    root = os.path.join(tree, "src"); h = hashlib.sha256(); n = 0
    for dp, dn, fn in os.walk(root):
        dn.sort()
        for f in sorted(fn):
            p = os.path.join(dp, f); rel = os.path.relpath(p, root)
            h.update(rel.encode() + b"\0" + hashlib.sha256(open(p, "rb").read()).hexdigest().encode() + b"\n"); n += 1
    if n == 0: raise SystemExit("no files under %s" % root)
    return h.hexdigest()
if __name__ == "__main__": print(src_hash(sys.argv[1]))
