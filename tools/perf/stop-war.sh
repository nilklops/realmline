#!/usr/bin/env bash
# Perf probe: stops the server listening on an HTTP port.
PORT=${1:-9160}
PID=$(ss -ltnpH "sport = :$PORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
[ -n "$PID" ] && kill "$PID" && echo "stopped $PID" || echo "nothing on :$PORT"
