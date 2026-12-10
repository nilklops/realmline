// Ported from recastnavigation Recast/Source/RecastRegion.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package recast

import "errors"

type levelStackEntry struct {
	x, y, index int
}

func calculateDistanceField(chf *CompactHeightfield, src []uint16) uint16 {
	w, h := chf.Width, chf.Height
	for i := 0; i < chf.SpanCount; i++ {
		src[i] = 0xffff
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				area := chf.Areas[i]
				nc := 0
				for dir := 0; dir < 4; dir++ {
					if GetCon(s, dir) != NotConnected {
						ax := x + GetDirOffsetX(dir)
						ay := y + GetDirOffsetY(dir)
						ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
						if area == chf.Areas[ai] {
							nc++
						}
					}
				}
				if nc != 4 {
					src[i] = 0
				}
			}
		}
	}

	upd := func(i, ai, add int) {
		if int(src[ai])+add < int(src[i]) {
			src[i] = uint16(int(src[ai]) + add)
		}
	}

	// Pass 1
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if GetCon(s, 0) != NotConnected {
					ax := x + GetDirOffsetX(0)
					ay := y + GetDirOffsetY(0)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 0)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 3) != NotConnected {
						aax := ax + GetDirOffsetX(3)
						aay := ay + GetDirOffsetY(3)
						aai := int(chf.Cells[aax+aay*w].Index) + GetCon(as, 3)
						upd(i, aai, 3)
					}
				}
				if GetCon(s, 3) != NotConnected {
					ax := x + GetDirOffsetX(3)
					ay := y + GetDirOffsetY(3)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 3)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 2) != NotConnected {
						aax := ax + GetDirOffsetX(2)
						aay := ay + GetDirOffsetY(2)
						aai := int(chf.Cells[aax+aay*w].Index) + GetCon(as, 2)
						upd(i, aai, 3)
					}
				}
			}
		}
	}

	// Pass 2
	for y := h - 1; y >= 0; y-- {
		for x := w - 1; x >= 0; x-- {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if GetCon(s, 2) != NotConnected {
					ax := x + GetDirOffsetX(2)
					ay := y + GetDirOffsetY(2)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 2)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 1) != NotConnected {
						aax := ax + GetDirOffsetX(1)
						aay := ay + GetDirOffsetY(1)
						aai := int(chf.Cells[aax+aay*w].Index) + GetCon(as, 1)
						upd(i, aai, 3)
					}
				}
				if GetCon(s, 1) != NotConnected {
					ax := x + GetDirOffsetX(1)
					ay := y + GetDirOffsetY(1)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 1)
					as := &chf.Spans[ai]
					upd(i, ai, 2)
					if GetCon(as, 0) != NotConnected {
						aax := ax + GetDirOffsetX(0)
						aay := ay + GetDirOffsetY(0)
						aai := int(chf.Cells[aax+aay*w].Index) + GetCon(as, 0)
						upd(i, aai, 3)
					}
				}
			}
		}
	}

	var maxDist uint16
	for i := 0; i < chf.SpanCount; i++ {
		if src[i] > maxDist {
			maxDist = src[i]
		}
	}
	return maxDist
}

func boxBlur(chf *CompactHeightfield, thr int, src, dst []uint16) []uint16 {
	w, h := chf.Width, chf.Height
	thr *= 2
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				cd := src[i]
				if int(cd) <= thr {
					dst[i] = cd
					continue
				}
				d := int(cd)
				for dir := 0; dir < 4; dir++ {
					if GetCon(s, dir) != NotConnected {
						ax := x + GetDirOffsetX(dir)
						ay := y + GetDirOffsetY(dir)
						ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
						d += int(src[ai])
						as := &chf.Spans[ai]
						dir2 := (dir + 1) & 3
						if GetCon(as, dir2) != NotConnected {
							ax2 := ax + GetDirOffsetX(dir2)
							ay2 := ay + GetDirOffsetY(dir2)
							ai2 := int(chf.Cells[ax2+ay2*w].Index) + GetCon(as, dir2)
							d += int(src[ai2])
						} else {
							d += int(cd)
						}
					} else {
						d += int(cd) * 2
					}
				}
				dst[i] = uint16((d + 5) / 9)
			}
		}
	}
	return dst
}

func floodRegion(x, y, i int, level, r uint16, chf *CompactHeightfield,
	srcReg, srcDist []uint16, stack *[]levelStackEntry) bool {
	w := chf.Width
	area := chf.Areas[i]

	*stack = (*stack)[:0]
	*stack = append(*stack, levelStackEntry{x, y, i})
	srcReg[i] = r
	srcDist[i] = 0

	var lev uint16
	if level >= 2 {
		lev = level - 2
	}
	count := 0

	for len(*stack) > 0 {
		back := (*stack)[len(*stack)-1]
		cx, cy, ci := back.x, back.y, back.index
		*stack = (*stack)[:len(*stack)-1]

		cs := &chf.Spans[ci]

		var ar uint16
		for dir := 0; dir < 4; dir++ {
			if GetCon(cs, dir) != NotConnected {
				ax := cx + GetDirOffsetX(dir)
				ay := cy + GetDirOffsetY(dir)
				ai := int(chf.Cells[ax+ay*w].Index) + GetCon(cs, dir)
				if chf.Areas[ai] != area {
					continue
				}
				nr := srcReg[ai]
				if nr&BorderReg != 0 {
					continue
				}
				if nr != 0 && nr != r {
					ar = nr
					break
				}
				as := &chf.Spans[ai]
				dir2 := (dir + 1) & 3
				if GetCon(as, dir2) != NotConnected {
					ax2 := ax + GetDirOffsetX(dir2)
					ay2 := ay + GetDirOffsetY(dir2)
					ai2 := int(chf.Cells[ax2+ay2*w].Index) + GetCon(as, dir2)
					if chf.Areas[ai2] != area {
						continue
					}
					nr2 := srcReg[ai2]
					if nr2 != 0 && nr2 != r {
						ar = nr2
						break
					}
				}
			}
		}
		if ar != 0 {
			srcReg[ci] = 0
			continue
		}
		count++

		for dir := 0; dir < 4; dir++ {
			if GetCon(cs, dir) != NotConnected {
				ax := cx + GetDirOffsetX(dir)
				ay := cy + GetDirOffsetY(dir)
				ai := int(chf.Cells[ax+ay*w].Index) + GetCon(cs, dir)
				if chf.Areas[ai] != area {
					continue
				}
				if chf.Dist[ai] >= lev && srcReg[ai] == 0 {
					srcReg[ai] = r
					srcDist[ai] = 0
					*stack = append(*stack, levelStackEntry{ax, ay, ai})
				}
			}
		}
	}
	return count > 0
}

type dirtyEntry struct {
	index     int
	region    uint16
	distance2 uint16
}

func expandRegions(maxIter int, level uint16, chf *CompactHeightfield,
	srcReg, srcDist []uint16, stack *[]levelStackEntry, fillStack bool) {
	w, h := chf.Width, chf.Height

	if fillStack {
		*stack = (*stack)[:0]
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				c := chf.Cells[x+y*w]
				for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
					if chf.Dist[i] >= level && srcReg[i] == 0 && chf.Areas[i] != NullArea {
						*stack = append(*stack, levelStackEntry{x, y, i})
					}
				}
			}
		}
	} else {
		st := *stack
		for j := range st {
			if srcReg[st[j].index] != 0 {
				st[j].index = -1
			}
		}
	}

	var dirty []dirtyEntry
	iter := 0
	st := *stack
	for len(st) > 0 {
		failed := 0
		dirty = dirty[:0]
		for j := range st {
			x, y, i := st[j].x, st[j].y, st[j].index
			if i < 0 {
				failed++
				continue
			}
			r := srcReg[i]
			d2 := uint16(0xffff)
			area := chf.Areas[i]
			s := &chf.Spans[i]
			for dir := 0; dir < 4; dir++ {
				if GetCon(s, dir) == NotConnected {
					continue
				}
				ax := x + GetDirOffsetX(dir)
				ay := y + GetDirOffsetY(dir)
				ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
				if chf.Areas[ai] != area {
					continue
				}
				if srcReg[ai] > 0 && srcReg[ai]&BorderReg == 0 {
					if int(srcDist[ai])+2 < int(d2) {
						r = srcReg[ai]
						d2 = srcDist[ai] + 2
					}
				}
			}
			if r != 0 {
				st[j].index = -1
				dirty = append(dirty, dirtyEntry{i, r, d2})
			} else {
				failed++
			}
		}
		for _, e := range dirty {
			srcReg[e.index] = e.region
			srcDist[e.index] = e.distance2
		}
		if failed == len(st) {
			break
		}
		if level > 0 {
			iter++
			if iter >= maxIter {
				break
			}
		}
	}
}

func sortCellsByLevel(startLevel uint16, chf *CompactHeightfield, srcReg []uint16,
	stacks [][]levelStackEntry, logLevelsPerStack uint) {
	w, h := chf.Width, chf.Height
	startLevel = startLevel >> logLevelsPerStack
	nb := len(stacks)
	for j := range stacks {
		stacks[j] = stacks[j][:0]
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				if chf.Areas[i] == NullArea || srcReg[i] != 0 {
					continue
				}
				level := int(chf.Dist[i] >> logLevelsPerStack)
				sID := int(startLevel) - level
				if sID >= nb {
					continue
				}
				if sID < 0 {
					sID = 0
				}
				stacks[sID] = append(stacks[sID], levelStackEntry{x, y, i})
			}
		}
	}
}

func appendStacks(src []levelStackEntry, dst *[]levelStackEntry, srcReg []uint16) {
	for _, e := range src {
		if e.index < 0 || srcReg[e.index] != 0 {
			continue
		}
		*dst = append(*dst, e)
	}
}

type region struct {
	spanCount        int
	id               uint16
	areaType         uint8
	remap            bool
	visited          bool
	overlap          bool
	connectsToBorder bool
	ymin, ymax       uint16
	connections      []int
	floors           []int
}

func newRegion(i uint16) region {
	return region{id: i, ymin: 0xffff}
}

func removeAdjacentNeighbours(reg *region) {
	for i := 0; i < len(reg.connections) && len(reg.connections) > 1; {
		ni := (i + 1) % len(reg.connections)
		if reg.connections[i] == reg.connections[ni] {
			copy(reg.connections[i:], reg.connections[i+1:])
			reg.connections = reg.connections[:len(reg.connections)-1]
		} else {
			i++
		}
	}
}

func replaceNeighbour(reg *region, oldID, newID uint16) {
	changed := false
	for i := range reg.connections {
		if reg.connections[i] == int(oldID) {
			reg.connections[i] = int(newID)
			changed = true
		}
	}
	for i := range reg.floors {
		if reg.floors[i] == int(oldID) {
			reg.floors[i] = int(newID)
		}
	}
	if changed {
		removeAdjacentNeighbours(reg)
	}
}

func canMergeWithRegion(a, b *region) bool {
	if a.areaType != b.areaType {
		return false
	}
	n := 0
	for _, c := range a.connections {
		if c == int(b.id) {
			n++
		}
	}
	if n > 1 {
		return false
	}
	for _, f := range a.floors {
		if f == int(b.id) {
			return false
		}
	}
	return true
}

func addUniqueFloorRegion(reg *region, n int) {
	for _, f := range reg.floors {
		if f == n {
			return
		}
	}
	reg.floors = append(reg.floors, n)
}

func mergeRegions(a, b *region) bool {
	aid := a.id
	bid := b.id

	acon := append([]int(nil), a.connections...)
	bcon := b.connections

	insa := -1
	for i, c := range acon {
		if c == int(bid) {
			insa = i
			break
		}
	}
	if insa == -1 {
		return false
	}
	insb := -1
	for i, c := range bcon {
		if c == int(aid) {
			insb = i
			break
		}
	}
	if insb == -1 {
		return false
	}

	a.connections = a.connections[:0]
	for i, ni := 0, len(acon); i < ni-1; i++ {
		a.connections = append(a.connections, acon[(insa+1+i)%ni])
	}
	for i, ni := 0, len(bcon); i < ni-1; i++ {
		a.connections = append(a.connections, bcon[(insb+1+i)%ni])
	}
	removeAdjacentNeighbours(a)

	for _, f := range b.floors {
		addUniqueFloorRegion(a, f)
	}
	a.spanCount += b.spanCount
	b.spanCount = 0
	b.connections = b.connections[:0]
	return true
}

func isRegionConnectedToBorder(reg *region) bool {
	for _, c := range reg.connections {
		if c == 0 {
			return true
		}
	}
	return false
}

func isSolidEdge(chf *CompactHeightfield, srcReg []uint16, x, y, i, dir int) bool {
	s := &chf.Spans[i]
	var r uint16
	if GetCon(s, dir) != NotConnected {
		ax := x + GetDirOffsetX(dir)
		ay := y + GetDirOffsetY(dir)
		ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dir)
		r = srcReg[ai]
	}
	return r != srcReg[i]
}

func walkContourRegion(x, y, i, dir int, chf *CompactHeightfield, srcReg []uint16, cont []int) []int {
	startDir := dir
	starti := i

	ss := &chf.Spans[i]
	var curReg uint16
	if GetCon(ss, dir) != NotConnected {
		ax := x + GetDirOffsetX(dir)
		ay := y + GetDirOffsetY(dir)
		ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(ss, dir)
		curReg = srcReg[ai]
	}
	cont = append(cont, int(curReg))

	iter := 0
	for {
		iter++
		if iter >= 40000 {
			break
		}
		s := &chf.Spans[i]
		if isSolidEdge(chf, srcReg, x, y, i, dir) {
			var r uint16
			if GetCon(s, dir) != NotConnected {
				ax := x + GetDirOffsetX(dir)
				ay := y + GetDirOffsetY(dir)
				ai := int(chf.Cells[ax+ay*chf.Width].Index) + GetCon(s, dir)
				r = srcReg[ai]
			}
			if r != curReg {
				curReg = r
				cont = append(cont, int(curReg))
			}
			dir = (dir + 1) & 3
		} else {
			ni := -1
			nx := x + GetDirOffsetX(dir)
			ny := y + GetDirOffsetY(dir)
			if GetCon(s, dir) != NotConnected {
				nc := chf.Cells[nx+ny*chf.Width]
				ni = int(nc.Index) + GetCon(s, dir)
			}
			if ni == -1 {
				return cont
			}
			x = nx
			y = ny
			i = ni
			dir = (dir + 3) & 3
		}
		if starti == i && startDir == dir {
			break
		}
	}

	if len(cont) > 1 {
		for j := 0; j < len(cont); {
			nj := (j + 1) % len(cont)
			if cont[j] == cont[nj] {
				copy(cont[j:], cont[j+1:])
				cont = cont[:len(cont)-1]
			} else {
				j++
			}
		}
	}
	return cont
}

func mergeAndFilterRegions(minRegionArea, mergeRegionSize int, maxRegionID *uint16,
	chf *CompactHeightfield, srcReg []uint16, overlaps *[]int) {
	w, h := chf.Width, chf.Height
	nreg := int(*maxRegionID) + 1
	regions := make([]region, nreg)
	for i := range regions {
		regions[i] = newRegion(uint16(i))
	}

	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				r := srcReg[i]
				if r == 0 || int(r) >= nreg {
					continue
				}
				reg := &regions[r]
				reg.spanCount++

				for j := int(c.Index); j < ni; j++ {
					if i == j {
						continue
					}
					floorID := srcReg[j]
					if floorID == 0 || int(floorID) >= nreg {
						continue
					}
					if floorID == r {
						reg.overlap = true
					}
					addUniqueFloorRegion(reg, int(floorID))
				}

				if len(reg.connections) > 0 {
					continue
				}
				reg.areaType = chf.Areas[i]

				ndir := -1
				for dir := 0; dir < 4; dir++ {
					if isSolidEdge(chf, srcReg, x, y, i, dir) {
						ndir = dir
						break
					}
				}
				if ndir != -1 {
					reg.connections = walkContourRegion(x, y, i, ndir, chf, srcReg, reg.connections)
				}
			}
		}
	}

	// Remove too small regions.
	stack := make([]int, 0, 32)
	trace := make([]int, 0, 32)
	for i := 0; i < nreg; i++ {
		reg := &regions[i]
		if reg.id == 0 || reg.id&BorderReg != 0 {
			continue
		}
		if reg.spanCount == 0 {
			continue
		}
		if reg.visited {
			continue
		}
		connectsToBorder := false
		spanCount := 0
		stack = stack[:0]
		trace = trace[:0]
		reg.visited = true
		stack = append(stack, i)
		for len(stack) > 0 {
			ri := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			creg := &regions[ri]
			spanCount += creg.spanCount
			trace = append(trace, ri)
			for _, cj := range creg.connections {
				if cj&int(BorderReg) != 0 {
					connectsToBorder = true
					continue
				}
				nei := &regions[cj]
				if nei.visited {
					continue
				}
				if nei.id == 0 || nei.id&BorderReg != 0 {
					continue
				}
				stack = append(stack, int(nei.id))
				nei.visited = true
			}
		}
		if spanCount < minRegionArea && !connectsToBorder {
			for _, t := range trace {
				regions[t].spanCount = 0
				regions[t].id = 0
			}
		}
	}

	// Merge too small regions to neighbour regions.
	for {
		mergeCount := 0
		for i := 0; i < nreg; i++ {
			reg := &regions[i]
			if reg.id == 0 || reg.id&BorderReg != 0 {
				continue
			}
			if reg.overlap {
				continue
			}
			if reg.spanCount == 0 {
				continue
			}
			if reg.spanCount > mergeRegionSize && isRegionConnectedToBorder(reg) {
				continue
			}
			smallest := 0xfffffff
			mergeID := reg.id
			for _, cj := range reg.connections {
				if cj&int(BorderReg) != 0 {
					continue
				}
				mreg := &regions[cj]
				if mreg.id == 0 || mreg.id&BorderReg != 0 || mreg.overlap {
					continue
				}
				if mreg.spanCount < smallest && canMergeWithRegion(reg, mreg) && canMergeWithRegion(mreg, reg) {
					smallest = mreg.spanCount
					mergeID = mreg.id
				}
			}
			if mergeID != reg.id {
				oldID := reg.id
				target := &regions[mergeID]
				if mergeRegions(target, reg) {
					for j := 0; j < nreg; j++ {
						if regions[j].id == 0 || regions[j].id&BorderReg != 0 {
							continue
						}
						if regions[j].id == oldID {
							regions[j].id = mergeID
						}
						replaceNeighbour(&regions[j], oldID, mergeID)
					}
					mergeCount++
				}
			}
		}
		if mergeCount == 0 {
			break
		}
	}

	compressRegionIDs(regions, maxRegionID)

	for i := 0; i < chf.SpanCount; i++ {
		if srcReg[i]&BorderReg == 0 {
			srcReg[i] = regions[srcReg[i]].id
		}
	}

	for i := 0; i < nreg; i++ {
		if regions[i].overlap {
			*overlaps = append(*overlaps, int(regions[i].id))
		}
	}
}

func compressRegionIDs(regions []region, maxRegionID *uint16) {
	nreg := len(regions)
	for i := 0; i < nreg; i++ {
		regions[i].remap = false
		if regions[i].id == 0 {
			continue
		}
		if regions[i].id&BorderReg != 0 {
			continue
		}
		regions[i].remap = true
	}
	var gen uint16
	for i := 0; i < nreg; i++ {
		if !regions[i].remap {
			continue
		}
		oldID := regions[i].id
		gen++
		newID := gen
		for j := i; j < nreg; j++ {
			if regions[j].id == oldID {
				regions[j].id = newID
				regions[j].remap = false
			}
		}
	}
	*maxRegionID = gen
}

func addUniqueConnection(reg *region, n int) {
	for _, c := range reg.connections {
		if c == n {
			return
		}
	}
	reg.connections = append(reg.connections, n)
}

func mergeAndFilterLayerRegions(minRegionArea int, maxRegionID *uint16, chf *CompactHeightfield, srcReg []uint16) {
	w, h := chf.Width, chf.Height
	nreg := int(*maxRegionID) + 1
	regions := make([]region, nreg)
	for i := range regions {
		regions[i] = newRegion(uint16(i))
	}

	lregs := make([]int, 0, 32)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := chf.Cells[x+y*w]
			lregs = lregs[:0]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				area := chf.Areas[i]
				ri := srcReg[i]
				if ri == 0 || int(ri) >= nreg {
					continue
				}
				reg := &regions[ri]
				reg.spanCount++
				reg.areaType = area
				if s.Y < reg.ymin {
					reg.ymin = s.Y
				}
				if s.Y > reg.ymax {
					reg.ymax = s.Y
				}
				lregs = append(lregs, int(ri))
				for dir := 0; dir < 4; dir++ {
					if GetCon(s, dir) != NotConnected {
						ax := x + GetDirOffsetX(dir)
						ay := y + GetDirOffsetY(dir)
						ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, dir)
						rai := srcReg[ai]
						if rai > 0 && int(rai) < nreg && rai != ri {
							addUniqueConnection(reg, int(rai))
						}
						if rai&BorderReg != 0 {
							reg.connectsToBorder = true
						}
					}
				}
			}
			for i := 0; i < len(lregs)-1; i++ {
				for j := i + 1; j < len(lregs); j++ {
					if lregs[i] != lregs[j] {
						addUniqueFloorRegion(&regions[lregs[i]], lregs[j])
						addUniqueFloorRegion(&regions[lregs[j]], lregs[i])
					}
				}
			}
		}
	}

	layerID := uint16(1)
	for i := range regions {
		regions[i].id = 0
	}

	stack := make([]int, 0, 32)
	for i := 1; i < nreg; i++ {
		root := &regions[i]
		if root.id != 0 {
			continue
		}
		root.id = layerID
		stack = stack[:0]
		stack = append(stack, i)
		for len(stack) > 0 {
			reg := &regions[stack[0]]
			copy(stack, stack[1:])
			stack = stack[:len(stack)-1]

			ncons := len(reg.connections)
			for j := 0; j < ncons; j++ {
				nei := reg.connections[j]
				regn := &regions[nei]
				if regn.id != 0 {
					continue
				}
				if reg.areaType != regn.areaType {
					continue
				}
				overlap := false
				for _, f := range root.floors {
					if f == nei {
						overlap = true
						break
					}
				}
				if overlap {
					continue
				}
				stack = append(stack, nei)
				regn.id = layerID
				for _, f := range regn.floors {
					addUniqueFloorRegion(root, f)
				}
				if regn.ymin < root.ymin {
					root.ymin = regn.ymin
				}
				if regn.ymax > root.ymax {
					root.ymax = regn.ymax
				}
				root.spanCount += regn.spanCount
				regn.spanCount = 0
				root.connectsToBorder = root.connectsToBorder || regn.connectsToBorder
			}
		}
		layerID++
	}

	for i := 0; i < nreg; i++ {
		if regions[i].spanCount > 0 && regions[i].spanCount < minRegionArea && !regions[i].connectsToBorder {
			reg := regions[i].id
			for j := 0; j < nreg; j++ {
				if regions[j].id == reg {
					regions[j].id = 0
				}
			}
		}
	}

	compressRegionIDs(regions, maxRegionID)

	for i := 0; i < chf.SpanCount; i++ {
		if srcReg[i]&BorderReg == 0 {
			srcReg[i] = regions[srcReg[i]].id
		}
	}
}

// BuildDistanceField builds the border distance field (rcBuildDistanceField).
func BuildDistanceField(chf *CompactHeightfield) {
	chf.Dist = nil
	src := make([]uint16, chf.SpanCount)
	dst := make([]uint16, chf.SpanCount)
	chf.MaxDistance = calculateDistanceField(chf, src)
	// boxBlur returns dst; upstream swaps so the blurred field is stored.
	chf.Dist = boxBlur(chf, 1, src, dst)
}

func paintRectRegion(minx, maxx, miny, maxy int, regID uint16, chf *CompactHeightfield, srcReg []uint16) {
	w := chf.Width
	for y := miny; y < maxy; y++ {
		for x := minx; x < maxx; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				if chf.Areas[i] != NullArea {
					srcReg[i] = regID
				}
			}
		}
	}
}

const nullNei uint16 = 0xffff

type sweepSpan struct {
	rid uint16
	id  uint16
	ns  uint16
	nei uint16
}

// ErrRegionOverflow is returned when more than 65535 regions are needed.
var ErrRegionOverflow = errors.New("recast: region id overflow")

func paintBorders(chf *CompactHeightfield, borderSize int, srcReg []uint16, id *uint16) {
	if borderSize > 0 {
		w, h := chf.Width, chf.Height
		bw := imin(w, borderSize)
		bh := imin(h, borderSize)
		paintRectRegion(0, bw, 0, h, *id|BorderReg, chf, srcReg)
		*id++
		paintRectRegion(w-bw, w, 0, h, *id|BorderReg, chf, srcReg)
		*id++
		paintRectRegion(0, w, 0, bh, *id|BorderReg, chf, srcReg)
		*id++
		paintRectRegion(0, w, h-bh, h, *id|BorderReg, chf, srcReg)
		*id++
	}
}

// sweepMonotone performs the row sweep shared by the monotone and layer
// partitioners and returns the next free region id.
func sweepMonotone(chf *CompactHeightfield, borderSize int, srcReg []uint16, id uint16) uint16 {
	w, h := chf.Width, chf.Height
	sweeps := make([]sweepSpan, imax(w, h)+1)
	prev := make([]int, 256)
	for y := borderSize; y < h-borderSize; y++ {
		if cap(prev) < int(id)+1 {
			prev = make([]int, int(id)+1)
		}
		prev = prev[:int(id)+1]
		for i := range prev {
			prev[i] = 0
		}
		rid := uint16(1)
		for x := borderSize; x < w-borderSize; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				s := &chf.Spans[i]
				if chf.Areas[i] == NullArea {
					continue
				}
				var previd uint16
				if GetCon(s, 0) != NotConnected {
					ax := x + GetDirOffsetX(0)
					ay := y + GetDirOffsetY(0)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 0)
					if srcReg[ai]&BorderReg == 0 && chf.Areas[i] == chf.Areas[ai] {
						previd = srcReg[ai]
					}
				}
				if previd == 0 {
					previd = rid
					rid++
					for int(previd) >= len(sweeps) {
						sweeps = append(sweeps, sweepSpan{})
					}
					sweeps[previd].rid = previd
					sweeps[previd].ns = 0
					sweeps[previd].nei = 0
				}
				if GetCon(s, 3) != NotConnected {
					ax := x + GetDirOffsetX(3)
					ay := y + GetDirOffsetY(3)
					ai := int(chf.Cells[ax+ay*w].Index) + GetCon(s, 3)
					if srcReg[ai] != 0 && srcReg[ai]&BorderReg == 0 && chf.Areas[i] == chf.Areas[ai] {
						nr := srcReg[ai]
						if sweeps[previd].nei == 0 || sweeps[previd].nei == nr {
							sweeps[previd].nei = nr
							sweeps[previd].ns++
							prev[nr]++
						} else {
							sweeps[previd].nei = nullNei
						}
					}
				}
				srcReg[i] = previd
			}
		}
		for i := 1; i < int(rid); i++ {
			if sweeps[i].nei != nullNei && sweeps[i].nei != 0 && prev[sweeps[i].nei] == int(sweeps[i].ns) {
				sweeps[i].id = sweeps[i].nei
			} else {
				sweeps[i].id = id
				id++
			}
		}
		for x := borderSize; x < w-borderSize; x++ {
			c := chf.Cells[x+y*w]
			for i, ni := int(c.Index), int(c.Index)+int(c.Count); i < ni; i++ {
				if srcReg[i] > 0 && srcReg[i] < rid {
					srcReg[i] = sweeps[srcReg[i]].id
				}
			}
		}
	}
	return id
}

// BuildRegionsMonotone partitions the walkable area with monotone
// partitioning (rcBuildRegionsMonotone).
func BuildRegionsMonotone(chf *CompactHeightfield, borderSize, minRegionArea, mergeRegionArea int) error {
	id := uint16(1)
	srcReg := make([]uint16, chf.SpanCount)
	paintBorders(chf, borderSize, srcReg, &id)
	chf.BorderSize = borderSize
	id = sweepMonotone(chf, borderSize, srcReg, id)

	var overlaps []int
	chf.MaxRegions = id
	mergeAndFilterRegions(minRegionArea, mergeRegionArea, &chf.MaxRegions, chf, srcReg, &overlaps)

	for i := 0; i < chf.SpanCount; i++ {
		chf.Spans[i].Reg = srcReg[i]
	}
	return nil
}

// BuildRegions partitions the walkable area with watershed partitioning
// (rcBuildRegions). BuildDistanceField must have been called first.
func BuildRegions(chf *CompactHeightfield, borderSize, minRegionArea, mergeRegionArea int) error {
	if chf.Dist == nil {
		return errors.New("recast: BuildRegions needs a distance field")
	}
	w, h := chf.Width, chf.Height
	const logNbStacks = 3
	const nbStacks = 1 << logNbStacks
	lvlStacks := make([][]levelStackEntry, nbStacks)
	for i := range lvlStacks {
		lvlStacks[i] = make([]levelStackEntry, 0, 256)
	}
	stack := make([]levelStackEntry, 0, 256)

	srcReg := make([]uint16, chf.SpanCount)
	srcDist := make([]uint16, chf.SpanCount)

	regionID := uint16(1)
	level := uint16((int(chf.MaxDistance) + 1) &^ 1)

	const expandIters = 8

	if borderSize > 0 {
		bw := imin(w, borderSize)
		bh := imin(h, borderSize)
		paintRectRegion(0, bw, 0, h, regionID|BorderReg, chf, srcReg)
		regionID++
		paintRectRegion(w-bw, w, 0, h, regionID|BorderReg, chf, srcReg)
		regionID++
		paintRectRegion(0, w, 0, bh, regionID|BorderReg, chf, srcReg)
		regionID++
		paintRectRegion(0, w, h-bh, h, regionID|BorderReg, chf, srcReg)
		regionID++
	}
	chf.BorderSize = borderSize

	sID := -1
	for level > 0 {
		if level >= 2 {
			level -= 2
		} else {
			level = 0
		}
		sID = (sID + 1) & (nbStacks - 1)

		if sID == 0 {
			sortCellsByLevel(level, chf, srcReg, lvlStacks, 1)
		} else {
			appendStacks(lvlStacks[sID-1], &lvlStacks[sID], srcReg)
		}

		expandRegions(expandIters, level, chf, srcReg, srcDist, &lvlStacks[sID], false)

		for j := 0; j < len(lvlStacks[sID]); j++ {
			cur := lvlStacks[sID][j]
			if cur.index >= 0 && srcReg[cur.index] == 0 {
				if floodRegion(cur.x, cur.y, cur.index, level, regionID, chf, srcReg, srcDist, &stack) {
					if regionID == 0xffff {
						return ErrRegionOverflow
					}
					regionID++
				}
			}
		}
	}

	expandRegions(expandIters*8, 0, chf, srcReg, srcDist, &stack, true)

	var overlaps []int
	chf.MaxRegions = regionID
	mergeAndFilterRegions(minRegionArea, mergeRegionArea, &chf.MaxRegions, chf, srcReg, &overlaps)
	// Upstream logs overlapping regions as an error but still succeeds.

	for i := 0; i < chf.SpanCount; i++ {
		chf.Spans[i].Reg = srcReg[i]
	}
	return nil
}

// BuildLayerRegions partitions the walkable area into non-overlapping
// layers (rcBuildLayerRegions).
func BuildLayerRegions(chf *CompactHeightfield, borderSize, minRegionArea int) error {
	id := uint16(1)
	srcReg := make([]uint16, chf.SpanCount)
	paintBorders(chf, borderSize, srcReg, &id)
	chf.BorderSize = borderSize
	id = sweepMonotone(chf, borderSize, srcReg, id)

	chf.MaxRegions = id
	mergeAndFilterLayerRegions(minRegionArea, &chf.MaxRegions, chf, srcReg)

	for i := 0; i < chf.SpanCount; i++ {
		chf.Spans[i].Reg = srcReg[i]
	}
	return nil
}
