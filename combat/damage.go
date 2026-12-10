package combat

import "math"

// Damage is the GDD §5.5 formula:
//
//	round(max(0, power*(atk/100)*(200/(100+max(0,def)))*affinity*targetMul))
//
// round is half-up (0.5 rounds up); a 1e-9 nudge absorbs float error such as
// 100*1.15 = 114.99999999999999 (same convention as package data).
func Damage(power int, atk, def float64, affinity, targetMul float64) int {
	x := float64(power) * (atk / 100) * (200 / (100 + math.Max(0, def))) * affinity * targetMul
	x = math.Max(0, x)
	return int(math.Floor(x + 0.5 + 1e-9))
}
