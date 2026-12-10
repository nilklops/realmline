// Package golden loads the C++ goldens in nav/testdata and rebuilds the same
// navmesh tiles with the Go port, for the comparison tests.
package golden

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"ryoiki/nav/detour"
	"ryoiki/nav/recast"
)

// F32 is a float32 that decodes JSON null as NaN.
type F32 float32

func (f *F32) UnmarshalJSON(b []byte) error {
	if string(b) == "null" {
		*f = F32(math.NaN())
		return nil
	}
	v, err := strconv.ParseFloat(string(b), 32)
	if err != nil {
		return err
	}
	*f = F32(v)
	return nil
}

// Floats converts to []float32.
func Floats(a []F32) []float32 {
	out := make([]float32, len(a))
	for i, v := range a {
		out[i] = float32(v)
	}
	return out
}

type Config struct {
	Cs, Ch                 F32
	WalkableSlopeAngle     F32
	WalkableHeight         int
	WalkableClimb          int
	WalkableRadius         int
	MaxEdgeLen             int
	MaxSimplificationError F32
	MinRegionArea          int
	MergeRegionArea        int
	MaxVertsPerPoly        int
	DetailSampleDist       F32
	DetailSampleMaxError   F32
	TileSize               int
	BorderSize             int
}

type PMesh struct {
	NVerts, NPolys, Nvp int
	Verts, Polys, Regs  []int
	Areas               []int
}

type DMesh struct {
	NMeshes, NVerts, NTris int
	Meshes                 []uint32
	Tris                   []int
	Verts                  []F32
}

type Tile struct {
	Tx, Ty, Width, Height int
	Bmin, Bmax            []F32
	RawSpans              int
	FilteredSpans         int
	ChfSpans              int
	WalkableAfterErode    int
	MaxDistance           int
	MaxRegions            int
	RegHash, DistHash     uint32
	NConts                int
	ContVerts, ContRVerts int
	ContHash              uint32
	PMesh                 PMesh
	DMesh                 DMesh
	NavDataSize           int
}

type Query struct {
	A, B              []F32
	NearestStatus     []uint32
	StartRef          uint32
	EndRef            uint32
	StartPos          []F32
	EndPos            []F32
	PathStatus        uint32
	Path              []uint32
	StraightStatus    uint32
	Straight          []F32
	StraightFlags     []int
	StraightRefs      []uint32
	StraightAllStatus uint32
	StraightAll       []F32
	RayStatus         uint32
	RayT              F32
	RayNormal         []F32
	RayPath           []uint32
	MoveStatus        uint32
	MovePos           []F32
	MoveVisited       []uint32
	HeightStatus      uint32
	Height            F32
	WallStatus        uint32
	WallDist          F32
	WallPos           []F32
	WallNormal        []F32

	CircleStatus    uint32
	CircleRefs      []uint32
	CircleParents   []uint32
	CircleCosts     []F32
	DijkstraStatus  uint32
	DijkstraPath    []uint32
	ShapeStatus     uint32
	ShapeRefs       []uint32
	ShapeCosts      []F32
	LocalStatus     uint32
	LocalRefs       []uint32
	LocalParents    []uint32
	SegStatus       uint32
	SegVerts        []F32
	SegRefs         []uint32
	QpStatus        uint32
	QpRefs          []uint32
	CppStatus       uint32
	CppOver         int
	CppPos          []F32
	CpbStatus       uint32
	CpbPos          []F32
	SlicedStatus    uint32
	SlicedIters     int
	SlicedPath      []uint32
	SlicedAnyStatus uint32
	SlicedAnyIters  int
	SlicedAnyPath   []uint32
	RayCostStatus   uint32
	RayCostT        F32
	RayCost         F32
	RayCostEdge     int
	RandStatus      uint32
	RandRef         uint32
	RandPos         []F32
	RandCStatus     uint32
	RandCRef        uint32
	RandCPos        []F32
}

type Scenario struct {
	Name           string
	Input          string
	Kind           int // 0 obj, 1 voxel spans, 2 voxel triangles
	Partition      int // 0 watershed, 1 monotone, 2 layers
	Agent          []F32
	Bmin, Bmax     []F32
	Config         Config
	Tiles          []Tile
	Queries        []Query
	RemovedTile    []int
	QueriesRemoved []Query
	ReaddedTileRef uint32
	QueriesReadded []Query
}

// Names lists all golden scenarios.
var Names = []string{
	"dungeon_solo_watershed",
	"dungeon_solo_monotone",
	"dungeon_solo_layers",
	"navtest_solo_watershed",
	"navtest_tiled_watershed",
	"voxel_tris_solo_watershed",
	"voxel_spans_solo_watershed",
	"voxel_spans_tiled_watershed",
	"voxel_spans_tiled_monotone",
}

// Dir returns the nav/testdata directory.
func Dir() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "testdata")
}

// Load reads a golden scenario.
func Load(name string) (*Scenario, error) {
	b, err := os.ReadFile(filepath.Join(Dir(), name+".json"))
	if err != nil {
		return nil, err
	}
	var s Scenario
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return &s, nil
}

// Mesh is triangle input.
type Mesh struct {
	Verts []float32
	Tris  []int32
}

// VoxelSpan is a solid voxel run in a column.
type VoxelSpan struct{ X, Z, Y0, Y1 int }

// Voxels is the voxel test terrain.
type Voxels struct {
	W, D         int
	Size, Height float32
	Spans        []VoxelSpan
}

// LoadObj reads a (possibly gzipped) OBJ file like the harness does.
func LoadObj(path string) (*Mesh, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var r io.Reader = f
	if strings.HasSuffix(path, ".gz") {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return nil, err
		}
		defer gz.Close()
		r = gz
	}
	m := &Mesh{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1<<16), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "v ") {
			fs := strings.Fields(line[2:])
			if len(fs) < 3 {
				continue
			}
			var v [3]float32
			for i := 0; i < 3; i++ {
				x, err := strconv.ParseFloat(fs[i], 32)
				if err != nil {
					return nil, err
				}
				v[i] = float32(x)
			}
			m.Verts = append(m.Verts, v[:]...)
		} else if strings.HasPrefix(line, "f ") {
			var face []int32
			for _, tok := range strings.Fields(line[2:]) {
				if i := strings.IndexByte(tok, '/'); i >= 0 {
					tok = tok[:i]
				}
				vi, err := strconv.Atoi(tok)
				if err != nil {
					return nil, err
				}
				if vi < 0 {
					vi = len(m.Verts)/3 + vi
				} else {
					vi--
				}
				face = append(face, int32(vi))
			}
			for i := 2; i < len(face); i++ {
				m.Tris = append(m.Tris, face[0], face[i-1], face[i])
			}
		}
	}
	return m, sc.Err()
}

// LoadVoxels reads voxel.txt.
func LoadVoxels(path string) (*Voxels, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	fs := strings.Fields(string(b))
	if len(fs) < 5 || fs[0] != "voxels" {
		return nil, fmt.Errorf("bad voxel file")
	}
	v := &Voxels{}
	v.W, _ = strconv.Atoi(fs[1])
	v.D, _ = strconv.Atoi(fs[2])
	s, _ := strconv.ParseFloat(fs[3], 32)
	h, _ := strconv.ParseFloat(fs[4], 32)
	v.Size, v.Height = float32(s), float32(h)
	for i := 5; i+3 < len(fs); i += 4 {
		var a [4]int
		for k := 0; k < 4; k++ {
			a[k], _ = strconv.Atoi(fs[i+k])
		}
		v.Spans = append(v.Spans, VoxelSpan{a[0], a[1], a[2], a[3]})
	}
	return v, nil
}

// VoxelTriangles turns voxel spans into triangles exactly like the harness.
func VoxelTriangles(v *Voxels) *Mesh {
	m := &Mesh{}
	for _, s := range v.Spans {
		x0, x1 := float32(s.X)*v.Size, float32(s.X+1)*v.Size
		z0, z1 := float32(s.Z)*v.Size, float32(s.Z+1)*v.Size
		y0, y1 := float32(s.Y0)*v.Height, float32(s.Y1)*v.Height
		quads := [6][4][3]float32{
			{{x0, y1, z0}, {x0, y1, z1}, {x1, y1, z1}, {x1, y1, z0}},
			{{x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}, {x0, y0, z1}},
			{{x0, y0, z0}, {x0, y1, z0}, {x1, y1, z0}, {x1, y0, z0}},
			{{x1, y0, z1}, {x1, y1, z1}, {x0, y1, z1}, {x0, y0, z1}},
			{{x0, y0, z1}, {x0, y1, z1}, {x0, y1, z0}, {x0, y0, z0}},
			{{x1, y0, z0}, {x1, y1, z0}, {x1, y1, z1}, {x1, y0, z1}},
		}
		for q := 0; q < 6; q++ {
			if q == 1 && s.Y0 == 0 {
				continue
			}
			base := int32(len(m.Verts) / 3)
			for k := 0; k < 4; k++ {
				m.Verts = append(m.Verts, quads[q][k][:]...)
			}
			m.Tris = append(m.Tris, base, base+1, base+2, base, base+2, base+3)
		}
	}
	return m
}

// Input is the loaded geometry of a scenario.
type Input struct {
	Mesh   *Mesh
	Voxels *Voxels
	Bmin   [3]float32
	Bmax   [3]float32
}

// LoadInput loads the scenario input and computes its bounds like the harness.
func LoadInput(s *Scenario) (*Input, error) {
	in := &Input{}
	path := filepath.Join(Dir(), s.Input)
	switch s.Kind {
	case 0:
		m, err := LoadObj(path + ".gz")
		if err != nil {
			return nil, err
		}
		in.Mesh = m
		in.Bmin, in.Bmax = recast.CalcBounds(m.Verts)
	case 1, 2:
		v, err := LoadVoxels(path)
		if err != nil {
			return nil, err
		}
		in.Voxels = v
		if s.Kind == 2 {
			in.Mesh = VoxelTriangles(v)
			in.Bmin, in.Bmax = recast.CalcBounds(in.Mesh.Verts)
		} else {
			maxY := 0
			for _, sp := range v.Spans {
				if sp.Y1 > maxY {
					maxY = sp.Y1
				}
			}
			in.Bmax = [3]float32{float32(v.W) * v.Size, float32(maxY) * v.Height, float32(v.D) * v.Size}
		}
	}
	return in, nil
}

// RecastConfig converts the golden config.
func (s *Scenario) RecastConfig() recast.Config {
	c := s.Config
	return recast.Config{
		Cs:                     float32(c.Cs),
		Ch:                     float32(c.Ch),
		WalkableSlopeAngle:     float32(c.WalkableSlopeAngle),
		WalkableHeight:         c.WalkableHeight,
		WalkableClimb:          c.WalkableClimb,
		WalkableRadius:         c.WalkableRadius,
		MaxEdgeLen:             c.MaxEdgeLen,
		MaxSimplificationError: float32(c.MaxSimplificationError),
		MinRegionArea:          c.MinRegionArea,
		MergeRegionArea:        c.MergeRegionArea,
		MaxVertsPerPoly:        c.MaxVertsPerPoly,
		DetailSampleDist:       float32(c.DetailSampleDist),
		DetailSampleMaxError:   float32(c.DetailSampleMaxError),
		TileSize:               c.TileSize,
		BorderSize:             c.BorderSize,
	}
}

// TileResult holds the Go build results of one tile.
type TileResult struct {
	Tx, Ty             int
	Width, Height      int
	Bmin, Bmax         [3]float32
	RawSpans           int
	FilteredSpans      int
	ChfSpans           int
	WalkableAfterErode int
	MaxDistance        int
	MaxRegions         int
	RegHash, DistHash  uint32
	NConts             int
	ContVerts          int
	ContRVerts         int
	ContHash           uint32
	PMesh              *recast.PolyMesh
	DMesh              *recast.PolyMeshDetail
	CHF                *recast.CompactHeightfield
}

// TileGrid returns the tile grid size for a tiled scenario.
func (s *Scenario) TileGrid(in *Input) (tw, th int) {
	cfg := s.RecastConfig()
	gw, gh := recast.CalcGridSize(in.Bmin, in.Bmax, cfg.Cs)
	ts := cfg.TileSize
	return (gw + ts - 1) / ts, (gh + ts - 1) / ts
}

// TileBounds returns the bounds of tile (x, y) before border padding.
func (s *Scenario) TileBounds(in *Input, x, y int) (bmin, bmax [3]float32) {
	cfg := s.RecastConfig()
	tcs := float32(cfg.TileSize) * cfg.Cs
	bmin = [3]float32{in.Bmin[0] + float32(x)*tcs, in.Bmin[1], in.Bmin[2] + float32(y)*tcs}
	bmax = [3]float32{in.Bmin[0] + float32(x+1)*tcs, in.Bmax[1], in.Bmin[2] + float32(y+1)*tcs}
	return
}

func fnv(h, v uint32) uint32 { return (h ^ v) * 16777619 }

// BuildTile runs the Recast pipeline exactly like the harness.
func BuildTile(s *Scenario, in *Input, bmin, bmax [3]float32, tx, ty int) (*TileResult, error) {
	cfg := s.RecastConfig()
	cfg.Bmin = bmin
	cfg.Bmax = bmax
	if cfg.TileSize > 0 {
		cfg.Width = cfg.TileSize + cfg.BorderSize*2
		cfg.Height = cfg.TileSize + cfg.BorderSize*2
		cfg.Bmin[0] -= float32(cfg.BorderSize) * cfg.Cs
		cfg.Bmin[2] -= float32(cfg.BorderSize) * cfg.Cs
		cfg.Bmax[0] += float32(cfg.BorderSize) * cfg.Cs
		cfg.Bmax[2] += float32(cfg.BorderSize) * cfg.Cs
	} else {
		cfg.Width, cfg.Height = recast.CalcGridSize(cfg.Bmin, cfg.Bmax, cfg.Cs)
	}

	r := &TileResult{Tx: tx, Ty: ty, Width: cfg.Width, Height: cfg.Height, Bmin: cfg.Bmin, Bmax: cfg.Bmax}

	hf := recast.NewHeightfield(cfg.Width, cfg.Height, cfg.Bmin, cfg.Bmax, cfg.Cs, cfg.Ch)
	if s.Kind != 1 {
		m := in.Mesh
		areas := make([]uint8, len(m.Tris)/3)
		recast.MarkWalkableTriangles(cfg.WalkableSlopeAngle, m.Verts, m.Tris, areas)
		recast.RasterizeTriangles(m.Verts, m.Tris, areas, hf, cfg.WalkableClimb)
	} else {
		v := in.Voxels
		k := int(v.Height/cfg.Ch + 0.5)
		ox := int(float32(math.Floor(float64((cfg.Bmin[0]-0.0)/cfg.Cs + 0.5))))
		oz := int(float32(math.Floor(float64((cfg.Bmin[2]-0.0)/cfg.Cs + 0.5))))
		for _, sp := range v.Spans {
			x := sp.X - ox
			z := sp.Z - oz
			if x < 0 || z < 0 || x >= cfg.Width || z >= cfg.Height {
				continue
			}
			hf.AddSpan(x, z, uint16(sp.Y0*k), uint16(sp.Y1*k), recast.WalkableArea, cfg.WalkableClimb)
		}
	}
	r.RawSpans = hf.SpanCount()
	recast.FilterLowHangingWalkableObstacles(cfg.WalkableClimb, hf)
	recast.FilterLedgeSpans(cfg.WalkableHeight, cfg.WalkableClimb, hf)
	recast.FilterWalkableLowHeightSpans(cfg.WalkableHeight, hf)
	r.FilteredSpans = hf.SpanCount()

	chf, err := recast.BuildCompactHeightfield(cfg.WalkableHeight, cfg.WalkableClimb, hf)
	if err != nil {
		return nil, err
	}
	r.ChfSpans = chf.SpanCount
	recast.ErodeWalkableArea(cfg.WalkableRadius, chf)
	for _, a := range chf.Areas {
		if a != recast.NullArea {
			r.WalkableAfterErode++
		}
	}

	switch s.Partition {
	case 0:
		recast.BuildDistanceField(chf)
		err = recast.BuildRegions(chf, cfg.BorderSize, cfg.MinRegionArea, cfg.MergeRegionArea)
	case 1:
		err = recast.BuildRegionsMonotone(chf, cfg.BorderSize, cfg.MinRegionArea, cfg.MergeRegionArea)
	default:
		err = recast.BuildLayerRegions(chf, cfg.BorderSize, cfg.MinRegionArea)
	}
	if err != nil {
		return nil, err
	}
	r.MaxDistance = int(chf.MaxDistance)
	r.MaxRegions = int(chf.MaxRegions)
	r.RegHash, r.DistHash = 2166136261, 2166136261
	for i := 0; i < chf.SpanCount; i++ {
		r.RegHash = fnv(r.RegHash, uint32(chf.Spans[i].Reg))
		if chf.Dist != nil {
			r.DistHash = fnv(r.DistHash, uint32(chf.Dist[i]))
		}
	}
	r.CHF = chf

	cset, err := recast.BuildContours(chf, cfg.MaxSimplificationError, cfg.MaxEdgeLen, recast.ContourTessWallEdges)
	if err != nil {
		return nil, err
	}
	r.NConts = len(cset.Conts)
	r.ContHash = 2166136261
	for _, c := range cset.Conts {
		r.ContVerts += c.NVerts
		r.ContRVerts += c.NRVerts
		for _, v := range c.Verts[:c.NVerts*4] {
			r.ContHash = fnv(r.ContHash, uint32(v))
		}
	}

	pm, err := recast.BuildPolyMesh(cset, cfg.MaxVertsPerPoly)
	if err != nil {
		return nil, err
	}
	r.PMesh = pm
	dm, err := recast.BuildPolyMeshDetail(pm, chf, cfg.DetailSampleDist, cfg.DetailSampleMaxError)
	if err != nil {
		return nil, err
	}
	r.DMesh = dm
	return r, nil
}

// NavCreateParams fills Detour create params from a built tile, like the
// harness: polys with the walkable area get flag 1.
func NavCreateParams(s *Scenario, r *TileResult) *detour.NavMeshCreateParams {
	pm, dm := r.PMesh, r.DMesh
	flags := make([]uint16, pm.NPolys)
	for i := 0; i < pm.NPolys; i++ {
		if pm.Areas[i] == recast.WalkableArea {
			flags[i] = 1
		}
	}
	cfg := s.RecastConfig()
	// Two off-mesh connections per tile, as in the harness.
	var om []float32
	if pm.NPolys >= 4 {
		np := pm.NPolys
		om = make([]float32, 12)
		polyCenterWorld(pm, 0, om[0:])
		polyCenterWorld(pm, np/2, om[3:])
		polyCenterWorld(pm, np/3, om[6:])
		polyCenterWorld(pm, 2*np/3, om[9:])
		if cfg.TileSize > 0 {
			om[9] += float32(cfg.TileSize) * cfg.Cs
		}
	}
	rad := float32(s.Agent[1])
	p := &detour.NavMeshCreateParams{
		Verts:            pm.Verts,
		VertCount:        pm.NVerts,
		Polys:            pm.Polys,
		PolyAreas:        pm.Areas,
		PolyFlags:        flags,
		PolyCount:        pm.NPolys,
		Nvp:              pm.Nvp,
		DetailMeshes:     dm.Meshes,
		DetailVerts:      dm.Verts,
		DetailVertsCount: dm.NVerts,
		DetailTris:       dm.Tris,
		DetailTriCount:   dm.NTris,
		WalkableHeight:   float32(s.Agent[0]),
		WalkableRadius:   float32(s.Agent[1]),
		WalkableClimb:    float32(s.Agent[2]),
		TileX:            r.Tx,
		TileY:            r.Ty,
		Bmin:             pm.Bmin,
		Bmax:             pm.Bmax,
		Cs:               cfg.Cs,
		Ch:               cfg.Ch,
		BuildBvTree:      true,
	}
	if om != nil {
		p.OffMeshConVerts = om
		p.OffMeshConRad = []float32{rad, rad}
		p.OffMeshConFlags = []uint16{1, 1}
		p.OffMeshConAreas = []uint8{recast.WalkableArea, recast.WalkableArea}
		p.OffMeshConDir = []uint8{1, 0}
		p.OffMeshConUserID = []uint32{1000 + uint32(r.Tx), 2000 + uint32(r.Ty)}
		p.OffMeshConCount = 2
	}
	return p
}

// polyCenterWorld is the world space center of a poly mesh polygon.
func polyCenterWorld(pm *recast.PolyMesh, p int, c []float32) {
	poly := pm.Polys[p*2*pm.Nvp:]
	c[0], c[1], c[2] = 0, 0, 0
	nv := 0
	for j := 0; j < pm.Nvp; j++ {
		if poly[j] == recast.MeshNullIdx {
			break
		}
		v := pm.Verts[int(poly[j])*3:]
		c[0] += pm.Bmin[0] + float32(v[0])*pm.Cs
		c[1] += pm.Bmin[1] + float32(v[1])*pm.Ch
		c[2] += pm.Bmin[2] + float32(v[2])*pm.Cs
		nv++
	}
	sc := 1.0 / float32(nv)
	c[0] *= sc
	c[1] *= sc
	c[2] *= sc
}

// NavTile is a built tile and its Detour data (Data is nil for empty tiles).
type NavTile struct {
	Result *TileResult
	Data   *detour.TileData
}

// BuildNavMesh builds every tile of a scenario and assembles the navmesh
// exactly like the harness (solo: single tile init; tiled: maxTiles 64,
// maxPolys 4096, tiles added in row order).
func BuildNavMesh(s *Scenario, in *Input) (*detour.NavMesh, []NavTile, error) {
	cfg := s.RecastConfig()
	buildOne := func(bmin, bmax [3]float32, tx, ty int) (NavTile, error) {
		r, err := BuildTile(s, in, bmin, bmax, tx, ty)
		if err != nil {
			return NavTile{}, err
		}
		nt := NavTile{Result: r}
		if r.PMesh.NPolys > 0 && r.PMesh.NVerts > 0 {
			d, err := detour.CreateNavMeshData(NavCreateParams(s, r))
			if err != nil {
				return nt, err
			}
			nt.Data = d
		}
		return nt, nil
	}
	if cfg.TileSize == 0 {
		nt, err := buildOne(in.Bmin, in.Bmax, 0, 0)
		if err != nil {
			return nil, nil, err
		}
		nav, err := detour.NewSoloNavMesh(nt.Data)
		if err != nil {
			return nil, nil, err
		}
		return nav, []NavTile{nt}, nil
	}
	tw, th := s.TileGrid(in)
	nav, err := detour.NewNavMesh(&detour.NavMeshParams{
		Orig:       in.Bmin,
		TileWidth:  float32(cfg.TileSize) * cfg.Cs,
		TileHeight: float32(cfg.TileSize) * cfg.Cs,
		MaxTiles:   64,
		MaxPolys:   4096,
	})
	if err != nil {
		return nil, nil, err
	}
	var tiles []NavTile
	for y := 0; y < th; y++ {
		for x := 0; x < tw; x++ {
			bmin, bmax := s.TileBounds(in, x, y)
			nt, err := buildOne(bmin, bmax, x, y)
			if err != nil {
				return nil, nil, err
			}
			if nt.Data != nil {
				if _, err := nav.AddTile(nt.Data, 0, 0); err != nil {
					return nil, nil, err
				}
			}
			tiles = append(tiles, nt)
		}
	}
	return nav, tiles, nil
}
