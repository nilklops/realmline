package recast_test

import (
	"testing"

	"ryoiki/nav/internal/golden"
)

// benchTile builds one tile of a golden scenario (the full Recast pipeline:
// rasterize, filter, compact, erode, regions, contours, poly mesh, detail
// mesh).
func benchTile(b *testing.B, name string, tx, ty int) {
	s, err := golden.Load(name)
	if err != nil {
		b.Fatal(err)
	}
	in, err := golden.LoadInput(s)
	if err != nil {
		b.Fatal(err)
	}
	bmin, bmax := in.Bmin, in.Bmax
	if s.Config.TileSize > 0 {
		bmin, bmax = s.TileBounds(in, tx, ty)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := golden.BuildTile(s, in, bmin, bmax, tx, ty); err != nil {
			b.Fatal(err)
		}
	}
}

// Whole dungeon.obj as one tile (watershed).
func BenchmarkBuildDungeonSolo(b *testing.B) { benchTile(b, "dungeon_solo_watershed", 0, 0) }

// One 48×48 cell tile of nav_test.obj (watershed).
func BenchmarkBuildNavTestTile(b *testing.B) { benchTile(b, "navtest_tiled_watershed", 3, 3) }

// One 32×32 cell voxel tile filled from voxel columns (watershed).
func BenchmarkBuildVoxelTile(b *testing.B) { benchTile(b, "voxel_spans_tiled_watershed", 1, 1) }
