// Ported from recastnavigation Recast/Include/Recast.h and Recast/Source/Recast.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

// Package recast builds navigation meshes from triangle soups or voxel
// columns. It is a faithful Go port of the Recast part of recastnavigation:
// the algorithms, constants and float32 arithmetic follow upstream so the
// results can be compared bit for bit with the C++ library.
package recast

import (
	"errors"
	"math"
)

// Pi as used by upstream (RC_PI).
const Pi float32 = 3.14159265

const (
	// SpanHeightBits is the number of bits used for span heights (RC_SPAN_HEIGHT_BITS).
	SpanHeightBits = 13
	// SpanMaxHeight is the largest span height value (RC_SPAN_MAX_HEIGHT).
	SpanMaxHeight = (1 << SpanHeightBits) - 1
	// SpansPerPool is the number of spans allocated per pool (RC_SPANS_PER_POOL).
	SpansPerPool = 2048

	// BorderReg marks a region id as a border region (RC_BORDER_REG).
	BorderReg uint16 = 0x8000
	// MultipleRegs marks a polygon shared by multiple regions (RC_MULTIPLE_REGS).
	MultipleRegs uint16 = 0
	// BorderVertex is the contour vertex flag for border vertices (RC_BORDER_VERTEX).
	BorderVertex = 0x10000
	// AreaBorder is the contour vertex flag for area borders (RC_AREA_BORDER).
	AreaBorder = 0x20000
	// ContourRegMask masks the region id from contour vertex data (RC_CONTOUR_REG_MASK).
	ContourRegMask = 0xffff
	// MeshNullIdx is the null index in poly meshes (RC_MESH_NULL_IDX).
	MeshNullIdx uint16 = 0xffff
	// NullArea is the unwalkable area id (RC_NULL_AREA).
	NullArea uint8 = 0
	// WalkableArea is the default walkable area id (RC_WALKABLE_AREA).
	WalkableArea uint8 = 63
	// NotConnected is the value of an unconnected compact span neighbour (RC_NOT_CONNECTED).
	NotConnected = 0x3f
)

// Contour build flags (rcBuildContoursFlags).
const (
	ContourTessWallEdges = 0x01
	ContourTessAreaEdges = 0x02
)

// ErrOutOfMemory is kept for parity with upstream failure paths; Go code
// mostly reports more specific errors.
var ErrOutOfMemory = errors.New("recast: out of memory")

// Config mirrors rcConfig.
type Config struct {
	Width, Height          int
	TileSize               int
	BorderSize             int
	Cs, Ch                 float32
	Bmin, Bmax             [3]float32
	WalkableSlopeAngle     float32
	WalkableHeight         int
	WalkableClimb          int
	WalkableRadius         int
	MaxEdgeLen             int
	MaxSimplificationError float32
	MinRegionArea          int
	MergeRegionArea        int
	MaxVertsPerPoly        int
	DetailSampleDist       float32
	DetailSampleMaxError   float32
}

// Span is a span of solid voxels in a heightfield column (rcSpan).
type Span struct {
	Smin uint16 // lower limit, inclusive (13 bits)
	Smax uint16 // upper limit, exclusive (13 bits)
	Area uint8  // area id (6 bits)
	Next *Span  // next span higher up in the column
}

// Heightfield is a dynamic voxel heightfield (rcHeightfield).
type Heightfield struct {
	Width, Height int
	Bmin, Bmax    [3]float32
	Cs, Ch        float32
	Spans         []*Span // column heads, width*height

	pools    [][]Span
	freelist *Span
}

// CompactCell mirrors rcCompactCell.
type CompactCell struct {
	Index uint32 // 24 bits
	Count uint8
}

// CompactSpan mirrors rcCompactSpan.
type CompactSpan struct {
	Y   uint16
	Reg uint16
	Con uint32 // 24 bits of packed neighbour connection data
	H   uint8
}

// CompactHeightfield mirrors rcCompactHeightfield.
type CompactHeightfield struct {
	Width, Height  int
	SpanCount      int
	WalkableHeight int
	WalkableClimb  int
	BorderSize     int
	MaxDistance    uint16
	MaxRegions     uint16
	Bmin, Bmax     [3]float32
	Cs, Ch         float32
	Cells          []CompactCell
	Spans          []CompactSpan
	Dist           []uint16
	Areas          []uint8
}

// Contour mirrors rcContour. Verts and RVerts hold 4 ints per vertex.
type Contour struct {
	Verts   []int32
	NVerts  int
	RVerts  []int32
	NRVerts int
	Reg     uint16
	Area    uint8
}

// ContourSet mirrors rcContourSet.
type ContourSet struct {
	Conts         []Contour
	Bmin, Bmax    [3]float32
	Cs, Ch        float32
	Width, Height int
	BorderSize    int
	MaxError      float32
}

// PolyMesh mirrors rcPolyMesh.
type PolyMesh struct {
	Verts        []uint16 // 3 per vertex
	Polys        []uint16 // maxpolys*2*nvp
	Regs         []uint16
	Flags        []uint16
	Areas        []uint8
	NVerts       int
	NPolys       int
	MaxPolys     int
	Nvp          int
	Bmin, Bmax   [3]float32
	Cs, Ch       float32
	BorderSize   int
	MaxEdgeError float32
}

// PolyMeshDetail mirrors rcPolyMeshDetail.
type PolyMeshDetail struct {
	Meshes  []uint32 // 4 per sub mesh
	Verts   []float32
	Tris    []uint8 // 4 per triangle
	NMeshes int
	NVerts  int
	NTris   int
}

// --- small helpers (rcMin/rcMax/... and vector math) ---

func imin(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func imax(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func iabs(a int) int {
	if a < 0 {
		return -a
	}
	return a
}

func iclamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func fmin(a, b float32) float32 {
	if a < b {
		return a
	}
	return b
}

func fmax(a, b float32) float32 {
	if a > b {
		return a
	}
	return b
}

func fabs(a float32) float32 {
	if a < 0 {
		return -a
	}
	return a
}

func fclamp(v, lo, hi float32) float32 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func sqrtf(x float32) float32  { return float32(math.Sqrt(float64(x))) }
func floorf(x float32) float32 { return float32(math.Floor(float64(x))) }
func ceilf(x float32) float32  { return float32(math.Ceil(float64(x))) }

func vcross(dest, v1, v2 []float32) {
	dest[0] = v1[1]*v2[2] - v1[2]*v2[1]
	dest[1] = v1[2]*v2[0] - v1[0]*v2[2]
	dest[2] = v1[0]*v2[1] - v1[1]*v2[0]
}

func vdot(v1, v2 []float32) float32 { return v1[0]*v2[0] + v1[1]*v2[1] + v1[2]*v2[2] }

func vsub(dest, v1, v2 []float32) {
	dest[0] = v1[0] - v2[0]
	dest[1] = v1[1] - v2[1]
	dest[2] = v1[2] - v2[2]
}

func vadd(dest, v1, v2 []float32) {
	dest[0] = v1[0] + v2[0]
	dest[1] = v1[1] + v2[1]
	dest[2] = v1[2] + v2[2]
}

func vmin(mn, v []float32) {
	mn[0] = fmin(mn[0], v[0])
	mn[1] = fmin(mn[1], v[1])
	mn[2] = fmin(mn[2], v[2])
}

func vmax(mx, v []float32) {
	mx[0] = fmax(mx[0], v[0])
	mx[1] = fmax(mx[1], v[1])
	mx[2] = fmax(mx[2], v[2])
}

func vcopy(dest, v []float32) {
	dest[0] = v[0]
	dest[1] = v[1]
	dest[2] = v[2]
}

func vdistSqr(v1, v2 []float32) float32 {
	dx := v2[0] - v1[0]
	dy := v2[1] - v1[1]
	dz := v2[2] - v1[2]
	return dx*dx + dy*dy + dz*dz
}

func vdist(v1, v2 []float32) float32 { return sqrtf(vdistSqr(v1, v2)) }

func vnormalize(v []float32) {
	d := 1.0 / sqrtf(v[0]*v[0]+v[1]*v[1]+v[2]*v[2])
	v[0] *= d
	v[1] *= d
	v[2] *= d
}

// --- connection helpers ---

// SetCon sets the neighbour connection of a compact span (rcSetCon).
func SetCon(s *CompactSpan, dir, i int) {
	shift := uint(dir) * 6
	con := s.Con
	s.Con = ((con &^ (0x3f << shift)) | ((uint32(i) & 0x3f) << shift)) & 0xffffff
}

// GetCon returns the neighbour connection of a compact span (rcGetCon).
func GetCon(s *CompactSpan, dir int) int {
	shift := uint(dir) * 6
	return int((s.Con >> shift) & 0x3f)
}

var dirOffsetX = [4]int{-1, 0, 1, 0}
var dirOffsetY = [4]int{0, 1, 0, -1}

// GetDirOffsetX mirrors rcGetDirOffsetX.
func GetDirOffsetX(dir int) int { return dirOffsetX[dir&3] }

// GetDirOffsetY mirrors rcGetDirOffsetY.
func GetDirOffsetY(dir int) int { return dirOffsetY[dir&3] }

var dirForOffset = [5]int{3, 0, -1, 2, 1}

// GetDirForOffset mirrors rcGetDirForOffset.
func GetDirForOffset(x, y int) int { return dirForOffset[((y+1)<<1)+x] }

// --- Recast.cpp ---

// CalcBounds computes the bounding box of a vertex array (rcCalcBounds).
func CalcBounds(verts []float32) (bmin, bmax [3]float32) {
	copy(bmin[:], verts[:3])
	copy(bmax[:], verts[:3])
	n := len(verts) / 3
	for i := 1; i < n; i++ {
		v := verts[i*3 : i*3+3]
		vmin(bmin[:], v)
		vmax(bmax[:], v)
	}
	return
}

// CalcGridSize computes the grid size for the bounds (rcCalcGridSize).
func CalcGridSize(bmin, bmax [3]float32, cs float32) (w, h int) {
	w = int((bmax[0]-bmin[0])/cs + 0.5)
	h = int((bmax[2]-bmin[2])/cs + 0.5)
	return
}

// NewHeightfield creates an empty heightfield (rcCreateHeightfield).
func NewHeightfield(width, height int, bmin, bmax [3]float32, cs, ch float32) *Heightfield {
	return &Heightfield{
		Width:  width,
		Height: height,
		Bmin:   bmin,
		Bmax:   bmax,
		Cs:     cs,
		Ch:     ch,
		Spans:  make([]*Span, width*height),
	}
}

func calcTriNormal(v0, v1, v2, norm []float32) {
	var e0, e1 [3]float32
	vsub(e0[:], v1, v0)
	vsub(e1[:], v2, v0)
	vcross(norm, e0[:], e1[:])
	vnormalize(norm)
}

func cosf(x float32) float32 { return float32(math.Cos(float64(x))) }

// MarkWalkableTriangles sets areas[i] = WalkableArea for triangles whose
// slope is walkable (rcMarkWalkableTriangles).
func MarkWalkableTriangles(walkableSlopeAngle float32, verts []float32, tris []int32, areas []uint8) {
	thr := cosf(walkableSlopeAngle / 180.0 * Pi)
	var norm [3]float32
	nt := len(tris) / 3
	for i := 0; i < nt; i++ {
		t := tris[i*3:]
		calcTriNormal(verts[t[0]*3:], verts[t[1]*3:], verts[t[2]*3:], norm[:])
		if norm[1] > thr {
			areas[i] = WalkableArea
		}
	}
}

// ClearUnwalkableTriangles sets areas[i] = NullArea for too-steep triangles
// (rcClearUnwalkableTriangles).
func ClearUnwalkableTriangles(walkableSlopeAngle float32, verts []float32, tris []int32, areas []uint8) {
	thr := cosf(walkableSlopeAngle / 180.0 * Pi)
	var norm [3]float32
	nt := len(tris) / 3
	for i := 0; i < nt; i++ {
		t := tris[i*3:]
		calcTriNormal(verts[t[0]*3:], verts[t[1]*3:], verts[t[2]*3:], norm[:])
		if norm[1] <= thr {
			areas[i] = NullArea
		}
	}
}

// SpanCount returns the number of walkable spans (rcGetHeightFieldSpanCount).
func (hf *Heightfield) SpanCount() int {
	n := 0
	for _, s := range hf.Spans {
		for ; s != nil; s = s.Next {
			if s.Area != NullArea {
				n++
			}
		}
	}
	return n
}

// MaxLayers is the max number of layers a compact heightfield column may use.
const maxCompactLayers = NotConnected - 1

// BuildCompactHeightfield builds a compact heightfield from the walkable
// spans of hf (rcBuildCompactHeightfield).
func BuildCompactHeightfield(walkableHeight, walkableClimb int, hf *Heightfield) (*CompactHeightfield, error) {
	w := hf.Width
	h := hf.Height
	spanCount := hf.SpanCount()

	chf := &CompactHeightfield{
		Width:          w,
		Height:         h,
		SpanCount:      spanCount,
		WalkableHeight: walkableHeight,
		WalkableClimb:  walkableClimb,
		Bmin:           hf.Bmin,
		Bmax:           hf.Bmax,
		Cs:             hf.Cs,
		Ch:             hf.Ch,
	}
	chf.Bmax[1] += float32(walkableHeight) * hf.Ch
	chf.Cells = make([]CompactCell, w*h)
	chf.Spans = make([]CompactSpan, spanCount)
	chf.Areas = make([]uint8, spanCount)

	const maxHeight = 0xffff
	idx := 0
	for i := 0; i < w*h; i++ {
		s := hf.Spans[i]
		if s == nil {
			continue
		}
		c := &chf.Cells[i]
		c.Index = uint32(idx) & 0xffffff
		c.Count = 0
		for ; s != nil; s = s.Next {
			if s.Area != NullArea {
				bot := int(s.Smax)
				top := maxHeight
				if s.Next != nil {
					top = int(s.Next.Smin)
				}
				chf.Spans[idx].Y = uint16(iclamp(bot, 0, 0xffff))
				chf.Spans[idx].H = uint8(iclamp(top-bot, 0, 0xff))
				chf.Areas[idx] = s.Area
				idx++
				c.Count++
			}
		}
	}

	tooHigh := 0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				for dir := 0; dir < 4; dir++ {
					SetCon(s, dir, NotConnected)
					nx := x + GetDirOffsetX(dir)
					ny := y + GetDirOffsetY(dir)
					if nx < 0 || ny < 0 || nx >= w || ny >= h {
						continue
					}
					nc := chf.Cells[nx+ny*w]
					for k, nk := int(nc.Index), int(nc.Index)+int(nc.Count); k < nk; k++ {
						ns := &chf.Spans[k]
						bot := imax(int(s.Y), int(ns.Y))
						top := imin(int(s.Y)+int(s.H), int(ns.Y)+int(ns.H))
						if (top-bot) >= walkableHeight && iabs(int(ns.Y)-int(s.Y)) <= walkableClimb {
							lidx := k - int(nc.Index)
							if lidx < 0 || lidx > maxCompactLayers {
								tooHigh = imax(tooHigh, lidx)
								continue
							}
							SetCon(s, dir, lidx)
							break
						}
					}
				}
			}
		}
	}
	// Upstream only logs "too many layers" and still succeeds.
	_ = tooHigh
	return chf, nil
}
