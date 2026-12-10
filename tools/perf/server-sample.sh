#!/usr/bin/env bash
# Perf probe: samples a running match server started with RYOIKI_PERF=1 -dev-stats.
#   tools/perf/server-sample.sh <http port> <out prefix> [seconds=60]
# Writes <prefix>.perf.json (/debug/perf over the window: tick split, messages by type, queues, allocations),
# <prefix>.cpu.pprof (CPU profile of the same window), <prefix>.cpu.txt (go tool pprof -top), <prefix>.proc.json
# (process CPU cores, RSS, threads, the war's counters before/after).
set -euo pipefail
PORT=$1; OUT=$2; SEC=${3:-60}
PID=$(ss -ltnpH "sport = :$PORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
[ -n "$PID" ] || { echo "no server on :$PORT" >&2; exit 1; }
cpu() { awk '{print $14+$15}' /proc/$PID/stat; }
S0=$(curl -fsS localhost:$PORT/debug/stats)
curl -fsS "localhost:$PORT/debug/perf?reset=1" >/dev/null
C0=$(cpu); T0=$(date +%s.%N)
curl -fsS -o "$OUT.cpu.pprof" "localhost:$PORT/debug/pprof/profile?seconds=$SEC"
C1=$(cpu); T1=$(date +%s.%N)
curl -fsS "localhost:$PORT/debug/perf" > "$OUT.perf.json"
S1=$(curl -fsS localhost:$PORT/debug/stats)
BIN=$(readlink /proc/$PID/exe)
go tool pprof -top -nodecount=70 "$BIN" "$OUT.cpu.pprof" > "$OUT.cpu.txt" 2>/dev/null || true
python3 - "$OUT" "$C0" "$C1" "$T0" "$T1" "$PID" <<PY
import json,sys
out,c0,c1,t0,t1,pid=sys.argv[1:]
s0=json.loads('''$S0'''); s1=json.loads('''$S1''')
st=open(f'/proc/{pid}/status').read()
get=lambda k: int([l for l in st.splitlines() if l.startswith(k)][0].split()[1])
wall=float(t1)-float(t0)
d={'seconds':wall,'cpuCores':(float(c1)-float(c0))/100/wall,'rssMB':get('VmRSS:')/1024,'threads':get('Threads:'),
   'phase':s1['phase'],'players':len(s1['players']),'online':sum(1 for p in s1['players'] if not p['offline']),
   'castsPerSec':(s1['casts']-s0['casts'])/wall,'hitsPerSec':(s1['hits']-s0['hits'])/wall,'killsPerSec':(s1['kills']-s0['kills'])/wall}
json.dump(d,open(out+'.proc.json','w'),indent=1); print(json.dumps(d))
PY
