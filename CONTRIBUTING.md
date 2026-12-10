# Contributing to Realmline

Thank you for your interest. Bug reports, fixes and improvements are welcome.

## Before you start

- For anything larger than a small fix, open an issue first and describe what you want to change, so we can
  agree on the direction before you spend time on it.
- Gameplay numbers (`data/master.json`, `data/tuning.json`) are balanced together; a change to them needs a
  reason (a measured problem) and is reviewed separately from code changes.
- By submitting a contribution you agree that it is licensed under the repository's licences: code under
  MIT ([LICENSE](LICENSE)), images, maps and animation data under CC BY 4.0
  ([LICENSE-ASSETS](LICENSE-ASSETS)). Do not submit audio files, and do not submit content you do not have
  the right to license this way (including material copied from other games).

## Setting up

```sh
cd client && npm ci && cd ..
make test        # go vet + go test + client typecheck + vitest
make run-rooms   # http://localhost:8300
```

Go 1.26+, Node.js 22+. `make` builds the servers with `GOARCH=amd64 GOAMD64=v1` (no FMA) so the server's
movement code (`sim/`) gives the same results as the browser's WebAssembly build of the same code; keep
that rule if you build by hand.

## Layout

| Path | What it is |
|---|---|
| `cmd/rooms`, `rooms/` | the battle-room lobby: rooms, chat, the room list, practice range and tutorial entry |
| `match/` | the war orchestration used by the lobby: tickets (Ed25519), the match process pool, fill bots, results |
| `server/` | the match server (one process per war): sessions, the game loop, the war layer, bots |
| `sim/`, `wasm/` | shared movement code; `wasm/` builds it for the browser |
| `combat/`, `build/`, `econ/`, `war/` | skills and statuses, buildings, resources, the war gauge and phases |
| `data/` | master data and tuning (`master.json`, `tuning.json`, `crafting.json`, ...) and their loaders |
| `mapdata/`, `maps/` | map loading; the 14 battlefields, `range_1` and `tutorial_1` |
| `nav/`, `botnav/`, `devbot/` | a Go port of Recast/Detour, navmeshes for bots, the bot brains |
| `wtserve/`, `netframe/` | WebTransport / WebSocket serving and the binary frames |
| `cmd/devbot`, `cmd/loadtest` | external bots and the load test |
| `client/` | the TypeScript client (three.js); `client/scripts/` holds browser-driven checks |
| `tools/mapgen` | map generators (Python: numpy, Pillow) |
| `tools/art`, `tools/fonts`, `tools/cursor` | the icon pipeline, the logo font subsetting, the cursors |

## Development flags

- `bin/server -http :8100 -addr :4500 -dev-bots 9` runs one match server alone with 9 bots: one browser at
  <http://localhost:8100> completes 5 v 5. Other `-dev-*` flags (`-dev-stats`, `-dev-bot-crystals`,
  `-dev-crafted`, ...) are listed by `bin/server -h`; they are for development only.
- `go run ./cmd/devbot -server http://localhost:8100 -n 4` connects bots to a running match server.
- `cmd/loadtest` plays a war with N real WebTransport clients and checks tick time, prediction error and
  that every client's state matches the server (`bin/server -dev-stats`, then
  `go run ./cmd/loadtest -n 10 -rtt 50 -loss 0.01 -dur 5m`).
- Page query flags: `?debug` exposes test hooks (used by `client/scripts/*.mjs`), `?webgl` forces WebGL2,
  `?perf` shows the performance overlay, `?transport=ws|wt` fixes the war transport.

## Maps

`make map` (twin_river_5), `make map-wars` (every `tools/mapgen/war_*.py`), `make map-range`,
`make map-tutorial` regenerate maps and their previews. Maps are deterministic; commit the regenerated files
with the generator change.

## Pull requests

- Keep a pull request to one topic, with tests for behaviour changes (`go test`, `vitest`).
- Run `make test` before sending. Format Go with `gofmt`.
- Describe what changed and why; for visual changes, attach a screenshot.
