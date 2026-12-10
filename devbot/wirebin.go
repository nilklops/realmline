package devbot

import (
	"encoding/binary"
	"errors"
	"math"
)

// The binary frames (FrBinary) a client that joins with "bin":1 gets: the
// radar and the building list (server/wirebin.go has the layout; the
// browser's decoder is client/src/wirebin.ts).
const (
	BinRadar    byte = 1
	BinBldFull  byte = 2
	BinBldPatch byte = 3
)

var errBin = errors.New("devbot: malformed binary frame")

// RadarEntry is one radar dot (the JSON radar entry).
type RadarEntry struct {
	ID uint32  `json:"id"`
	X  float64 `json:"x"`
	Z  float64 `json:"z"`
	S  bool    `json:"s,omitempty"`
	F  bool    `json:"f,omitempty"`
}

// BldRecord is one building as the JSON list has it.
type BldRecord struct {
	ID       uint32  `json:"id"`
	Type     string  `json:"type"`
	Team     int     `json:"team"`
	HP       int     `json:"hp"`
	MaxHP    int     `json:"maxHp"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Z        float64 `json:"z"`
	Rot      int     `json:"rot"`
	Done     bool    `json:"done"`
	DoneAtMs int64   `json:"doneAtMs"`
	Owner    uint32  `json:"owner"`
	SeenAtMs int64   `json:"seenAtMs,omitempty"`
}

type binReader struct {
	b   []byte
	bad bool
}

func (r *binReader) uv() uint64 {
	v, n := binary.Uvarint(r.b)
	if n <= 0 {
		r.bad, r.b = true, nil
		return 0
	}
	r.b = r.b[n:]
	return v
}

func (r *binReader) zz() int64 {
	u := r.uv()
	return int64(u>>1) ^ -int64(u&1)
}

func (r *binReader) u8() byte {
	if len(r.b) < 1 {
		r.bad = true
		return 0
	}
	v := r.b[0]
	r.b = r.b[1:]
	return v
}

func (r *binReader) float() float64 {
	w := r.uv()
	if w&1 == 0 {
		k := int64(w>>2) ^ -int64((w>>1)&1)
		return float64(k) / 64
	}
	if w != 1 || len(r.b) < 8 {
		r.bad, r.b = true, nil
		return 0
	}
	v := math.Float64frombits(binary.LittleEndian.Uint64(r.b))
	r.b = r.b[8:]
	return v
}

// count reads a uvarint count no larger than the bytes left (each item
// takes at least min bytes).
func (r *binReader) count(min int) int {
	n := r.uv()
	if n > uint64(len(r.b)/min) {
		r.bad, r.b = true, nil
		return 0
	}
	return int(n)
}

// DecodeRadarBin reads a BinRadar payload (kind byte included).
func DecodeRadarBin(p []byte) (full bool, list []RadarEntry, err error) {
	if len(p) < 2 || p[0] != BinRadar || p[1] > 1 {
		return false, nil, errBin
	}
	r := binReader{b: p[2:]}
	n := r.count(3)
	list = make([]RadarEntry, 0, n)
	id := uint32(0)
	for i := 0; i < n && !r.bad; i++ {
		h := r.uv()
		if h>>2 > math.MaxUint32 {
			r.bad = true
			break
		}
		id += uint32(h >> 2)
		x, z := r.zz(), r.zz()
		list = append(list, RadarEntry{ID: id, X: float64(x) / 10, Z: float64(z) / 10, S: h&2 != 0, F: h&1 != 0})
	}
	if r.bad || len(r.b) != 0 {
		return false, nil, errBin
	}
	return p[1] == 1, list, nil
}

func (r *binReader) record(prev uint32, base BldRecord) BldRecord {
	gap := r.uv()
	m := r.uv()
	if gap > math.MaxUint32 || m >= 1<<12 {
		r.bad = true
		return base
	}
	x := base
	x.ID = prev + uint32(gap)
	for i := 0; i < 12 && !r.bad; i++ {
		if m&(1<<i) == 0 {
			continue
		}
		switch i {
		case 0:
			n := r.count(1)
			if !r.bad && n <= len(r.b) {
				x.Type = string(r.b[:n])
				r.b = r.b[n:]
			}
		case 1:
			x.Team = int(r.zz())
		case 2:
			x.HP = int(r.zz())
		case 3:
			x.MaxHP = int(r.zz())
		case 4:
			x.X = r.float()
		case 5:
			x.Y = r.float()
		case 6:
			x.Z = r.float()
		case 7:
			x.Rot = int(r.zz())
		case 8:
			v := r.u8()
			if v > 1 {
				r.bad = true
			}
			x.Done = v == 1
		case 9:
			x.DoneAtMs = r.zz()
		case 10:
			o := r.uv()
			if o > math.MaxUint32 {
				r.bad = true
			}
			x.Owner = uint32(o)
		case 11:
			x.SeenAtMs = r.zz()
		}
	}
	return x
}

// BldState is a session's building list, kept up to date from BinBldFull
// and BinBldPatch payloads.
type BldState struct {
	List []BldRecord // sorted by id
	ok   bool
}

// Apply reads one building payload (kind byte included) into s.
func (s *BldState) Apply(p []byte) error {
	if len(p) < 1 {
		return errBin
	}
	r := binReader{b: p[1:]}
	switch p[0] {
	case BinBldFull:
		n := r.count(2)
		list := make([]BldRecord, 0, n)
		id := uint32(0)
		for i := 0; i < n && !r.bad; i++ {
			x := r.record(id, BldRecord{})
			if i > 0 && x.ID <= id {
				r.bad = true
			}
			id = x.ID
			list = append(list, x)
		}
		if r.bad || len(r.b) != 0 {
			return errBin
		}
		s.List, s.ok = list, true
		return nil
	case BinBldPatch:
		if !s.ok {
			return errBin
		}
		total := r.uv()
		g := r.count(1)
		gone := make(map[uint32]bool, g)
		id := uint32(0)
		for i := 0; i < g && !r.bad; i++ {
			d := r.uv()
			if d > math.MaxUint32 {
				r.bad = true
			}
			id += uint32(d)
			gone[id] = true
		}
		c := r.count(2)
		at := make(map[uint32]int, len(s.List))
		for i, x := range s.List {
			at[x.ID] = i
		}
		var list []BldRecord
		for _, x := range s.List {
			if !gone[x.ID] {
				list = append(list, x)
			}
		}
		id = 0
		for i := 0; i < c && !r.bad; i++ {
			gap, _ := binary.Uvarint(r.b) // peek the id for the base
			base := BldRecord{}
			if j, ok := at[id+uint32(gap)]; ok && !gone[id+uint32(gap)] {
				base = s.List[j]
			}
			x := r.record(id, base)
			if i > 0 && x.ID <= id {
				r.bad = true
			}
			id = x.ID
			list = upsertBld(list, x)
		}
		if r.bad || len(r.b) != 0 || uint64(len(list)) != total {
			return errBin
		}
		s.List = list
		return nil
	}
	return errBin
}

// upsertBld puts x into list (sorted by id), replacing one with its id.
func upsertBld(list []BldRecord, x BldRecord) []BldRecord {
	i := 0
	for i < len(list) && list[i].ID < x.ID {
		i++
	}
	if i < len(list) && list[i].ID == x.ID {
		list[i] = x
		return list
	}
	list = append(list, BldRecord{})
	copy(list[i+1:], list[i:])
	list[i] = x
	return list
}
