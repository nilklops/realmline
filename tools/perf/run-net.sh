#!/usr/bin/env bash
# Perf probe: the network of a bot war seen by real sessions.
#   OUT=<dir> tools/perf/run-net.sh <50|100> [label] [real clients=20] [http port=9164] [duration=5m] [rtt ms=0] [loss=0]
# Starts a war with 2·N−clients in-process bots and joins `clients` cmd/loadtest clients over loopback, half on the
# WebSocket and half on WebTransport (the same devbot brains, each predicting its own body like the browser):
# <OUT>/<label>.loadtest.json has bytes per client and second per transport, input-ack and cast latencies, own-body
# corrections, datagram drops and the visible coverage; the server is sampled over the last minute
# (<OUT>/<label>-server.perf.json: messages by type for the human class, send queues, tick split).
set -euo pipefail
PER=$1; LABEL=${2:-net-${PER}v${PER}}; N=${3:-20}; PORT=${4:-9164}; DUR=${5:-5m}; RTT=${6:-0}; LOSS=${7:-0}
OUT=${OUT:?set OUT to the result directory}
cd "$(dirname "$0")/../.."
mkdir -p "$OUT"
BIN=${BIN:-bin}
[ -x $BIN/loadtest ] || go build -o $BIN/loadtest ./cmd/loadtest
tools/perf/stop-war.sh "$PORT" >/dev/null; sleep 1
tools/perf/start-war.sh "$PER" $((PER * 2 - N)) "$PORT" "$OUT/$LABEL-server.log"
sleep 2
MASTER=data/master.json; [ "$PER" = 100 ] && MASTER="$OUT/master100.json"
# the WebSocket clients go through a TCP proxy (cmd/loadtest/netem.go: rtt and loss as TCP segment delays) on PORT+3
$BIN/loadtest -server "http://localhost:$PORT" -n "$N" -ws 0.5 -dur "$DUR" -rtt "$RTT" -loss "$LOSS" -master "$MASTER" -netem "127.0.0.1:$((PORT + 3))" \
  -mode war_50 -map maps/${MAP:-homura_50} -out "$OUT/$LABEL.loadtest.json" > "$OUT/$LABEL.loadtest.log" 2>&1 &
LT=$!
SECS=$(python3 -c "import re,sys; m=re.match(r'(\d+)m',sys.argv[1]); print(int(m.group(1))*60 if m else int(sys.argv[1].rstrip('s')))" "$DUR")
sleep $((SECS - 65))
tools/perf/server-sample.sh "$PORT" "$OUT/$LABEL-server" 55 || true
wait $LT || true
tools/perf/stop-war.sh "$PORT"
tail -5 "$OUT/$LABEL.loadtest.log"
