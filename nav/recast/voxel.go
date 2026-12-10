// Voxel helpers (not part of upstream recastnavigation).

package recast

// AddVoxelColumns fills hf directly from voxel data instead of rasterizing
// triangles. Voxel (x, y, z) is the box
//
//	hf.Bmin + (x*Cs, y*Ch, z*Cs) .. hf.Bmin + ((x+1)*Cs, (y+1)*Ch, (z+1)*Cs)
//
// for 0 <= x < hf.Width, 0 <= z < hf.Height and 0 <= y < ny. Every vertical
// run of solid voxels becomes one span [y0, y1) whose area is area(x, y1-1, z)
// (the id of the top voxel; return NullArea for non-walkable tops such as
// water or lava). The top of a voxel is flat, so with voxel terrain every
// top surface is walkable by slope; the usual filters (low hanging
// obstacles, ledges, low height) then work as with rasterized triangles.
//
// If the voxel height differs from hf.Ch, scale y before calling (for
// example ch = voxel/2 gives each voxel two span cells).
func AddVoxelColumns(hf *Heightfield, ny int, solid func(x, y, z int) bool, area func(x, y, z int) uint8, flagMergeThreshold int) {
	for z := 0; z < hf.Height; z++ {
		for x := 0; x < hf.Width; x++ {
			y := 0
			for y < ny {
				if !solid(x, y, z) {
					y++
					continue
				}
				y0 := y
				for y < ny && solid(x, y, z) {
					y++
				}
				top := y
				if top > SpanMaxHeight {
					top = SpanMaxHeight
				}
				if y0 >= top {
					continue
				}
				a := WalkableArea
				if area != nil {
					a = area(x, y-1, z)
				}
				hf.AddSpan(x, z, uint16(y0), uint16(top), a, flagMergeThreshold)
			}
		}
	}
}

// AddColumnSpans adds explicit [min, max) spans (in Ch units) to column (x, z).
func (hf *Heightfield) AddColumnSpans(x, z int, spans [][2]uint16, area uint8, flagMergeThreshold int) {
	for _, s := range spans {
		hf.AddSpan(x, z, s[0], s[1], area, flagMergeThreshold)
	}
}
