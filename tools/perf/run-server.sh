#!/usr/bin/env bash
# Perf probe: the server alone under a full bot war.
#   OUT=<dir> tools/perf/run-server.sh <50|100> [label] [http port=9162] [seconds into the active phase=150] [sample seconds=60]
# Starts a war with 2·N in-process bots, waits until it has been active for the given time (the armies have met),
# samples it (server-sample.sh -> <OUT>/<label>.perf.json, .cpu.pprof, .cpu.txt, .proc.json), stops it.
set -euo pipefail
PER=$1; LABEL=${2:-server-${PER}v${PER}}; PORT=${3:-9162}; AFTER=${4:-150}; SEC=${5:-60}
OUT=${OUT:?set OUT to the result directory}
cd "$(dirname "$0")/../.."
mkdir -p "$OUT"
tools/perf/stop-war.sh "$PORT" >/dev/null; sleep 1
tools/perf/start-war.sh "$PER" $((PER * 2)) "$PORT" "$OUT/$LABEL.log"
phase() { curl -fsS "localhost:$PORT/debug/stats" 2>/dev/null | python3 -c "import json,sys; print(json.load(sys.stdin)['phase'])" 2>/dev/null || echo down; }
until [ "$(phase)" = active ]; do sleep 2; done
sleep "$AFTER"
tools/perf/server-sample.sh "$PORT" "$OUT/$LABEL" "$SEC"
tools/perf/stop-war.sh "$PORT"
