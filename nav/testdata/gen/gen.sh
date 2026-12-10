#!/bin/sh
# Regenerates the C++ goldens in nav/testdata/*.json and
# nav/testdata/crowd_*.json.gz.
#
# usage: nav/testdata/gen/gen.sh <recastnavigation checkout> [bench]
#
# The checkout must be at the commit pinned in nav/README.md. The harness is
# compiled straight from the upstream sources with g++ (no cmake needed),
# with the default build options (32-bit poly refs, no fast-math).
#
# With "bench", the goldens are written to a temp dir (nav/testdata is not
# touched) and the harness prints C++ timings for the operations measured by
# the Go benchmarks (BenchmarkBuild* in nav/recast, BenchmarkFindPath* in
# nav/detour, BenchmarkCrowdUpdate* in nav/crowd).
set -eu
SRC=$(cd "$1" && pwd)
MODE=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
DATA=$(cd "$HERE/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

g++ -O2 -std=c++11 -DRC_DISABLE_ASSERTS -DDT_DISABLE_ASSERTS -fno-fast-math \
	-I"$SRC/Recast/Include" -I"$SRC/Detour/Include" -I"$SRC/DetourCrowd/Include" \
	"$HERE/harness.cpp" "$SRC"/Recast/Source/*.cpp "$SRC"/Detour/Source/*.cpp \
	"$SRC"/DetourCrowd/Source/*.cpp \
	-o "$WORK/harness"

gunzip -c "$DATA/dungeon.obj.gz" > "$WORK/dungeon.obj"
gunzip -c "$DATA/nav_test.obj.gz" > "$WORK/nav_test.obj"
cp "$DATA/voxel.txt" "$WORK/voxel.txt"

if [ "$MODE" = bench ]; then
	mkdir "$WORK/out"
	"$WORK/harness" "$WORK" "$WORK/out" bench
else
	"$WORK/harness" "$WORK" "$DATA"
	# The crowd goldens record every tick; keep them compressed.
	for f in "$DATA"/crowd_*.json; do
		gzip -n -9 -f "$f"
	done
fi
