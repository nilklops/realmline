package crowd

import (
	"math"
	"testing"
)

// glibcTrig holds glibc 2.39 (x86-64, FMA variant) results for the angles
// the adaptive sampling uses: nd, bits of da = 2π/nd, cosf(da), sinf(da),
// cosf(da/2), sinf(da/2).
var glibcTrig = [][6]uint32{
	{1, 0x40c90fdb, 0x3f800000, 0x343bbd2e, 0xbf800000, 0xb3bbbd2e},
	{2, 0x40490fdb, 0xbf800000, 0xb3bbbd2e, 0xb33bbd2e, 0x3f800000},
	{3, 0x40060a92, 0xbf000001, 0x3f5db3d7, 0x3effffff, 0x3f5db3d8},
	{4, 0x3fc90fdb, 0xb33bbd2e, 0x3f800000, 0x3f3504f3, 0x3f3504f3},
	{5, 0x3fa0d97c, 0x3e9e3779, 0x3f737871, 0x3f4f1bbd, 0x3f167918},
	{6, 0x3f860a92, 0x3effffff, 0x3f5db3d8, 0x3f5db3d7, 0x3f000000},
	{7, 0x3f65c8fb, 0x3f1f9d06, 0x3f48261c, 0x3f66a5e5, 0x3ede2603},
	{8, 0x3f490fdb, 0x3f3504f3, 0x3f3504f3, 0x3f6c835e, 0x3ec3ef16},
	{9, 0x3f32b8c3, 0x3f441b7d, 0x3f248dbb, 0x3f708fb2, 0x3eaf1d44},
	{10, 0x3f20d97c, 0x3f4f1bbd, 0x3f167918, 0x3f737871, 0x3e9e377a},
	{11, 0x3f123a14, 0x3f575c64, 0x3f0a6770, 0x3f75a155, 0x3e903f41},
	{12, 0x3f060a92, 0x3f5db3d7, 0x3f000000, 0x3f7746ea, 0x3e8483ee},
	{13, 0x3ef775fa, 0x3f62ad3f, 0x3eedf033, 0x3f788fa5, 0x3e750f2b},
	{14, 0x3ee5c8fb, 0x3f66a5e5, 0x3ede2603, 0x3f7994e0, 0x3e63dc88},
	{15, 0x3ed67751, 0x3f69de1d, 0x3ed03fca, 0x3f7a67e2, 0x3e54e6cf},
	{16, 0x3ec90fdb, 0x3f6c835e, 0x3ec3ef16, 0x3f7b14be, 0x3e47c5c2},
	{17, 0x3ebd3c19, 0x3f6eb680, 0x3eb8f4ab, 0x3f7ba420, 0x3e3c28d5},
	{18, 0x3eb2b8c3, 0x3f708fb2, 0x3eaf1d44, 0x3f7c1c5c, 0x3e31d0d5},
	{19, 0x3ea950b9, 0x3f722114, 0x3ea63f03, 0x3f7c822d, 0x3e288b7d},
	{20, 0x3ea0d97c, 0x3f737871, 0x3e9e377a, 0x3f7cd925, 0x3e20305c},
	{21, 0x3e9930a7, 0x3f74a06b, 0x3e96ea27, 0x3f7d2404, 0x3e189e8a},
	{22, 0x3e923a14, 0x3f75a155, 0x3e903f41, 0x3f7d64f0, 0x3e11bafc},
	{23, 0x3e8bde82, 0x3f7681bf, 0x3e8a22ce, 0x3f7d9d98, 0x3e0b6f45},
	{24, 0x3e860a92, 0x3f7746ea, 0x3e8483ee, 0x3f7dcf55, 0x3e05a8a9},
	{25, 0x3e80adfd, 0x3f77f511, 0x3e7ea891, 0x3f7dfb3b, 0x3e00575b},
	{26, 0x3e7775fa, 0x3f788fa5, 0x3e750f2b, 0x3f7e222b, 0x3df6dbf0},
	{27, 0x3e6e4bae, 0x3f791978, 0x3e6c2691, 0x3f7e44de, 0x3dedc21f},
	{28, 0x3e65c8fb, 0x3f7994e0, 0x3e63dc88, 0x3f7e63ec, 0x3de54da3},
	{29, 0x3e5ddc88, 0x3f7a03ce, 0x3e5c2137, 0x3f7e7fd3, 0x3ddd6d82},
	{30, 0x3e567751, 0x3f7a67e2, 0x3e54e6cf, 0x3f7e98fd, 0x3dd61306},
	{31, 0x3e4f8c3c, 0x3f7ac279, 0x3e4e2133, 0x3f7eafc2, 0x3dcf3156},
	{32, 0x3e490fdb, 0x3f7b14be, 0x3e47c5c2, 0x3f7ec46d, 0x3dc8bd36},
}

func TestSinfCosfMatchGlibc(t *testing.T) {
	for _, r := range glibcTrig {
		da := (1.0 / float32(r[0])) * piF32 * 2
		if math.Float32bits(da) != r[1] {
			t.Fatalf("nd %d: da %08x, want %08x", r[0], math.Float32bits(da), r[1])
		}
		h := da * 0.5
		got := [4]uint32{math.Float32bits(cosf(da)), math.Float32bits(sinf(da)), math.Float32bits(cosf(h)), math.Float32bits(sinf(h))}
		if got != [4]uint32{r[2], r[3], r[4], r[5]} {
			t.Errorf("nd %d: %08x, want %08x", r[0], got, r[2:])
		}
	}
	// sinf(2π/31) is one of the inputs where glibc is not correctly rounded.
	da := (1.0 / float32(31)) * piF32 * 2
	if sinf(da) == float32(math.Sin(float64(da))) {
		t.Errorf("sinf(2π/31) should differ from the correctly rounded value")
	}
}

func TestSinfCosfAccuracy(t *testing.T) {
	for i := -2000; i <= 2000; i++ {
		x := float32(i) * 0.01
		s, c := float64(sinf(x)), float64(cosf(x))
		ws, wc := math.Sin(float64(x)), math.Cos(float64(x))
		if math.Abs(s-ws) > 1e-7 || math.Abs(c-wc) > 1e-7 {
			t.Fatalf("x=%v: sinf %v cosf %v, want %v %v", x, s, c, ws, wc)
		}
	}
}
