.PHONY: test test-go test-client build run rooms run-rooms map map-wars map-tutorial map-range

# everything that runs without a browser or a GPU: Go (vet + tests) and the client (types + vitest)
test: test-go test-client

test-go:
	go vet ./...
	go test ./...

test-client:
	cd client && npx tsc --noEmit -p . && npm test

# the client bundle (with the sim compiled to Wasm) and the match server
build:
	cd client && npm run build
	# amd64 v1 (no FMA): sim results must match the browser's Wasm bit for bit
	GOARCH=amd64 GOAMD64=v1 go build -o bin/server ./server

# one match server alone (development): http://localhost:8100
run: build
	bin/server -http :8100 -addr :4500

# the battle-room lobby (cmd/rooms): the client, the match server and bin/rooms (same v1 build rule)
rooms: build
	GOARCH=amd64 GOAMD64=v1 go build -o bin/rooms ./cmd/rooms

# play it: http://localhost:8300 (matches on 8310-8329 / udp 4710-4729)
run-rooms: rooms
	bin/rooms -http :8300 -addr :4700

# regenerate the first battlefield and its preview images (numpy + Pillow)
map:
	python3 -I tools/mapgen/twin_river.py
	python3 -I tools/mapgen/preview.py maps/twin_river_5

# regenerate every other war map (tools/mapgen/war_*.py)
map-wars:
	for f in tools/mapgen/war_*.py; do python3 -I $$f || exit 1; done

# regenerate the tutorial stage (maps/tutorial_1 + its tutorial.json points) and its previews
map-tutorial:
	python3 -I tools/mapgen/tutorial.py
	python3 -I tools/mapgen/preview.py maps/tutorial_1

# regenerate the practice range (maps/range_1 + its range.json dummies) and its previews
map-range:
	python3 -I tools/mapgen/range.py
	python3 -I tools/mapgen/preview.py maps/range_1
