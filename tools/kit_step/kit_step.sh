#!/bin/bash
# kit_step.sh: THE KIT STEP before any worker deploy = TIME row (old beside new) + MEMORY BAR at the strict cap 128.
# usage: kit_step.sh <worker repo> <old sha (the served head)> <new sha (what will deploy)>
# Writes receipts/receipt_<src hash>.json ITSELF, pass or fail. deploy_check.py refuses a tree whose src hash has no passing receipt. LOCAL kit, not public.
set -u; K=$(cd "$(dirname "$0")" && pwd); D=$K
REPO=${1:?repo}; OLD=${2:?old sha}; NEW=${3:?new sha}; NM=${WORKER_NODE_MODULES:?node_modules of the worker}
[ -e "$NM/.bin/wrangler" ] || [ -d "$NM/wrangler" ] || { echo "cannot run: no wrangler in $NM"; exit 2; }
T=$(mktemp -d); trap 'rm -rf $T' EXIT
for x in old new; do mkdir -p $T/$x; s=$OLD; [ $x = new ] && s=$NEW
  git -C $REPO rev-parse -q --verify "$s^{commit}" >/dev/null || { echo "cannot run: $s is not a commit in $REPO (fetch first)"; exit 2; }
  git -C $REPO archive $s | tar -x -C $T/$x && [ -f $T/$x/src/engine.js ] || { echo "cannot run: archive of $s gave no src/engine.js"; exit 2; }
  python3 -I - $T/$x/wrangler.toml <<'PY'
import re,sys; p=sys.argv[1]; s=open(p).read()
s=re.sub(r'\[\[unsafe\.bindings\]\]\nname = "RATE_LIMITER"\n(?:[^\[\n].*\n)*', '', s); open(p,'w').write(s)
PY
  grep -q RATE_LIMITER $T/$x/wrangler.toml && { echo "could not drop RATE_LIMITER for the local run"; exit 2; }
  ln -s $NM $T/$x/node_modules; done
H=$(python3 -I $K/src_hash.py $T/new); NS=$(git -C $REPO rev-parse $NEW); OS=$(git -C $REPO rev-parse $OLD)
# LOADED rule: no receipt at all (neither pass nor fail) when the OLD tree beside
# ITSELF differs by more than 1.5 x on any row's first or tenth request in this same run. The deploy tool then refuses as on a missing receipt.
python3 -I $D/worker_time_row_0625.py $T/old $T/old "${KIT_README:?the worker README}" > $T/oo.out 2>&1
cp $T/oo.out $K/receipts/oldold_$(date +%m%d%H%M%S).out
WORST=$(python3 -I - $T/oo.out <<'PY'
import re,sys; w=1.0; n=0
for l in open(sys.argv[1]):
    m=re.search(r'old\s+(\d+)\s*/\s*(\d+)\s+new\s+(\d+)\s*/\s*(\d+)',l)
    if not m: continue
    a,b,c,d=map(int,m.groups()); n+=1
    for x,y in ((a,c),(b,d)): w=max(w,max(x,y)/max(min(x,y),10))
print("%.2f %d"%(w,n))
PY
)
set -- $WORST; [ "${2:-0}" -gt 0 ] || { echo "cannot run: old-beside-old TIME row printed no rows"; exit 2; }
awk -v w=$1 'BEGIN{exit !(w>1.5)}' && { echo "LOADED: old beside itself differs up to ${1}x (over 1.5x) on $2 rows - no receipt written (rerun on a quiet Mac)"; exit 3; }
echo "quiet: old beside itself worst ${1}x on $2 rows"
python3 -I $D/worker_time_row_0625.py $T/old $T/new "${KIT_README:?the worker README}" > $T/time.out 2>&1; TRC=$?
MEMORY_BAR_CAP=128 python3 -I $D/worker_memory_bar_0625.py $T/new > $T/mem.out 2>&1; MRC=$?
[ -e "$K/receipts/receipt_$H.json" ] && mv "$K/receipts/receipt_$H.json" "$K/receipts/receipt_$H.json.prev_$(date +%m%d%H%M%S)"   # every earlier run is kept, a rerun never hides a red
python3 -I - "$K/receipts/receipt_$H.json" "$H" "$NS" "$OS" $TRC $MRC $T/time.out $T/mem.out <<'PY'
import json,sys,time; o,h,ns,os_,trc,mrc,tf,mf=sys.argv[1:9]
json.dump({"step":"kit_step.sh","src_hash":h,"new_sha":ns,"old_sha":os_,"time_row_rc":int(trc),"memory_bar_rc":int(mrc),"memory_bar_cap":128,
 "time_row_last":open(tf).read().strip().splitlines()[-1:],"memory_bar_out":open(mf).read().strip().splitlines()[-4:],"written":time.strftime("%Y-%m-%d %H:%M:%S %Z")},open(o,"w"),indent=1)
PY
cp $T/time.out $K/receipts/time_$H.out; cp $T/mem.out $K/receipts/mem_$H.out
echo "KIT STEP src $H new ${NS:0:12} old ${OS:0:12}: TIME row rc $TRC, MEMORY BAR (cap 128) rc $MRC -> receipts/receipt_$H.json"
[ $TRC = 0 ] && [ $MRC = 0 ]
