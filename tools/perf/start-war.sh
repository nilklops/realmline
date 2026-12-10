#!/usr/bin/env bash
# Perf probe: starts a bot war for measuring.
#   tools/perf/start-war.sh <50|100> <bots> [http port=9160] [log file]
# 50: mode war_50 as shipped. 100: the same mode with players_per_team = min_humans_per_team = 100 in a copy of
# data/master.json (test only; nothing in the game data changes), written next to the log. The map is homura_50
# (env MAP). The server runs with RYOIKI_PERF=1 (/debug/perf, /debug/pprof), -dev-stats and -dev-max-per-ip 400;
# env STATIC picks the client build (default client/dist), env EXTRA adds server flags.
set -euo pipefail
PER=$1; BOTS=$2; PORT=${3:-9160}; LOG=${4:-/tmp/perf-war-$PORT.log}
cd "$(dirname "$0")/../.."
MASTER=data/master.json
if [ "$PER" = 100 ]; then
  MASTER="$(dirname "$LOG")/master100.json"
  python3 -I - "$MASTER" <<'PY'
import json,sys
m=json.load(open('data/master.json'))
for x in m['modes']:
    if x['id']=='war_50': x['players_per_team']=100; x['min_humans_per_team']=100
json.dump(m,open(sys.argv[1],'w'),ensure_ascii=False)
PY
fi
RYOIKI_PERF=1 nohup ${BIN:-bin}/server -http :$PORT -addr :$((PORT+1)) -master "$MASTER" -mode war_50 -map maps/${MAP:-homura_50} \
  -static "${STATIC:-client/dist}" -dev-bots "$BOTS" -dev-stats -dev-max-per-ip 400 ${EXTRA:-} > "$LOG" 2>&1 &
echo "server pid $! on :$PORT ($PER per side, $BOTS bots), log $LOG"
