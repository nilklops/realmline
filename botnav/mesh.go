// Package botnav builds Recast/Detour navmeshes (ryoiki/nav) of a
// mapdata.Map for the dev bots and answers their path queries.
//
// The navmesh is built from the same data the sim moves bodies over: one
// voxel column per Cs×Cs cell of the heightmap (its top is
// World.HeightAt at the column centre, walkable when the mask cell is
// Playable and the sim's slope rule, sim.TooSteep, allows it) plus every
// box (map props: bridge decks, railings, rocks; extra boxes: buildings,
// whose tops are never walkable, except PvE floor slabs, mapdata.IsFloorID). The agent is the sim's body (radius,
// height, step-up), so railings, narrow decks and building walls come out
// as the sim sees them. Water is ordinary ground, as in the sim.
//
// Bot code never runs in sim or the Wasm client: nothing under sim/ or
// wasm/ may import this package or ryoiki/nav.
//
// Sharing: For returns one Mesh per map and clearance radius for the
// whole process, so 100 in-process bots build the navmesh once. A Mesh
// hands out immutable Versions, one per set of extra boxes (the buildings
// a bot knows of): a Version is a complete detour.NavMesh that is never
// changed after it is built, so any number of goroutines may query it
// (each with its own Query). A new box set rebuilds only the tiles its
// boxes touch (built tiles are cached by tile and box subset) and links
// copies of the tiles into a fresh NavMesh (copy-on-write); bots still on
// an older Version keep using it until they switch.
package botnav

import (
	"encoding/binary"
	"fmt"
	"hash/fnv"
	"math"
	"math/bits"
	"runtime"
	"sync"
	"time"

	"ryoiki/mapdata"
	"ryoiki/nav/detour"
	"ryoiki/nav/recast"
	"ryoiki/sim"
)

// Config holds the voxel and tile sizes.
type Config struct {
	Cs, Ch    float32 // voxel width and height (m)
	TileCells int     // tile side in voxels
}

// DefaultConfig: 0.25 m columns keep 0.3 m railings and a 0.35 m body
// radius (2 voxels of erosion = 0.5 m) while the whole 250 m map builds in
// well under a second on 8 cores; 0.1 m layers resolve the 0.4 m step-up
// (4 layers). 64-voxel (16 m) tiles: a building touches 1–4 tiles.
var DefaultConfig = Config{Cs: 0.25, Ch: 0.1, TileCells: 64}

// BuildStats are counters of the tile builds of a Mesh.
type BuildStats struct {
	Tiles    int           // tiles built (base and box variants)
	TileTime time.Duration // summed tile build time (CPU, all goroutines)
	Versions int           // versions linked
	LinkTime time.Duration // time linking versions (clone + AddTile)
	BaseWall time.Duration // wall time of the first (base) version
}

// Mesh is the navmesh source of one map for one clearance radius.
type Mesh struct {
	mp     *mapdata.Map
	cfg    Config
	radius float32 // clearance (≥ the sim body radius)

	walkH, walkC, walkR, border int
	bmin                        [3]float32 // world bounds of the voxel grid
	bmaxY                       float32
	tw, th                      int // tiles
	tileM                       float32
	maxPolys                    int
	props                       []sim.Box

	mu       sync.Mutex
	tiles    map[tileKey]*tileEntry
	versions map[uint64]*Version
	lru      []uint64
	stats    BuildStats
}

type tileKey struct {
	x, y int
	h    uint64 // hash of the extra boxes touching the tile (0: none)
}

type tileEntry struct {
	data *detour.TileData // nil: no walkable polys
	err  error
}

// maxVersions is how many versions a Mesh keeps for reuse.
const maxVersions = 8

// maxTileCache bounds the cached box-variant tiles (base tiles stay).
const maxTileCache = 4096

var (
	regMu sync.Mutex
	reg   = map[regKey]*Mesh{}
)

type regKey struct {
	mp *mapdata.Map
	r  int32 // clearance radius in mm
}

// For returns the process-wide Mesh of mp for a body with the given
// clearance radius (0 or less: the sim body radius). Meshes are built
// lazily by the first Version call.
func For(mp *mapdata.Map, clearance float64) *Mesh {
	p := mp.Params()
	r := float64(p.Radius)
	if clearance > r {
		r = clearance
	}
	k := regKey{mp, int32(math.Round(r * 1000))}
	regMu.Lock()
	defer regMu.Unlock()
	if m := reg[k]; m != nil {
		return m
	}
	m := NewMesh(mp, float32(r), DefaultConfig)
	reg[k] = m
	return m
}

// NewMesh makes an unshared Mesh (For shares them).
func NewMesh(mp *mapdata.Map, radius float32, cfg Config) *Mesh {
	p := mp.Params()
	w := mp.World
	m := &Mesh{mp: mp, cfg: cfg, radius: radius, tiles: map[tileKey]*tileEntry{}, versions: map[uint64]*Version{}}
	m.walkH = int(math.Ceil(float64(p.Height / cfg.Ch)))
	m.walkC = int(math.Floor(float64(p.StepUp/cfg.Ch) + 1e-4))
	m.walkR = int(math.Ceil(float64(radius/cfg.Cs) - 1e-4))
	m.border = m.walkR + 3
	lo, hi := float32(math.MaxFloat32), float32(-math.MaxFloat32)
	for _, h := range w.H {
		lo, hi = min(lo, h), max(hi, h)
	}
	for _, pr := range mp.Props {
		m.props = append(m.props, sim.Box{Min: pr.Min, Max: pr.Max, ID: pr.ID})
		lo, hi = min(lo, pr.Min[1]), max(hi, pr.Max[1])
	}
	m.bmin = [3]float32{0, lo - 1, 0}
	m.bmaxY = hi + 64
	cells := int(math.Ceil(float64(w.Size/cfg.Cs) - 1e-4))
	m.tw = (cells + cfg.TileCells - 1) / cfg.TileCells
	m.th = m.tw
	m.tileM = float32(cfg.TileCells) * cfg.Cs
	// a polygon reference packs the salt (at least 10 bits), the tile and
	// the polygon index into 32 bits: a big map's many tiles (M8: 640 m and
	// 800 m maps have 1600 and 2500) leave fewer bits for the polygons of a
	// tile (1024 at 800 m; a 16 m tile has far fewer)
	tileBits := bits.Len(uint(m.tw*m.th - 1))
	m.maxPolys = 1 << min(12, 22-tileBits)
	return m
}

// Radius is the clearance radius the mesh was eroded with.
func (m *Mesh) Radius() float32 { return m.radius }

// Stats returns the build counters.
func (m *Mesh) Stats() BuildStats {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stats
}

// Version is an immutable navmesh for one set of extra boxes. Query it
// through NewQuery (one Query per goroutine).
type Version struct {
	mesh  *Mesh
	key   uint64
	nav   *detour.NavMesh
	extra []sim.Box
}

// inBox reports whether a body standing at p (feet) would be inside a prop
// or extra box (a goal in a building or a rock: not reachable even when
// the navmesh passes close by).
func (v *Version) inBox(p [3]float64) bool {
	x, y, z := float32(p[0]), float32(p[1]), float32(p[2])
	prm := v.mesh.mp.Params()
	for _, src := range [][]sim.Box{v.mesh.props, v.extra} {
		for i := range src {
			b := &src[i]
			if x > b.Min[0] && x < b.Max[0] && z > b.Min[2] && z < b.Max[2] && b.Min[1] < y+prm.Height && b.Max[1] > y+prm.StepUp {
				return true
			}
		}
	}
	return false
}

// Mesh returns the Mesh the version belongs to.
func (v *Version) Mesh() *Mesh { return v.mesh }

// Key identifies the box set of the version.
func (v *Version) Key() uint64 { return v.key }

// NavMesh is the version's navmesh (read only).
func (v *Version) NavMesh() *detour.NavMesh { return v.nav }

// BoxKey is the Version key of a set of extra boxes (order matters: pass
// them in the server's order, by ID).
func BoxKey(extra []sim.Box) uint64 {
	if len(extra) == 0 {
		return 0
	}
	h := fnv.New64a()
	var b [28]byte
	for _, x := range extra {
		for k := 0; k < 3; k++ {
			binary.LittleEndian.PutUint32(b[k*4:], math.Float32bits(x.Min[k]))
			binary.LittleEndian.PutUint32(b[12+k*4:], math.Float32bits(x.Max[k]))
		}
		binary.LittleEndian.PutUint32(b[24:], x.ID)
		h.Write(b[:])
	}
	s := h.Sum64()
	if s == 0 {
		s = 1
	}
	return s
}

// Version returns the navmesh with extra boxes (buildings: solid, tops
// not walkable) besides the map props, building the tiles they touch if
// needed. Safe for concurrent use; concurrent callers wait for a build in
// progress.
func (m *Mesh) Version(extra []sim.Box) (*Version, error) {
	key := BoxKey(extra)
	m.mu.Lock()
	defer m.mu.Unlock()
	if v := m.versions[key]; v != nil {
		m.touch(key)
		return v, nil
	}
	t0 := time.Now()
	first := len(m.versions) == 0 && m.stats.Versions == 0
	// tile keys and the boxes per tile
	type job struct {
		k     tileKey
		boxes []sim.Box
	}
	keys := make([]tileKey, 0, m.tw*m.th)
	var todo []job
	for ty := 0; ty < m.th; ty++ {
		for tx := 0; tx < m.tw; tx++ {
			mn, mx := m.tileBoundsXZ(tx, ty)
			var sub []sim.Box
			for _, b := range extra {
				if b.Min[0] < mx[0] && b.Max[0] > mn[0] && b.Min[2] < mx[1] && b.Max[2] > mn[1] {
					sub = append(sub, b)
				}
			}
			k := tileKey{tx, ty, BoxKey(sub)}
			keys = append(keys, k)
			if m.tiles[k] == nil {
				todo = append(todo, job{k, sub})
			}
		}
	}
	if len(todo) > 0 {
		if n := len(m.tiles) + len(todo); n > maxTileCache+m.tw*m.th {
			for k := range m.tiles {
				if k.h != 0 {
					delete(m.tiles, k)
				}
			}
		}
		res := make([]*tileEntry, len(todo))
		durs := make([]time.Duration, len(todo))
		workers := min(runtime.GOMAXPROCS(0), len(todo))
		var wg sync.WaitGroup
		next := make(chan int, len(todo))
		for i := range todo {
			next <- i
		}
		close(next)
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range next {
					s := time.Now()
					d, err := m.buildTile(todo[i].k.x, todo[i].k.y, todo[i].boxes)
					durs[i] = time.Since(s)
					res[i] = &tileEntry{d, err}
				}
			}()
		}
		wg.Wait()
		for i, j := range todo {
			m.tiles[j.k] = res[i]
			m.stats.Tiles++
			m.stats.TileTime += durs[i]
		}
	}
	tl := time.Now()
	nm, err := detour.NewNavMesh(&detour.NavMeshParams{
		Orig: m.bmin, TileWidth: m.tileM, TileHeight: m.tileM,
		MaxTiles: m.tw * m.th, MaxPolys: m.maxPolys,
	})
	if err != nil {
		return nil, err
	}
	for _, k := range keys {
		e := m.tiles[k]
		if e.err != nil {
			return nil, fmt.Errorf("botnav: tile %d,%d: %w", k.x, k.y, e.err)
		}
		if e.data == nil {
			continue
		}
		if _, err := nm.AddTile(cloneTile(e.data), 0, 0); err != nil {
			return nil, fmt.Errorf("botnav: add tile %d,%d: %w", k.x, k.y, err)
		}
	}
	v := &Version{mesh: m, key: key, nav: nm, extra: append([]sim.Box(nil), extra...)}
	m.stats.Versions++
	m.stats.LinkTime += time.Since(tl)
	if first {
		m.stats.BaseWall = time.Since(t0)
	}
	m.versions[key] = v
	m.touch(key)
	for len(m.lru) > maxVersions {
		delete(m.versions, m.lru[0])
		m.lru = m.lru[1:]
	}
	return v, nil
}

func (m *Mesh) touch(key uint64) {
	for i, k := range m.lru {
		if k == key {
			m.lru = append(m.lru[:i], m.lru[i+1:]...)
			break
		}
	}
	m.lru = append(m.lru, key)
}

// cloneTile copies what AddTile writes (polys, links) and shares the rest.
func cloneTile(d *detour.TileData) *detour.TileData {
	c := *d
	c.Polys = append([]detour.Poly(nil), d.Polys...)
	c.Links = nil
	return &c
}

// tileBoundsXZ is the area (min x, z; max x, z) whose boxes affect tile
// (tx, ty): the tile plus its border.
func (m *Mesh) tileBoundsXZ(tx, ty int) (mn, mx [2]float32) {
	b := float32(m.border) * m.cfg.Cs
	x0, z0 := m.bmin[0]+float32(tx)*m.tileM, m.bmin[2]+float32(ty)*m.tileM
	return [2]float32{x0 - b, z0 - b}, [2]float32{x0 + m.tileM + b, z0 + m.tileM + b}
}

// Recast parameters that are not agent sizes.
const (
	minRegionArea   = 8  // voxels²: drop specks smaller than 0.5 m²
	mergeRegionArea = 20 // voxels²
	maxEdgeLen      = 40 // voxels (10 m)
	maxSimplErr     = 0.6
	vertsPerPoly    = 6
	detailSample    = 6 // × Cs
	detailMaxErr    = 1 // × Ch
)

// buildTile runs the Recast pipeline for tile (tx, ty) with the map's
// columns and props plus extra (non-walkable tops).
func (m *Mesh) buildTile(tx, ty int, extra []sim.Box) (*detour.TileData, error) {
	cs, ch := m.cfg.Cs, m.cfg.Ch
	w := m.cfg.TileCells + 2*m.border
	bmin := [3]float32{
		m.bmin[0] + float32(tx)*m.tileM - float32(m.border)*cs,
		m.bmin[1],
		m.bmin[2] + float32(ty)*m.tileM - float32(m.border)*cs,
	}
	bmax := [3]float32{bmin[0] + float32(w)*cs, m.bmaxY, bmin[2] + float32(w)*cs}
	hf := recast.NewHeightfield(w, w, bmin, bmax, cs, ch)
	mp, world, p := m.mp, m.mp.World, m.mp.Params()

	type sbox struct {
		b    sim.Box
		area uint8
	}
	var boxes []sbox
	for si, src := range [][]sim.Box{m.props, extra} {
		a := recast.WalkableArea
		if si == 1 {
			a = recast.NullArea
		}
		for _, b := range src {
			if b.Min[0] < bmax[0] && b.Max[0] > bmin[0] && b.Min[2] < bmax[2] && b.Max[2] > bmin[2] {
				ba := a
				if si == 1 && mapdata.IsFloorID(b.ID) {
					ba = recast.WalkableArea // a PvE floor slab: walked on like a deck
				}
				boxes = append(boxes, sbox{b, ba})
			}
		}
	}
	ylo, yhi := m.bmin[1], m.bmaxY
	cellY := func(y float32, up bool) uint16 {
		y = max(ylo, min(yhi, y))
		f := float64((y - ylo) / ch)
		if up {
			f = math.Ceil(f - 1e-4)
		} else {
			f = math.Floor(f + 1e-4)
		}
		return uint16(min(f, recast.SpanMaxHeight))
	}
	for iz := 0; iz < w; iz++ {
		z0 := bmin[2] + float32(iz)*cs
		cz := z0 + cs/2
		if cz < 0 || cz > world.Size {
			continue
		}
		for ix := 0; ix < w; ix++ {
			x0 := bmin[0] + float32(ix)*cs
			cx := x0 + cs/2
			if cx < 0 || cx > world.Size {
				continue
			}
			gy := world.HeightAt(cx, cz)
			area := recast.NullArea
			if i, j := mp.GridOf(float64(cx), float64(cz)); mp.Masks.Playable.Has(i, j) && !sim.TooSteep(world, p, cx, cz) {
				area = recast.WalkableArea
			}
			top := max(cellY(gy, true), 1)
			hf.AddSpan(ix, iz, 0, top, area, m.walkC)
			for _, sb := range boxes {
				b := &sb.b
				if b.Min[0] < x0+cs && b.Max[0] > x0 && b.Min[2] < z0+cs && b.Max[2] > z0 {
					lo, hi := cellY(b.Min[1], false), cellY(b.Max[1], true)
					if hi > lo {
						hf.AddSpan(ix, iz, lo, hi, sb.area, m.walkC)
					}
				}
			}
		}
	}
	recast.FilterLowHangingWalkableObstacles(m.walkC, hf)
	recast.FilterLedgeSpans(m.walkH, m.walkC, hf)
	recast.FilterWalkableLowHeightSpans(m.walkH, hf)
	chf, err := recast.BuildCompactHeightfield(m.walkH, m.walkC, hf)
	if err != nil {
		return nil, err
	}
	recast.ErodeWalkableArea(m.walkR, chf)
	recast.BuildDistanceField(chf)
	if err := recast.BuildRegions(chf, m.border, minRegionArea, mergeRegionArea); err != nil {
		return nil, err
	}
	cset, err := recast.BuildContours(chf, maxSimplErr, maxEdgeLen, recast.ContourTessWallEdges)
	if err != nil {
		return nil, err
	}
	pm, err := recast.BuildPolyMesh(cset, vertsPerPoly)
	if err != nil {
		return nil, err
	}
	if pm.NPolys == 0 {
		return nil, nil
	}
	if pm.NPolys > m.maxPolys {
		return nil, fmt.Errorf("%d polys (max %d)", pm.NPolys, m.maxPolys)
	}
	dm, err := recast.BuildPolyMeshDetail(pm, chf, detailSample*cs, detailMaxErr*ch)
	if err != nil {
		return nil, err
	}
	flags := make([]uint16, pm.NPolys)
	for i := range flags {
		if pm.Areas[i] != recast.NullArea {
			flags[i] = 1
		}
	}
	return detour.CreateNavMeshData(&detour.NavMeshCreateParams{
		Verts: pm.Verts, VertCount: pm.NVerts,
		Polys: pm.Polys, PolyFlags: flags, PolyAreas: pm.Areas, PolyCount: pm.NPolys, Nvp: pm.Nvp,
		DetailMeshes: dm.Meshes, DetailVerts: dm.Verts, DetailVertsCount: dm.NVerts,
		DetailTris: dm.Tris, DetailTriCount: dm.NTris,
		WalkableHeight: p.Height, WalkableRadius: m.radius, WalkableClimb: p.StepUp,
		TileX: tx, TileY: ty,
		Bmin: pm.Bmin, Bmax: pm.Bmax, Cs: cs, Ch: ch, BuildBvTree: true,
	})
}
