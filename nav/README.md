# nav — Recast & Detour in pure Go

A Go port of [recastnavigation](https://github.com/recastnavigation/recastnavigation)
(zlib license, see [LICENSE](LICENSE)).

- `nav/recast`: navmesh generation (voxelize, filter, regions, contours, poly mesh, detail mesh).
- `nav/detour`: runtime navmesh (tiled, tiles can be added and removed at run time) and path queries.
- `nav/crowd`: crowd simulation (DetourCrowd): many agents following paths with local steering,
  obstacle avoidance and collision resolution.

Upstream commit: **`9f4ce64458dfae86e1239c525ddc219c4e9e06f1`** (2026-02-27,
"Fix crash on large-scale navmesh generation (assert triggered) (#796)").
Every ported file starts with `ported from recastnavigation <file>`.

The algorithms, constants and float32 arithmetic follow upstream line by line
so the output can be compared with the C++ library. On amd64 the Go results
are bit-identical to the C++ goldens (see [Verification](#verification)).

## Usage

```go
// Recast: voxel columns (or triangles) -> poly mesh + detail mesh.
hf := recast.NewHeightfield(w, h, bmin, bmax, cs, ch)
recast.AddVoxelColumns(hf, ny, solid, area, walkableClimb) // or RasterizeTriangles
recast.FilterLowHangingWalkableObstacles(walkableClimb, hf)
recast.FilterLedgeSpans(walkableHeight, walkableClimb, hf)
recast.FilterWalkableLowHeightSpans(walkableHeight, hf)
chf, _ := recast.BuildCompactHeightfield(walkableHeight, walkableClimb, hf)
recast.ErodeWalkableArea(walkableRadius, chf)
recast.BuildDistanceField(chf)
recast.BuildRegions(chf, borderSize, minRegionArea, mergeRegionArea)
cset, _ := recast.BuildContours(chf, maxError, maxEdgeLen, recast.ContourTessWallEdges)
pmesh, _ := recast.BuildPolyMesh(cset, 6)
dmesh, _ := recast.BuildPolyMeshDetail(pmesh, chf, sampleDist, sampleMaxError)

// Detour: tile data -> navmesh -> queries.
data, _ := detour.CreateNavMeshData(&detour.NavMeshCreateParams{ /* pmesh, dmesh, agent, tile x/y */ })
nav, _ := detour.NewNavMesh(&detour.NavMeshParams{Orig: o, TileWidth: tw, TileHeight: tw, MaxTiles: 256, MaxPolys: 4096})
tileRef, _ := nav.AddTile(data, 0, 0)

q, _ := detour.NewNavMeshQuery(nav, 2048) // one per goroutine
f := detour.NewDefaultQueryFilter()
sref, spos, _, _ := q.FindNearestPoly(a, [3]float32{2, 4, 2}, f)
eref, epos, _, _ := q.FindNearestPoly(b, [3]float32{2, 4, 2}, f)
path, st := q.FindPath(sref, eref, spos, epos, f, 256) // st.Detail(detour.PartialResult) if b is unreachable
pts, _ := q.FindStraightPath(spos, epos, path, 64, 0)

data, _ = nav.RemoveTile(tileRef) // e.g. after the terrain changed; rebuild and AddTile again
```

A complete runnable version (voxels to path) is `Example` in
[detour/example_test.go](detour/example_test.go).

### Crowd

```go
c, _ := crowd.NewCrowd(maxAgents, maxAgentRadius, nav) // agents may not be larger than maxAgentRadius
params := &crowd.AgentParams{
	Radius: 0.3, Height: 1.8, MaxAcceleration: 8, MaxSpeed: 3,
	CollisionQueryRange: 0.3 * 12, PathOptimizationRange: 0.3 * 30, SeparationWeight: 2,
	UpdateFlags: crowd.AnticipateTurns | crowd.ObstacleAvoidance | crowd.Separation |
		crowd.OptimizeVis | crowd.OptimizeTopo,
	ObstacleAvoidanceType: 0, // index of a c.SetObstacleAvoidanceParams configuration
}
idx := c.AddAgent(pos, params) // -1 if the pool is full; snapped to the navmesh

// Targets are navmesh points: find the poly first.
ref, tpos, _, _ := c.NavMeshQuery().FindNearestPoly(target, c.QueryHalfExtents(), c.Filter(0))
c.RequestMoveTarget(idx, ref, tpos) // or RequestMoveVelocity / ResetMoveTarget

for each frame {
	c.Update(dt, nil)
	for _, ag := range c.ActiveAgents(buf[:0]) {
		draw(ag.Index(), ag.NPos, ag.Vel, ag.State) // ag.TargetState, ag.Partial, ag.Corners ...
	}
}
c.RemoveAgent(idx)
```

The crowd owns the agent positions; to teleport an agent, remove and re-add
it. Corridors hold up to 256 polys, so far targets should be given in steps
(upstream's advice). Tiles can be removed and added between updates: agents
on a removed tile are moved to the nearest poly or become
`AgentStateInvalid`; their paths are replanned. Runnable: `Example` in
[crowd/example_test.go](crowd/example_test.go).

## API notes (differences from upstream)

- Out-params became return values. Positions in the public API are `[3]float32`.
- Recast and the Detour builder/navmesh return `error`. Detour query methods
  return a `detour.Status` (dtStatus): success can carry detail bits
  (`PartialResult`, `BufferTooSmall`, `OutOfNodes`) that callers need.
  `Status` implements `error`; `st.Err()` is nil unless it failed.
- Result buffers are allocated by the call; the `max*` arguments keep
  upstream's limits (and their effects, such as `BufferTooSmall`).
- Tile data is a Go struct (`detour.TileData`) instead of a byte blob. A
  tile added to a `NavMesh` uses the struct's slices in place, as upstream
  uses the blob; `RemoveTile` hands it back for re-adding.
  `TileData.DataSize()` gives the upstream blob size. There is no binary
  (de)serialization or endian swapping yet.
- `dtQueryFilter` is the `QueryFilter` interface (upstream's
  `DT_VIRTUAL_QUERYFILTER` variant); `DefaultQueryFilter` is the default.
- 32-bit poly refs only (no `DT_POLYREF64`).
- No `rcContext` (logging, timers); assertions are dropped as in upstream
  release builds.
- Recast's `AddVoxelColumns` / `AddColumnSpans` (nav/recast/voxel.go) are
  not upstream: they fill a heightfield straight from voxel columns.
- Upstream quirks are kept on purpose so results match: e.g. the
  never-taken `!getPortalPoints(...)` checks in the Dijkstra searches, and
  raycast stopping once its path buffer is full.

`NavMeshQuery` keeps node pools between calls and is not safe for concurrent
use; create one per goroutine. A `NavMesh` can be shared by queries as long
as no goroutine adds or removes tiles at the same time.

Crowd (`nav/crowd`):

- `dtCrowd::getAgent`/`getEditableAgent` are one `Agent(idx)`; agent fields
  are exported like upstream's struct. Corners are
  `[MaxCorners]detour.StraightPathPoint` instead of three arrays; an agent
  knows its pool index (`Index()`) instead of pointer arithmetic.
- `getFilter`/`getEditableFilter` are `Filter(i)` (a `*detour.DefaultQueryFilter`,
  upstream's non-virtual `dtQueryFilter`).
- Buffers the crowd reuses every tick stay caller-provided where upstream
  passes them: `PathCorridor.FindCorners(corners)`,
  `ProximityGrid.QueryItems(..., ids)`, `PathQueue.PathResult(ref, path)`,
  `MergeCorridor*(path, npath, visited)` (`len(path)` is maxPath).
  Everything else returns its results (`SampleVelocity*` return the
  velocity and the sample count, `MoveOverOffmeshConnection` the refs and
  end points).
- Constructors replace `init` (`NewCrowd`, `NewPathCorridor`, `NewPathQueue`,
  `NewProximityGrid`, `NewObstacleAvoidanceQuery`,
  `NewObstacleAvoidanceDebugData`, `NewLocalBoundary`).
- Upstream quirks kept: e.g. `RemoveAgent` does not stop an off-mesh
  animation in progress (a re-used slot continues it), corners are not
  cleared when the target is reset, `fixPathStart` puts a 0 ref in the
  corridor.
- obstacle avoidance calls `cosf`/`sinf`; nav/crowd carries a port of
  glibc's (Arm optimized-routines, FMA build) instead of package math
  because they differ by one ulp for some angles (e.g. 2π/31).
- With an even `AdaptiveDivs`, upstream's adaptive sampling counts one
  pattern entry that it never writes (uninitialized stack memory in C++);
  in Go it is zero (an extra sample at the ring center). The defaults and
  RecastDemo presets use odd values (5, 7).

A `Crowd` is not safe for concurrent use.

## What is ported

| upstream | Go |
| --- | --- |
| Recast.cpp, RecastRasterization.cpp, RecastFilter.cpp, RecastArea.cpp | recast/recast.go, rasterization.go, filter.go, area.go |
| RecastRegion.cpp (watershed, monotone, layers) | recast/region.go |
| RecastContour.cpp, RecastMesh.cpp, RecastMeshDetail.cpp | recast/contour.go, mesh.go, detail.go |
| DetourCommon, DetourMath, DetourStatus | detour/common.go |
| DetourNode | detour/node.go |
| DetourNavMesh (tiled, add/remove tile, off-mesh links, tile state) | detour/navmesh.go |
| DetourNavMeshBuilder (dtCreateNavMeshData, BV tree) | detour/builder.go |
| DetourNavMeshQuery (all queries incl. sliced and any-angle findPath) | detour/query.go |
| DetourCrowd | crowd/crowd.go |
| DetourPathCorridor, DetourLocalBoundary, DetourPathQueue | crowd/pathcorridor.go, localboundary.go, pathqueue.go |
| DetourObstacleAvoidance (grid and adaptive sampling, debug data) | crowd/obstacleavoidance.go (+ mathf.go: glibc cosf/sinf) |
| DetourProximityGrid | crowd/proximitygrid.go |

## Not ported yet

- **DetourTileCache** (compressed layer cache, temporary obstacles).
  Planned as `nav/tilecache`. It also needs
  **RecastLayers.cpp** (`rcBuildHeightfieldLayers`), which is not ported.
- Tile data binary format (`dtNavMeshHeaderSwapEndian`, `dtNavMeshDataSwapEndian`),
  `DT_POLYREF64`, `rcContext`, DebugUtils (debug draw, dumps).

## Verification

`nav/testdata/gen/harness.cpp` builds the upstream C++ library at the pinned
commit and writes JSON goldens to `nav/testdata/*.json` for 9 scenarios:
`dungeon.obj` (watershed, monotone, layers), `nav_test.obj` (solo and 48-cell
tiles) and a 96×96 voxel test terrain (`voxel.txt`: plateau, stairs, ravine,
bridge, building) built from triangles and straight from voxel spans (solo,
32-cell tiles with watershed and monotone).

For every tile the tests compare each Recast stage (span counts, region and
distance hashes, contours, poly mesh, detail mesh including vertex floats)
and the Detour tile data size. Each scenario then runs 24 query pairs (72 in
tiled scenarios: before removing the middle tile, after removing it and
after re-adding it), with two off-mesh connections per tile: findNearestPoly,
findPath, findStraightPath (plain and all crossings), raycast (plain and
with costs), moveAlongSurface, getPolyHeight, findDistanceToWall,
findPolysAroundCircle/Shape, getPathFromDijkstraSearch,
findLocalNeighbourhood, getPolyWallSegments, queryPolygons,
closestPointOnPoly(Boundary), sliced findPath (plain and any-angle) and
findRandomPoint(AroundCircle).

Integer results (refs, paths, statuses, counts) must match exactly; floats
are allowed 1e-3 so other architectures (where Go may fuse multiply-adds)
still pass. On amd64 all 36,351 compared query floats are bit-exact.

**Crowd.** The harness also runs four scripted crowd simulations, each on
a fresh copy of a golden navmesh, for 300 ticks of `dt = 0.05`, and records
after every tick the state of every active agent: state, target state,
partial flag, corridor length and end polys, target ref, corners (points,
flags, polys), neighbours, desired speed, position, velocity, desired and
avoidance velocity, corridor target, plus the crowd's velocity sample
count. The script (agent adds with their params, move requests with the
target refs, removals, tile removal...) is stored with the frames and
replayed by `TestCrowdGoldens`:

| golden | navmesh | what happens |
| --- | --- | --- |
| crowd_dungeon | dungeon_solo_watershed | 24 agents crossing; 4 avoidance qualities (RecastDemo low/medium/good/high), mixed update flags, radii and speeds; an unreachable target (partial path); retargets at tick 60; a velocity request; two corridor/target polys disabled (flags 0) at 120 and enabled at 180; 2 agents removed at 150 and 3 added at 170; a reset and a parameter change |
| crowd_navtest_tiles | navtest_tiled_watershed | 24 agents crossing a tiled mesh; the middle tile is removed at tick 50 (agents snap or become invalid, paths replan) and re-added at 110; an unreachable target; retargets; remove/add |
| crowd_voxel | voxel_spans_tiled_watershed | 20 smaller agents (two heights) on plateau/stairs/bridge; all targets change every 75 ticks; a tile removed at 200 and re-added at 230 |
| crowd_dense | navtest_solo_watershed | two groups of 20 agents in 5×4 blocks swap places through each other |

Agents also cross the golden off-mesh connections (off-mesh state and
animation). `TestObstacleAvoidanceGoldens` checks 64 random obstacle sets
(circles, touching and normal segments, vmax 0) with grid and adaptive
sampling (1..31 divs, 1..4 rings, depth 1..5), including every debug
sample of the first 8 cases.

On amd64 all of it is bit-exact: 702,381 agent floats over 32,490 agent
states, and 3,499 avoidance floats. The tolerance of 1e-3 applies here too,
but a crowd is chaotic: on an architecture where Go fuses multiply-adds,
small differences can grow over the ticks.

```sh
go test ./nav/...             # unit tests + goldens
go test -run xxx -bench . ./nav/recast ./nav/detour ./nav/crowd
```

### Regenerating the goldens

```sh
git clone https://github.com/recastnavigation/recastnavigation /tmp/recast-src
git -C /tmp/recast-src checkout 9f4ce64458dfae86e1239c525ddc219c4e9e06f1
nav/testdata/gen/gen.sh /tmp/recast-src         # rewrites nav/testdata/*.json
nav/testdata/gen/gen.sh /tmp/recast-src bench   # C++ timings only, testdata untouched
go run ./nav/testdata/gen/voxelgen nav/testdata   # only to change the voxel terrain (then regenerate)
```

`gen.sh` compiles the harness and the upstream sources (Recast, Detour,
DetourCrowd) with `g++ -O2 -std=c++11` (no cmake). Regenerating with the
same commit gives byte-identical files; the crowd goldens are written as
`crowd_*.json.gz` (`gzip -n`). They were generated with glibc 2.39 on a
CPU with FMA: glibc then uses its FMA build of `cosf`/`sinf`, which
nav/crowd reproduces. (On an x86-64 CPU without FMA glibc picks another
build whose results can differ in the last bit for some angles.)

### Benchmarks

AMD Ryzen 9 7900X (WSL2, amd64), Go 1.26, `-count 3` medians; C++ is the
harness built by `gen.sh … bench` (g++ -O2). The C++ tile build also writes
its JSON dump (to /dev/null), so it is slightly pessimistic.

| | Go | C++ |
| --- | --- | --- |
| build dungeon.obj, one solo tile (whole pipeline) | 15.4 ms | 11.3 ms |
| build one nav_test.obj tile (48×48 cells) | 0.64 ms | 0.40 ms |
| build one voxel tile from spans (32×32 cells) | 0.26 ms | 0.18 ms |
| findPath, dungeon (avg of 24 pairs) | 1.7 µs | 1.6 µs |
| findPath, nav_test tiled | 5.0 µs | 4.3 µs |
| findPath, voxel tiled | 0.72 µs | 0.54 µs |
| Crowd.Update, dungeon, 25 agents (avg of the first 200 ticks) | 83 µs | 62 µs |
| Crowd.Update, 100 agents | 0.60 ms | 0.46 ms |
| Crowd.Update, 250 agents | 1.96 ms | 1.52 ms |

Other Go numbers: findStraightPath 1.4 µs, findNearestPoly 0.40 µs,
raycast 0.31 µs, moveAlongSurface 0.97 µs, CreateNavMeshData (dungeon)
37 µs, RemoveTile+AddTile of a nav_test tile 4.5 µs (no allocations).

The crowd benchmark (`BenchmarkCrowdUpdate` in nav/crowd, `crowdBench` in
the harness) puts n agents with all update flags and the default avoidance
configuration on dungeon poly centers, sends each to another poly center
and averages the first 200 updates of fresh crowds. About half of the
time is velocity sampling (obstacle avoidance), a fifth the neighbour
grid. Go allocates ~7 small buffers per agent and tick (results of the
detour queries), ~80 KB per tick with 250 agents.
