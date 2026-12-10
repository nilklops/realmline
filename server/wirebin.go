package main

import (
	"encoding/binary"
	"math"
	"slices"

	"ryoiki/netframe"
)

// Binary frames (netframe.FrBinary) for clients that join with "bin":1
// (browsers and dev bots): the radar and the building list, the two JSON
// messages that were big and frequent. Byte 0 is the kind; a JSON payload
// starts with '{', so one []byte queue carries both (frameType).
//
//	binRadar     u8 full | uvarint n | n × (uvarint gap<<2 | summoned<<1 | far,
//	             zigzag x·10, zigzag z·10); gap = id − previous id (ids rise,
//	             the first against 0); x, z are radarEntryJSON's (0.1 m)
//	binBldFull   uvarint n | n building records against an empty record:
//	             the whole list (buildingsMsg), sorted by id
//	binBldPatch  uvarint n (the list's length after the patch) | uvarint g |
//	             g × uvarint id gap (removed ids) | uvarint c | c records
//	             (changed or new, against the record last sent; new ones
//	             against an empty record)
//
// A building record: uvarint id gap | uvarint mask | the fields whose mask
// bit is set, in bit order: 0 type (uvarint len | UTF-8), 1 team, 2 hp,
// 3 maxHp (zigzag), 4 x, 5 y, 6 z (bldFloat), 7 rot (zigzag), 8 done (u8),
// 9 doneAtMs (zigzag), 10 owner (uvarint), 11 seenAtMs (zigzag).
// bldFloat: uvarint w; w even = zigzag(v·64)<<1 (v a multiple of 1/64,
// |v·64| < 2^50), w = 1: 8 bytes float64 LE follow.
//
// Patches are against the list last sent on this session: the reliable
// stream keeps them in order, and a new session (join, rejoin) starts with
// a full list (sendBuildings: !bldOK).
const (
	binRadar    byte = 1
	binBldFull  byte = 2
	binBldPatch byte = 3
)

// frameType is the frame type of a queued payload: JSON objects start
// with '{', binary payloads with their kind.
func frameType(p []byte) uint8 {
	if len(p) > 0 && p[0] != '{' {
		return netframe.FrBinary
	}
	return netframe.FrJSON
}

// binName names a binary payload for the perf probe (as jsonType does JSON).
func binName(p []byte) string {
	switch p[0] {
	case binRadar:
		return "radar"
	case binBldFull, binBldPatch:
		return "buildings"
	}
	return "bin?"
}

func appendZigzag(b []byte, v int64) []byte {
	return binary.AppendUvarint(b, uint64(v<<1)^uint64(v>>63))
}

// encodeRadarBin is the binRadar payload of a radar message.
func encodeRadarBin(full bool, list []radarEntryJSON) []byte {
	b := make([]byte, 0, 2+len(list)*6)
	b = append(b, binRadar, 0)
	if full {
		b[1] = 1
	}
	b = binary.AppendUvarint(b, uint64(len(list)))
	prev := uint32(0)
	for _, e := range list {
		h := uint64(e.ID-prev) << 2
		if e.S {
			h |= 2
		}
		if e.F {
			h |= 1
		}
		prev = e.ID
		b = binary.AppendUvarint(b, h)
		b = appendZigzag(b, int64(math.Round(e.X*10)))
		b = appendZigzag(b, int64(math.Round(e.Z*10)))
	}
	return b
}

const bldFields = 12

func appendBldFloat(b []byte, v float64) []byte {
	k := v * 64
	if k == math.Trunc(k) && math.Abs(k) < 1<<50 && !(v == 0 && math.Signbit(v)) {
		ki := int64(k)
		return binary.AppendUvarint(b, (uint64(ki<<1)^uint64(ki>>63))<<1)
	}
	b = append(b, 1)
	return binary.LittleEndian.AppendUint64(b, math.Float64bits(v))
}

// bldMask is the fields of x that differ from base.
func bldMask(x, base *buildingJSON) uint64 {
	var m uint64
	set := func(i int, diff bool) {
		if diff {
			m |= 1 << i
		}
	}
	set(0, x.Type != base.Type)
	set(1, x.Team != base.Team)
	set(2, x.HP != base.HP)
	set(3, x.MaxHP != base.MaxHP)
	set(4, math.Float64bits(x.X) != math.Float64bits(base.X))
	set(5, math.Float64bits(x.Y) != math.Float64bits(base.Y))
	set(6, math.Float64bits(x.Z) != math.Float64bits(base.Z))
	set(7, x.Rot != base.Rot)
	set(8, x.Done != base.Done)
	set(9, x.DoneAtMs != base.DoneAtMs)
	set(10, x.Owner != base.Owner)
	set(11, x.SeenAtMs != base.SeenAtMs)
	return m
}

func appendBldRecord(b []byte, gap uint32, x *buildingJSON, m uint64) []byte {
	b = binary.AppendUvarint(b, uint64(gap))
	b = binary.AppendUvarint(b, m)
	for i := 0; i < bldFields; i++ {
		if m&(1<<i) == 0 {
			continue
		}
		switch i {
		case 0:
			b = binary.AppendUvarint(b, uint64(len(x.Type)))
			b = append(b, x.Type...)
		case 1:
			b = appendZigzag(b, int64(x.Team))
		case 2:
			b = appendZigzag(b, int64(x.HP))
		case 3:
			b = appendZigzag(b, int64(x.MaxHP))
		case 4:
			b = appendBldFloat(b, x.X)
		case 5:
			b = appendBldFloat(b, x.Y)
		case 6:
			b = appendBldFloat(b, x.Z)
		case 7:
			b = appendZigzag(b, int64(x.Rot))
		case 8:
			if x.Done {
				b = append(b, 1)
			} else {
				b = append(b, 0)
			}
		case 9:
			b = appendZigzag(b, x.DoneAtMs)
		case 10:
			b = binary.AppendUvarint(b, uint64(x.Owner))
		case 11:
			b = appendZigzag(b, x.SeenAtMs)
		}
	}
	return b
}

// encodeBldFull is the binBldFull payload of list (sorted by id).
func encodeBldFull(list []buildingJSON) []byte {
	b := make([]byte, 0, 8+len(list)*32)
	b = append(b, binBldFull)
	b = binary.AppendUvarint(b, uint64(len(list)))
	var zero buildingJSON
	prev := uint32(0)
	for i := range list {
		x := &list[i]
		b = appendBldRecord(b, x.ID-prev, x, bldMask(x, &zero))
		prev = x.ID
	}
	return b
}

// encodeBldPatch is the binBldPatch payload taking old to list (both
// sorted by id).
func encodeBldPatch(old, list []buildingJSON) []byte {
	b := make([]byte, 0, 16)
	b = append(b, binBldPatch)
	b = binary.AppendUvarint(b, uint64(len(list)))
	// removed ids
	var gone []uint32
	for i, j := 0, 0; i < len(old); i++ {
		for j < len(list) && list[j].ID < old[i].ID {
			j++
		}
		if j >= len(list) || list[j].ID != old[i].ID {
			gone = append(gone, old[i].ID)
		}
	}
	b = binary.AppendUvarint(b, uint64(len(gone)))
	prev := uint32(0)
	for _, id := range gone {
		b = binary.AppendUvarint(b, uint64(id-prev))
		prev = id
	}
	// changed and new
	var zero buildingJSON
	type ch struct {
		i int
		m uint64
	}
	var chs []ch
	for i, j := 0, 0; i < len(list); i++ {
		for j < len(old) && old[j].ID < list[i].ID {
			j++
		}
		base := &zero
		if j < len(old) && old[j].ID == list[i].ID {
			base = &old[j]
		}
		m := bldMask(&list[i], base)
		if base == &zero || m != 0 {
			chs = append(chs, ch{i, m})
		}
	}
	b = binary.AppendUvarint(b, uint64(len(chs)))
	prev = 0
	for _, c := range chs {
		x := &list[c.i]
		b = appendBldRecord(b, x.ID-prev, x, c.m)
		prev = x.ID
	}
	return b
}

// bldWire is the building list last sent to each binary session (patches
// are against it).
type bldWire struct {
	last map[*Client][]buildingJSON
}

// bldBinCache is one team's binary building payloads of one
// sendBuildings call: the full list, and the last patch made with the old
// list it was made from. Team members are usually sent the same list at
// the same ticks, so their old lists are one shared slice and the patch
// is encoded once.
type bldBinCache struct {
	full    []byte
	patched bool
	from    []buildingJSON
	patch   []byte
}

// sameList reports whether a and b are the same slice (same backing
// array and length; two empty lists count as the same).
func sameList(a, b []buildingJSON) bool {
	return len(a) == len(b) && (len(a) == 0 || &a[0] == &b[0])
}

// buildingsPayload is what sendBuildings queues for e: the JSON message
// js() for a JSON client; for a binary one a full list when full (a new
// session) or nothing was sent on this session yet, else a patch against
// the last list sent. list is kept as that last list, so the caller must
// never modify it afterwards. cache (nil: none) holds the binary payloads
// already made for list.
func (g *Game) buildingsPayload(e *entity, list []buildingJSON, full bool, js func() []byte, cache *bldBinCache) []byte {
	c := e.c
	if c == nil || !c.Bin {
		return js()
	}
	if cache == nil {
		cache = &bldBinCache{}
	}
	if g.bldW.last == nil {
		g.bldW.last = map[*Client][]buildingJSON{}
	}
	if len(g.bldW.last) > 2*len(g.order)+16 { // drop the sessions that ended
		live := make(map[*Client]bool, len(g.order))
		for _, o := range g.order {
			live[o.c] = true
		}
		for k := range g.bldW.last {
			if !live[k] {
				delete(g.bldW.last, k)
			}
		}
	}
	old, ok := g.bldW.last[c]
	var p []byte
	switch {
	case full || !ok:
		if cache.full == nil {
			cache.full = encodeBldFull(list)
		}
		p = cache.full
	case cache.patched && sameList(cache.from, old):
		p = cache.patch
	default:
		p = encodeBldPatch(old, list)
		cache.patched, cache.from, cache.patch = true, old, p
	}
	g.bldW.last[c] = list
	return p
}

// radarPayload is a radar message for c: JSON (js, shared by the team's
// JSON clients) or binary (bin, shared by its binary ones).
func radarPayload(c *Client, js, bin func() []byte) []byte {
	if c != nil && c.Bin {
		return bin()
	}
	return js()
}

// Territory patches (JSON, for binary sessions): a territory change goes
// to a session that joined with "bin":1 as
//
//	{"t":"territory","grid":G,"area":[a,b],"rowIdx":[j…],"rowData":[row…]}
//
// with only the rows (Territory.Rows run-length rows) that differ from the
// last broadcast; JSON sessions get the whole message. A patch replaces
// whole rows, so it is the same on the last broadcast and on a full list
// sent later (sendWarState on a join in the same tick). The worker (and
// devbot) keep the rows and put the full message back together.
type terrPatchMsg struct {
	T       string     `json:"t"`
	Grid    int        `json:"grid"`
	Area    [2]float64 `json:"area"`
	RowIdx  []int      `json:"rowIdx"`
	RowData [][]int    `json:"rowData"`
}

type terrWire struct {
	rows [][]int // the rows of the last broadcast (nil: none yet)
}

// terrPatch is the patch taking old to m (ok false: no usable old rows).
func terrPatch(old [][]int, m territoryMsg) (terrPatchMsg, bool) {
	if len(old) != len(m.Rows) {
		return terrPatchMsg{}, false
	}
	p := terrPatchMsg{T: m.T, Grid: m.Grid, Area: m.Area, RowIdx: []int{}, RowData: [][]int{}}
	for j, r := range m.Rows {
		if !slices.Equal(r, old[j]) {
			p.RowIdx = append(p.RowIdx, j)
			p.RowData = append(p.RowData, r)
		}
	}
	return p, true
}

// broadcastTerritory sends the territory to every online session: binary
// sessions a patch against the last broadcast, the rest the whole message
// (each marshalled once).
func (g *Game) broadcastTerritory() {
	m := g.territoryMsg()
	p, ok := terrPatch(g.terrW.rows, m)
	var js, pj []byte
	for _, e := range g.order {
		if !e.online() {
			continue
		}
		if ok && e.c != nil && e.c.Bin {
			if pj == nil {
				pj = mustJSON(p)
			}
			g.sendPayload(e, pj)
			continue
		}
		if js == nil {
			js = mustJSON(m)
		}
		g.sendPayload(e, js)
	}
	g.terrW.rows = m.Rows
}
