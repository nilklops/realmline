// Ported from recastnavigation DetourCrowd/Include/DetourPathQueue.h and
// DetourCrowd/Source/DetourPathQueue.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package crowd

import "ryoiki/nav/detour"

// PathQueueRef identifies a path request (dtPathQueueRef).
type PathQueueRef uint32

// PathQInvalid is the invalid request ref (DT_PATHQ_INVALID).
const PathQInvalid PathQueueRef = 0

const pathQueueMaxQueue = 8

type pathQuery struct {
	ref PathQueueRef
	// Path find start and end location.
	startPos, endPos [3]float32
	startRef, endRef detour.PolyRef
	// Result.
	path  []detour.PolyRef
	npath int
	// State.
	status    detour.Status
	keepAlive int
	filter    detour.QueryFilter
}

// PathQueue runs up to 8 path requests with a sliced findPath, spending a
// fixed number of search iterations per update (dtPathQueue).
type PathQueue struct {
	queue       [pathQueueMaxQueue]pathQuery
	nextHandle  PathQueueRef
	maxPathSize int
	queueHead   int
	navquery    *detour.NavMeshQuery
}

// NewPathQueue creates a queue whose results hold up to maxPathSize polys
// and whose searches use up to maxSearchNodeCount nodes (dtPathQueue::init).
func NewPathQueue(maxPathSize, maxSearchNodeCount int, nav *detour.NavMesh) (*PathQueue, error) {
	q := &PathQueue{nextHandle: 1}
	nq, err := detour.NewNavMeshQuery(nav, maxSearchNodeCount)
	if err != nil {
		return nil, err
	}
	q.navquery = nq
	q.maxPathSize = maxPathSize
	for i := range q.queue {
		q.queue[i].ref = PathQInvalid
		q.queue[i].path = make([]detour.PolyRef, q.maxPathSize)
	}
	q.queueHead = 0
	return q, nil
}

// Update advances the pending requests by up to maxIters search iterations
// in total.
func (pq *PathQueue) Update(maxIters int) {
	const maxKeepAlive = 2 // in update ticks.

	// Update path request until there is nothing to update
	// or upto maxIters pathfinder iterations has been consumed.
	iterCount := maxIters

	for i := 0; i < pathQueueMaxQueue; i++ {
		q := &pq.queue[pq.queueHead%pathQueueMaxQueue]

		// Skip inactive requests.
		if q.ref == PathQInvalid {
			pq.queueHead++
			continue
		}

		// Handle completed request.
		if q.status.Succeeded() || q.status.Failed() {
			// If the path result has not been read in few frames, free the slot.
			q.keepAlive++
			if q.keepAlive > maxKeepAlive {
				q.ref = PathQInvalid
				q.status = 0
			}

			pq.queueHead++
			continue
		}

		// Handle query start.
		if q.status == 0 {
			q.status = pq.navquery.InitSlicedFindPath(q.startRef, q.endRef, q.startPos, q.endPos, q.filter, 0)
		}
		// Handle query in progress.
		if q.status.InProgress() {
			var iters int
			iters, q.status = pq.navquery.UpdateSlicedFindPath(iterCount)
			iterCount -= iters
		}
		if q.status.Succeeded() {
			var path []detour.PolyRef
			path, q.status = pq.navquery.FinalizeSlicedFindPath(pq.maxPathSize)
			q.npath = copy(q.path, path)
		}

		if iterCount <= 0 {
			break
		}

		pq.queueHead++
	}
}

// Request queues a path request and returns its ref, or PathQInvalid if the
// queue is full. The filter is kept until the request completes.
func (pq *PathQueue) Request(startRef, endRef detour.PolyRef, startPos, endPos [3]float32, filter detour.QueryFilter) PathQueueRef {
	// Find empty slot
	slot := -1
	for i := 0; i < pathQueueMaxQueue; i++ {
		if pq.queue[i].ref == PathQInvalid {
			slot = i
			break
		}
	}
	// Could not find slot.
	if slot == -1 {
		return PathQInvalid
	}

	ref := pq.nextHandle
	pq.nextHandle++
	if pq.nextHandle == PathQInvalid {
		pq.nextHandle++
	}

	q := &pq.queue[slot]
	q.ref = ref
	q.startPos = startPos
	q.startRef = startRef
	q.endPos = endPos
	q.endRef = endRef

	q.status = 0
	q.npath = 0
	q.filter = filter
	q.keepAlive = 0

	return ref
}

// RequestStatus returns the status of a request: InProgress while running,
// then Success (with details) or Failure. Unknown refs give Failure.
func (pq *PathQueue) RequestStatus(ref PathQueueRef) detour.Status {
	for i := 0; i < pathQueueMaxQueue; i++ {
		if pq.queue[i].ref == ref {
			return pq.queue[i].status
		}
	}
	return detour.Failure
}

// PathResult copies the result of a finished request to path (at most
// len(path) polys), frees the request and returns the number of polys
// copied. The status carries the search's detail bits (PartialResult).
func (pq *PathQueue) PathResult(ref PathQueueRef, path []detour.PolyRef) (int, detour.Status) {
	for i := 0; i < pathQueueMaxQueue; i++ {
		if pq.queue[i].ref == ref {
			q := &pq.queue[i]
			details := q.status & detour.StatusDetailMask
			// Free request for reuse.
			q.ref = PathQInvalid
			q.status = 0
			// Copy path
			n := copy(path, q.path[:q.npath])
			return n, details | detour.Success
		}
	}
	return 0, detour.Failure
}

// NavQuery returns the query object the queue searches with.
func (pq *PathQueue) NavQuery() *detour.NavMeshQuery { return pq.navquery }
