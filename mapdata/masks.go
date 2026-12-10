package mapdata

import "math/bits"

// Bitset is a Grid×Grid cell set; cell (i, j) is bit j*Grid+i.
type Bitset []uint64

func NewBitset() Bitset { return make(Bitset, Grid*Grid/64) }

func (b Bitset) Has(i, j int) bool {
	if i < 0 || j < 0 || i >= Grid || j >= Grid {
		return false
	}
	k := j*Grid + i
	return b[k>>6]&(1<<(k&63)) != 0
}

func (b Bitset) Set(i, j int) {
	k := j*Grid + i
	b[k>>6] |= 1 << (k & 63)
}

func (b Bitset) Count() int {
	n := 0
	for _, w := range b {
		n += bits.OnesCount64(w)
	}
	return n
}

func (b Bitset) Clear(i, j int) {
	k := j*Grid + i
	b[k>>6] &^= 1 << (k & 63)
}
