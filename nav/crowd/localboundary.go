// Ported from recastnavigation DetourCrowd/Include/DetourLocalBoundary.h and
// DetourCrowd/Source/DetourLocalBoundary.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package crowd

import "ryoiki/nav/detour"

const (
	maxLocalSegs  = 8
	maxLocalPolys = 16
)

type boundarySegment struct {
	s [6]float32 // Segment start/end
	d float32    // Distance for pruning.
}

// LocalBoundary keeps the wall segments near an agent (dtLocalBoundary):
// the closest 8 segments within the collision query range.
// The zero value is empty; NewLocalBoundary also sets the center like the
// upstream constructor.
type LocalBoundary struct {
	center [3]float32
	segs   [maxLocalSegs]boundarySegment
	nsegs  int

	polys  [maxLocalPolys]detour.PolyRef
	npolys int
}

// NewLocalBoundary returns an empty boundary.
func NewLocalBoundary() *LocalBoundary {
	b := &LocalBoundary{}
	b.Reset()
	return b
}

// Reset clears the boundary.
func (b *LocalBoundary) Reset() {
	vset(b.center[:], fltMax, fltMax, fltMax)
	b.npolys = 0
	b.nsegs = 0
}

func (b *LocalBoundary) addSegment(dist float32, s []float32) {
	// Insert neighbour based on the distance.
	var seg *boundarySegment
	if b.nsegs == 0 {
		// First, trivial accept.
		seg = &b.segs[0]
	} else if dist >= b.segs[b.nsegs-1].d {
		// Further than the last segment, skip.
		if b.nsegs >= maxLocalSegs {
			return
		}
		// Last, trivial accept.
		seg = &b.segs[b.nsegs]
	} else {
		// Insert inbetween.
		var i int
		for i = 0; i < b.nsegs; i++ {
			if dist <= b.segs[i].d {
				break
			}
		}
		tgt := i + 1
		n := min(b.nsegs-i, maxLocalSegs-tgt)
		if n > 0 {
			copy(b.segs[tgt:tgt+n], b.segs[i:i+n])
		}
		seg = &b.segs[i]
	}

	seg.d = dist
	copy(seg.s[:], s[:6])

	if b.nsegs < maxLocalSegs {
		b.nsegs++
	}
}

// Update collects the wall segments around pos (within collisionQueryRange)
// from the polys near ref.
func (b *LocalBoundary) Update(ref detour.PolyRef, pos [3]float32, collisionQueryRange float32,
	navquery *detour.NavMeshQuery, filter detour.QueryFilter) {
	const maxSegsPerPoly = detour.VertsPerPolygon * 3

	if ref == 0 {
		vset(b.center[:], fltMax, fltMax, fltMax)
		b.nsegs = 0
		b.npolys = 0
		return
	}

	b.center = pos

	// First query non-overlapping polygons.
	polys, _, _ := navquery.FindLocalNeighbourhood(ref, pos, collisionQueryRange, filter, maxLocalPolys)
	b.npolys = copy(b.polys[:], polys)

	// Secondly, store all polygon edges.
	b.nsegs = 0
	for j := 0; j < b.npolys; j++ {
		segs, _, _ := navquery.GetPolyWallSegments(b.polys[j], filter, maxSegsPerPoly, false)
		nsegs := len(segs) / 6
		for k := 0; k < nsegs; k++ {
			s := segs[k*6 : k*6+6]
			// Skip too distant segments.
			distSqr, _ := distancePtSegSqr2D(pos[:], s[0:3], s[3:6])
			if distSqr > sqr(collisionQueryRange) {
				continue
			}
			b.addSegment(distSqr, s)
		}
	}
}

// IsValid reports whether the boundary has polys and all of them are still
// valid and pass filter.
func (b *LocalBoundary) IsValid(navquery *detour.NavMeshQuery, filter detour.QueryFilter) bool {
	if b.npolys == 0 {
		return false
	}

	// Check that all polygons still pass query filter.
	for i := 0; i < b.npolys; i++ {
		if !navquery.IsValidPolyRef(b.polys[i], filter) {
			return false
		}
	}
	return true
}

// Center returns the position the boundary was last updated at.
func (b *LocalBoundary) Center() [3]float32 { return b.center }

// SegmentCount returns the number of wall segments.
func (b *LocalBoundary) SegmentCount() int { return b.nsegs }

// Segment returns segment i: start xyz, end xyz.
func (b *LocalBoundary) Segment(i int) [6]float32 { return b.segs[i].s }
