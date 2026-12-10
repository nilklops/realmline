// Ported from recastnavigation Recast/Source/RecastFilter.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

const maxHeightfieldHeight = 0xffff

// FilterLowHangingWalkableObstacles marks non-walkable spans directly above
// walkable ones as walkable when the step is climbable
// (rcFilterLowHangingWalkableObstacles).
func FilterLowHangingWalkableObstacles(walkableClimb int, hf *Heightfield) {
	w, h := hf.Width, hf.Height
	for z := 0; z < h; z++ {
		for x := 0; x < w; x++ {
			var prev *Span
			prevWalkable := false
			prevArea := NullArea
			for s := hf.Spans[x+z*w]; s != nil; prev, s = s, s.Next {
				walkable := s.Area != NullArea
				if !walkable && prevWalkable && int(s.Smax)-int(prev.Smax) <= walkableClimb {
					s.Area = prevArea
				}
				prevWalkable = walkable
				prevArea = s.Area
			}
		}
	}
}

// FilterLedgeSpans marks spans next to ledges as unwalkable (rcFilterLedgeSpans).
func FilterLedgeSpans(walkableHeight, walkableClimb int, hf *Heightfield) {
	w, h := hf.Width, hf.Height
	for z := 0; z < h; z++ {
		for x := 0; x < w; x++ {
			for s := hf.Spans[x+z*w]; s != nil; s = s.Next {
				if s.Area == NullArea {
					continue
				}
				floor := int(s.Smax)
				ceiling := maxHeightfieldHeight
				if s.Next != nil {
					ceiling = int(s.Next.Smin)
				}
				lowestDiff := maxHeightfieldHeight
				lowestFloor := int(s.Smax)
				highestFloor := int(s.Smax)

				for dir := 0; dir < 4; dir++ {
					nx := x + GetDirOffsetX(dir)
					nz := z + GetDirOffsetY(dir)
					if nx < 0 || nz < 0 || nx >= w || nz >= h {
						lowestDiff = -walkableClimb - 1
						break
					}
					ns := hf.Spans[nx+nz*w]
					nceil := maxHeightfieldHeight
					if ns != nil {
						nceil = int(ns.Smin)
					}
					if imin(ceiling, nceil)-floor >= walkableHeight {
						lowestDiff = -walkableClimb - 1
						break
					}
					for ; ns != nil; ns = ns.Next {
						nfloor := int(ns.Smax)
						nceil = maxHeightfieldHeight
						if ns.Next != nil {
							nceil = int(ns.Next.Smin)
						}
						if imin(ceiling, nceil)-imax(floor, nfloor) < walkableHeight {
							continue
						}
						diff := nfloor - floor
						lowestDiff = imin(lowestDiff, diff)
						if iabs(diff) <= walkableClimb {
							lowestFloor = imin(lowestFloor, nfloor)
							highestFloor = imax(highestFloor, nfloor)
						} else if diff < -walkableClimb {
							break
						}
					}
				}
				if lowestDiff < -walkableClimb {
					s.Area = NullArea
				} else if highestFloor-lowestFloor > walkableClimb {
					s.Area = NullArea
				}
			}
		}
	}
}

// FilterWalkableLowHeightSpans removes the walkable flag from spans without
// enough head room (rcFilterWalkableLowHeightSpans).
func FilterWalkableLowHeightSpans(walkableHeight int, hf *Heightfield) {
	w, h := hf.Width, hf.Height
	for z := 0; z < h; z++ {
		for x := 0; x < w; x++ {
			for s := hf.Spans[x+z*w]; s != nil; s = s.Next {
				floor := int(s.Smax)
				ceiling := maxHeightfieldHeight
				if s.Next != nil {
					ceiling = int(s.Next.Smin)
				}
				if ceiling-floor < walkableHeight {
					s.Area = NullArea
				}
			}
		}
	}
}
