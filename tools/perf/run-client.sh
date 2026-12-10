#!/usr/bin/env bash
# Perf probe: one client measurement of a bot war, end to end.
#   OUT=<dir> tools/perf/run-client.sh <50|100> [label] [http port=9160]
# Starts a fresh war with 2·N−1 bots (start-war.sh; env BOTS overrides: BOTS=0 MODE=crowd is the fixed crowd scene), runs client/scripts/perf-baseline.mjs against it (its env passes
# through: WINDOWS, PROFILE_SEC, TOGGLE_ROUNDS, MODE=video, ...), samples the server for 40 s once the page is at the
# front (server-sample.sh -> <OUT>/<label>-server.*), then stops the war. STATIC picks the client build
# (client/dist; client/dist-perf is the unminified one: cd client && npx vite build --minify false --outDir dist-perf).
set -euo pipefail
PER=$1; LABEL=${2:-${PER}v${PER}}; PORT=${3:-9160}
OUT=${OUT:?set OUT to the result directory}
cd "$(dirname "$0")/../.."
mkdir -p "$OUT"
# The GL context of the page is lost now and then on this display (Xvfb + Mesa d3d12; the page does not recover from
# it): such a run is thrown away and started again on a fresh war, up to TRIES (3) times.
for try in $(seq 1 "${TRIES:-3}"); do
  tools/perf/stop-war.sh "$PORT" >/dev/null; sleep 1
  tools/perf/start-war.sh "$PER" "${BOTS:-$((PER * 2 - 1))}" "$PORT" "$OUT/$LABEL-server.log"
  sleep 2
  LOG="$OUT/$LABEL-client.log"; : > "$LOG"
  ( cd client && OUT="$OUT" LABEL="$LABEL" exec node scripts/perf-baseline.mjs "http://localhost:$PORT" > "$LOG" 2>&1 ) &
  CLIENT=$!
  while kill -0 $CLIENT 2>/dev/null && ! grep -q "at the front\|error\|GL CONTEXT LOST" "$LOG"; do sleep 2; done
  if grep -q "GL CONTEXT LOST" "$LOG" && ! grep -q "at the front" "$LOG"; then kill $CLIENT 2>/dev/null || true; fi
  if [ "${MODE:-measure}" != video ] && grep -q "at the front" "$LOG" && ! grep -q "GL CONTEXT LOST" "$LOG"; then
    tools/perf/server-sample.sh "$PORT" "$OUT/$LABEL-server" 40 || true
  fi
  wait $CLIENT || true
  tools/perf/stop-war.sh "$PORT"
  grep -q "GL CONTEXT LOST\|join refused" "$LOG" || break
  echo "try $try: the GL context was lost (or the join refused); again"
done
tail -c 300 "$LOG"
