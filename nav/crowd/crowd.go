// Ported from recastnavigation DetourCrowd/Include/DetourCrowd.h and
// DetourCrowd/Source/DetourCrowd.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port. Agents know their pool index instead of using pointer
// arithmetic; getAgent/getEditableAgent are one method (Agent).

package crowd

import (
	"errors"

	"ryoiki/nav/detour"
)

const (
	// MaxNeighbours is the maximum number of neighbors that a crowd agent
	// can take into account for steering decisions
	// (DT_CROWDAGENT_MAX_NEIGHBOURS).
	MaxNeighbours = 6

	// MaxCorners is the maximum number of corners a crowd agent will look
	// ahead in the path (DT_CROWDAGENT_MAX_CORNERS). Due to the behavior of
	// the crowd manager, the actual number of useful corners will be one
	// less than this number.
	MaxCorners = 4

	// MaxObstAvoidanceParams is the maximum number of crowd avoidance
	// configurations (DT_CROWD_MAX_OBSTAVOIDANCE_PARAMS).
	MaxObstAvoidanceParams = 8

	// MaxQueryFilterType is the maximum number of query filter types
	// (DT_CROWD_MAX_QUERY_FILTER_TYPE).
	MaxQueryFilterType = 16
)

// Neighbour is a neighbor of an agent (dtCrowdNeighbour).
type Neighbour struct {
	Idx  int     // The index of the neighbor in the crowd.
	Dist float32 // The (squared) distance between the current agent and the neighbor.
}

// AgentState is the type of navigation mesh polygon the agent is currently
// traversing (CrowdAgentState).
type AgentState uint8

const (
	AgentStateInvalid AgentState = iota // The agent is not in a valid state.
	AgentStateWalking                   // The agent is traversing a normal navigation mesh polygon.
	AgentStateOffMesh                   // The agent is traversing an off-mesh connection.
)

// MoveRequestState is the state of an agent's move request (MoveRequestState).
type MoveRequestState uint8

const (
	TargetNone MoveRequestState = iota
	TargetFailed
	TargetValid
	TargetRequesting
	TargetWaitingForQueue
	TargetWaitingForPath
	TargetVelocity
)

// Crowd agent update flags (UpdateFlags).
const (
	AnticipateTurns   = 1
	ObstacleAvoidance = 2
	Separation        = 4
	OptimizeVis       = 8  // Use PathCorridor.OptimizePathVisibility to optimize the agent path.
	OptimizeTopo      = 16 // Use PathCorridor.OptimizePathTopology to optimize the agent path.
)

// AgentParams configures a crowd agent (dtCrowdAgentParams).
type AgentParams struct {
	Radius          float32 // Agent radius. [Limit: >= 0]
	Height          float32 // Agent height. [Limit: > 0]
	MaxAcceleration float32 // Maximum allowed acceleration. [Limit: >= 0]
	MaxSpeed        float32 // Maximum allowed speed. [Limit: >= 0]
	// Defines how close a collision element must be before it is
	// considered for steering behaviors. [Limits: > 0]
	CollisionQueryRange   float32
	PathOptimizationRange float32 // The path visibility optimization range. [Limit: > 0]
	// How aggresive the agent manager should be at avoiding collisions
	// with this agent. [Limit: >= 0]
	SeparationWeight float32
	// Flags that impact steering behavior (AnticipateTurns, ...).
	UpdateFlags uint8
	// The index of the avoidance configuration to use for the agent.
	// [Limits: 0 <= value < MaxObstAvoidanceParams]
	ObstacleAvoidanceType uint8
	// The index of the query filter used by this agent.
	QueryFilterType uint8
	// User defined data attached to the agent.
	UserData any
}

// Agent is an agent managed by a Crowd (dtCrowdAgent). Read its fields
// after Update; the crowd owns the position.
type Agent struct {
	// True if the agent is active, false if the agent is in an unused slot
	// in the agent pool.
	Active bool
	// The type of mesh polygon the agent is traversing.
	State AgentState
	// True if the agent has valid path (TargetState == TargetValid) and the
	// path does not lead to the requested position, else false.
	Partial bool
	// The path corridor the agent is using.
	Corridor PathCorridor
	// The local boundary data for the agent.
	Boundary LocalBoundary
	// Time since the agent's path corridor was optimized.
	TopologyOptTime float32
	// The known neighbors of the agent.
	Neis [MaxNeighbours]Neighbour
	// The number of neighbors.
	NNeis int
	// The desired speed.
	DesiredSpeed float32

	NPos [3]float32 // The current agent position.
	Disp [3]float32 // A temporary value used to accumulate agent displacement during iterative collision resolution.
	DVel [3]float32 // The desired velocity of the agent. Based on the current path, calculated from scratch each frame.
	NVel [3]float32 // The desired velocity adjusted by obstacle avoidance, calculated from scratch each frame.
	Vel  [3]float32 // The actual velocity of the agent. The change from NVel -> Vel is constrained by max acceleration.

	// The agent's configuration parameters.
	Params AgentParams

	// The local path corridor corners for the agent (straight path):
	// position, flags (StraightPath*) and the poly entered at the corner.
	Corners [MaxCorners]detour.StraightPathPoint
	// The number of corners.
	NCorners int

	TargetState      MoveRequestState // State of the movement request.
	TargetRef        detour.PolyRef   // Target polyref of the movement request.
	TargetPos        [3]float32       // Target position of the movement request (or velocity in case of TargetVelocity).
	TargetPathqRef   PathQueueRef     // Path finder ref.
	TargetReplan     bool             // Flag indicating that the current path is being replanned.
	TargetReplanTime float32          // Time since the agent's target was replanned.

	idx int // index in the crowd's agent pool
}

// Index returns the agent's index in the crowd.
func (ag *Agent) Index() int { return ag.idx }

type agentAnimation struct {
	active                    bool
	initPos, startPos, endPos [3]float32
	polyRef                   detour.PolyRef
	t, tmax                   float32
}

// AgentDebugInfo receives debug data for one agent from Update
// (dtCrowdAgentDebugInfo).
type AgentDebugInfo struct {
	Idx              int
	OptStart, OptEnd [3]float32
	Vod              *ObstacleAvoidanceDebugData
}

const (
	maxItersPerUpdate = 100

	maxPathQueueNodes = 4096
	maxCommonNodes    = 512
)

func tween(t, t0, t1 float32) float32 {
	return fclamp((t-t0)/(t1-t0), 0.0, 1.0)
}

func integrate(ag *Agent, dt float32) {
	// Fake dynamic constraint.
	maxDelta := ag.Params.MaxAcceleration * dt
	var dv [3]float32
	vsub(dv[:], ag.NVel[:], ag.Vel[:])
	ds := vlen(dv[:])
	if ds > maxDelta {
		vscale(dv[:], dv[:], maxDelta/ds)
	}
	vadd(ag.Vel[:], ag.Vel[:], dv[:])

	// Integrate
	if vlen(ag.Vel[:]) > 0.0001 {
		vmad(ag.NPos[:], ag.NPos[:], ag.Vel[:], dt)
	} else {
		vset(ag.Vel[:], 0, 0, 0)
	}
}

func overOffmeshConnection(ag *Agent, radius float32) bool {
	if ag.NCorners == 0 {
		return false
	}

	offMeshConnection := ag.Corners[ag.NCorners-1].Flags&detour.StraightPathOffMeshConnection != 0
	if offMeshConnection {
		distSq := vdist2DSqr(ag.NPos[:], ag.Corners[ag.NCorners-1].Pos[:])
		if distSq < radius*radius {
			return true
		}
	}

	return false
}

func getDistanceToGoal(ag *Agent, rng float32) float32 {
	if ag.NCorners == 0 {
		return rng
	}

	endOfPath := ag.Corners[ag.NCorners-1].Flags&detour.StraightPathEnd != 0
	if endOfPath {
		return fminf(vdist2D(ag.NPos[:], ag.Corners[ag.NCorners-1].Pos[:]), rng)
	}

	return rng
}

func calcSmoothSteerDirection(ag *Agent, dir []float32) {
	if ag.NCorners == 0 {
		vset(dir, 0, 0, 0)
		return
	}

	ip0 := 0
	ip1 := min(1, ag.NCorners-1)
	p0 := ag.Corners[ip0].Pos[:]
	p1 := ag.Corners[ip1].Pos[:]

	var dir0, dir1 [3]float32
	vsub(dir0[:], p0, ag.NPos[:])
	vsub(dir1[:], p1, ag.NPos[:])
	dir0[1] = 0
	dir1[1] = 0

	len0 := vlen(dir0[:])
	len1 := vlen(dir1[:])
	if len1 > 0.001 {
		vscale(dir1[:], dir1[:], 1.0/len1)
	}

	dir[0] = dir0[0] - dir1[0]*len0*0.5
	dir[1] = 0
	dir[2] = dir0[2] - dir1[2]*len0*0.5

	vnormalize(dir)
}

func calcStraightSteerDirection(ag *Agent, dir []float32) {
	if ag.NCorners == 0 {
		vset(dir, 0, 0, 0)
		return
	}
	vsub(dir, ag.Corners[0].Pos[:], ag.NPos[:])
	dir[1] = 0
	vnormalize(dir)
}

func addNeighbour(idx int, dist float32, neis []Neighbour, nneis int) int {
	maxNeis := len(neis)
	// Insert neighbour based on the distance.
	var nei *Neighbour
	if nneis == 0 {
		nei = &neis[nneis]
	} else if dist >= neis[nneis-1].Dist {
		if nneis >= maxNeis {
			return nneis
		}
		nei = &neis[nneis]
	} else {
		var i int
		for i = 0; i < nneis; i++ {
			if dist <= neis[i].Dist {
				break
			}
		}

		tgt := i + 1
		n := min(nneis-i, maxNeis-tgt)

		if n > 0 {
			copy(neis[tgt:tgt+n], neis[i:i+n])
		}
		nei = &neis[i]
	}

	*nei = Neighbour{}

	nei.Idx = idx
	nei.Dist = dist

	return min(nneis+1, maxNeis)
}

func getNeighbours(pos []float32, height, rng float32, skip *Agent, result []Neighbour,
	agents []*Agent, grid *ProximityGrid) int {
	n := 0

	const maxNeis = 32
	var ids [maxNeis]uint16
	nids := grid.QueryItems(pos[0]-rng, pos[2]-rng, pos[0]+rng, pos[2]+rng, ids[:])

	for i := 0; i < nids; i++ {
		ag := agents[ids[i]]

		if ag == skip {
			continue
		}

		// Check for overlap.
		var diff [3]float32
		vsub(diff[:], pos, ag.NPos[:])
		if fabsf(diff[1]) >= (height+ag.Params.Height)/2.0 {
			continue
		}
		diff[1] = 0
		distSqr := vlenSqr(diff[:])
		if distSqr > sqr(rng) {
			continue
		}

		n = addNeighbour(int(ids[i]), distSqr, result, n)
	}
	return n
}

func addToOptQueue(newag *Agent, agents []*Agent, nagents int) int {
	maxAgents := len(agents)
	// Insert neighbour based on greatest time.
	slot := 0
	if nagents == 0 {
		slot = nagents
	} else if newag.TopologyOptTime <= agents[nagents-1].TopologyOptTime {
		if nagents >= maxAgents {
			return nagents
		}
		slot = nagents
	} else {
		var i int
		for i = 0; i < nagents; i++ {
			if newag.TopologyOptTime >= agents[i].TopologyOptTime {
				break
			}
		}

		tgt := i + 1
		n := min(nagents-i, maxAgents-tgt)

		if n > 0 {
			copy(agents[tgt:tgt+n], agents[i:i+n])
		}
		slot = i
	}

	agents[slot] = newag

	return min(nagents+1, maxAgents)
}

func addToPathQueue(newag *Agent, agents []*Agent, nagents int) int {
	maxAgents := len(agents)
	// Insert neighbour based on greatest time.
	slot := 0
	if nagents == 0 {
		slot = nagents
	} else if newag.TargetReplanTime <= agents[nagents-1].TargetReplanTime {
		if nagents >= maxAgents {
			return nagents
		}
		slot = nagents
	} else {
		var i int
		for i = 0; i < nagents; i++ {
			if newag.TargetReplanTime >= agents[i].TargetReplanTime {
				break
			}
		}

		tgt := i + 1
		n := min(nagents-i, maxAgents-tgt)

		if n > 0 {
			copy(agents[tgt:tgt+n], agents[i:i+n])
		}
		slot = i
	}

	agents[slot] = newag

	return min(nagents+1, maxAgents)
}

// Crowd provides local steering behaviors for a group of agents (dtCrowd).
//
// Typical use: NewCrowd, set avoidance configurations with
// SetObstacleAvoidanceParams, add agents with AddAgent and give them targets
// with RequestMoveTarget; then call Update every frame and read the agents
// (ActiveAgents or Agent). The crowd owns the agent positions; to move an
// agent elsewhere remove and re-add it. Path data of a new agent is
// available after the next Update. The corridor holds at most 256 polys, so
// the crowd is meant for local movement; give far targets in steps.
//
// A Crowd is not safe for concurrent use. Tiles may be added to or removed
// from the navmesh between updates.
type Crowd struct {
	maxAgents                 int
	agents                    []Agent
	activeAgents              []*Agent
	agentAnims                []agentAnimation
	pathq                     *PathQueue
	obstacleQueryParams       [MaxObstAvoidanceParams]ObstacleAvoidanceParams
	obstacleQuery             *ObstacleAvoidanceQuery
	grid                      *ProximityGrid
	pathResult                []detour.PolyRef
	maxPathResult             int
	agentPlacementHalfExtents [3]float32
	filters                   [MaxQueryFilterType]detour.DefaultQueryFilter
	maxAgentRadius            float32
	velocitySampleCount       int
	navquery                  *detour.NavMeshQuery
}

// ErrInvalidCrowdParams is returned by NewCrowd for bad arguments.
var ErrInvalidCrowdParams = errors.New("crowd: invalid parameters")

// NewCrowd creates a crowd for up to maxAgents agents with radius at most
// maxAgentRadius on nav (dtCrowd::init).
func NewCrowd(maxAgents int, maxAgentRadius float32, nav *detour.NavMesh) (*Crowd, error) {
	c := &Crowd{}
	if err := c.Init(maxAgents, maxAgentRadius, nav); err != nil {
		return nil, err
	}
	return c, nil
}

// Init (re)initializes the crowd, dropping all agents.
func (c *Crowd) Init(maxAgents int, maxAgentRadius float32, nav *detour.NavMesh) error {
	if maxAgents < 1 || maxAgents > 0xffff || !(maxAgentRadius > 0) || nav == nil {
		return ErrInvalidCrowdParams
	}
	*c = Crowd{}

	c.maxAgents = maxAgents
	c.maxAgentRadius = maxAgentRadius

	// Larger than agent radius because it is also used for agent recovery.
	vset(c.agentPlacementHalfExtents[:], c.maxAgentRadius*2.0, c.maxAgentRadius*1.5, c.maxAgentRadius*2.0)

	c.grid = NewProximityGrid(c.maxAgents*4, maxAgentRadius*3)

	c.obstacleQuery = NewObstacleAvoidanceQuery(6, 8)

	// Init obstacle query params.
	for i := range c.obstacleQueryParams {
		params := &c.obstacleQueryParams[i]
		params.VelBias = 0.4
		params.WeightDesVel = 2.0
		params.WeightCurVel = 0.75
		params.WeightSide = 0.75
		params.WeightToi = 2.5
		params.HorizTime = 2.5
		params.GridSize = 33
		params.AdaptiveDivs = 7
		params.AdaptiveRings = 2
		params.AdaptiveDepth = 5
	}

	// Allocate temp buffer for merging paths.
	c.maxPathResult = 256
	c.pathResult = make([]detour.PolyRef, c.maxPathResult)

	pq, err := NewPathQueue(c.maxPathResult, maxPathQueueNodes, nav)
	if err != nil {
		return err
	}
	c.pathq = pq

	c.agents = make([]Agent, c.maxAgents)
	c.activeAgents = make([]*Agent, 0, c.maxAgents)
	c.agentAnims = make([]agentAnimation, c.maxAgents)

	for i := range c.agents {
		ag := &c.agents[i]
		ag.idx = i
		ag.Active = false
		ag.Corridor.init(c.maxPathResult)
		ag.Boundary.Reset()
	}

	for i := range c.agentAnims {
		c.agentAnims[i].active = false
	}

	for i := range c.filters {
		c.filters[i] = *detour.NewDefaultQueryFilter()
	}

	// The navquery is mostly used for local searches, no need for large node pool.
	nq, err := detour.NewNavMeshQuery(nav, maxCommonNodes)
	if err != nil {
		return err
	}
	c.navquery = nq

	return nil
}

// SetObstacleAvoidanceParams sets the shared avoidance configuration idx
// (0 <= idx < MaxObstAvoidanceParams).
func (c *Crowd) SetObstacleAvoidanceParams(idx int, params *ObstacleAvoidanceParams) {
	if idx >= 0 && idx < MaxObstAvoidanceParams {
		c.obstacleQueryParams[idx] = *params
	}
}

// ObstacleAvoidanceParams returns avoidance configuration idx, or nil.
func (c *Crowd) ObstacleAvoidanceParams(idx int) *ObstacleAvoidanceParams {
	if idx >= 0 && idx < MaxObstAvoidanceParams {
		return &c.obstacleQueryParams[idx]
	}
	return nil
}

// Agent returns agent idx from the pool (nil if out of range). Agents in
// the pool may not be in use; check Active.
func (c *Crowd) Agent(idx int) *Agent {
	if idx < 0 || idx >= c.maxAgents {
		return nil
	}
	return &c.agents[idx]
}

// AgentCount returns the maximum number of agents (the pool size).
func (c *Crowd) AgentCount() int { return c.maxAgents }

// UpdateAgentParameters replaces the configuration of agent idx.
func (c *Crowd) UpdateAgentParameters(idx int, params *AgentParams) {
	if idx < 0 || idx >= c.maxAgents {
		return
	}
	c.agents[idx].Params = *params
}

// AddAgent adds an agent at pos (moved to the nearest navmesh point) and
// returns its index, or -1 if the pool is full.
func (c *Crowd) AddAgent(pos [3]float32, params *AgentParams) int {
	// Find empty slot.
	idx := -1
	for i := 0; i < c.maxAgents; i++ {
		if !c.agents[i].Active {
			idx = i
			break
		}
	}
	if idx == -1 {
		return -1
	}

	ag := &c.agents[idx]

	c.UpdateAgentParameters(idx, params)

	// Find nearest position on navmesh and place the agent there.
	nearest := pos
	ref, pt, _, status := c.navquery.FindNearestPoly(pos, c.agentPlacementHalfExtents, &c.filters[ag.Params.QueryFilterType])
	if status.Failed() {
		nearest = pos
		ref = 0
	} else if ref != 0 {
		nearest = pt
	}

	ag.Corridor.Reset(ref, nearest)
	ag.Boundary.Reset()
	ag.Partial = false

	ag.TopologyOptTime = 0
	ag.TargetReplanTime = 0
	ag.NNeis = 0

	vset(ag.DVel[:], 0, 0, 0)
	vset(ag.NVel[:], 0, 0, 0)
	vset(ag.Vel[:], 0, 0, 0)
	ag.NPos = nearest

	ag.DesiredSpeed = 0

	if ref != 0 {
		ag.State = AgentStateWalking
	} else {
		ag.State = AgentStateInvalid
	}

	ag.TargetState = TargetNone

	ag.Active = true

	return idx
}

// RemoveAgent deactivates agent idx; its slot can be reused.
func (c *Crowd) RemoveAgent(idx int) {
	if idx >= 0 && idx < c.maxAgents {
		c.agents[idx].Active = false
	}
}

func (c *Crowd) requestMoveTargetReplan(idx int, ref detour.PolyRef, pos [3]float32) bool {
	if idx < 0 || idx >= c.maxAgents {
		return false
	}

	ag := &c.agents[idx]

	// Initialize request.
	ag.TargetRef = ref
	ag.TargetPos = pos
	ag.TargetPathqRef = PathQInvalid
	ag.TargetReplan = true
	if ag.TargetRef != 0 {
		ag.TargetState = TargetRequesting
	} else {
		ag.TargetState = TargetFailed
	}

	return true
}

// RequestMoveTarget submits a new move request: go to pos in poly ref. The
// request is processed during the next Update.
func (c *Crowd) RequestMoveTarget(idx int, ref detour.PolyRef, pos [3]float32) bool {
	if idx < 0 || idx >= c.maxAgents {
		return false
	}
	if ref == 0 {
		return false
	}

	ag := &c.agents[idx]

	// Initialize request.
	ag.TargetRef = ref
	ag.TargetPos = pos
	ag.TargetPathqRef = PathQInvalid
	ag.TargetReplan = false
	if ag.TargetRef != 0 {
		ag.TargetState = TargetRequesting
	} else {
		ag.TargetState = TargetFailed
	}

	return true
}

// RequestMoveVelocity makes agent idx move with velocity vel.
func (c *Crowd) RequestMoveVelocity(idx int, vel [3]float32) bool {
	if idx < 0 || idx >= c.maxAgents {
		return false
	}

	ag := &c.agents[idx]

	// Initialize request.
	ag.TargetRef = 0
	ag.TargetPos = vel
	ag.TargetPathqRef = PathQInvalid
	ag.TargetReplan = false
	ag.TargetState = TargetVelocity

	return true
}

// ResetMoveTarget clears the move request of agent idx.
func (c *Crowd) ResetMoveTarget(idx int) bool {
	if idx < 0 || idx >= c.maxAgents {
		return false
	}

	ag := &c.agents[idx]

	// Initialize request.
	ag.TargetRef = 0
	vset(ag.TargetPos[:], 0, 0, 0)
	vset(ag.DVel[:], 0, 0, 0)
	ag.TargetPathqRef = PathQInvalid
	ag.TargetReplan = false
	ag.TargetState = TargetNone

	return true
}

// ActiveAgents appends the active agents to dst and returns it.
func (c *Crowd) ActiveAgents(dst []*Agent) []*Agent {
	for i := 0; i < c.maxAgents; i++ {
		if !c.agents[i].Active {
			continue
		}
		dst = append(dst, &c.agents[i])
	}
	return dst
}

func (c *Crowd) updateMoveRequest(dt float32) {
	const pathMaxAgents = 8
	var queue [pathMaxAgents]*Agent
	nqueue := 0

	// Fire off new requests.
	for i := 0; i < c.maxAgents; i++ {
		ag := &c.agents[i]
		if !ag.Active {
			continue
		}
		if ag.State == AgentStateInvalid {
			continue
		}
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}

		if ag.TargetState == TargetRequesting {
			path := ag.Corridor.Path()
			npath := len(path)

			const maxRes = 32
			var reqPos [3]float32
			var reqPathBuf [maxRes]detour.PolyRef // The path to the request location
			reqPathCount := 0

			// Quick search towards the goal.
			const maxIter = 20
			filter := &c.filters[ag.Params.QueryFilterType]
			c.navquery.InitSlicedFindPath(path[0], ag.TargetRef, ag.NPos, ag.TargetPos, filter, 0)
			c.navquery.UpdateSlicedFindPath(maxIter)
			var status detour.Status
			var reqPath []detour.PolyRef
			if ag.TargetReplan { // && npath > 10)
				// Try to use existing steady path during replan if possible.
				reqPath, status = c.navquery.FinalizeSlicedFindPathPartial(path[:npath], maxRes)
			} else {
				// Try to move towards target when goal changes.
				reqPath, status = c.navquery.FinalizeSlicedFindPath(maxRes)
			}
			reqPathCount = copy(reqPathBuf[:], reqPath)

			if !status.Failed() && reqPathCount > 0 {
				// In progress or succeed.
				if reqPathBuf[reqPathCount-1] != ag.TargetRef {
					// Partial path, constrain target position inside the last polygon.
					reqPos, _, status = c.navquery.ClosestPointOnPoly(reqPathBuf[reqPathCount-1], ag.TargetPos)
					if status.Failed() {
						reqPathCount = 0
					}
				} else {
					reqPos = ag.TargetPos
				}
			} else {
				reqPathCount = 0
			}

			if reqPathCount == 0 {
				// Could not find path, start the request from current location.
				reqPos = ag.NPos
				reqPathBuf[0] = path[0]
				reqPathCount = 1
			}

			ag.Corridor.SetCorridor(reqPos, reqPathBuf[:reqPathCount])
			ag.Boundary.Reset()
			ag.Partial = false

			if reqPathBuf[reqPathCount-1] == ag.TargetRef {
				ag.TargetState = TargetValid
				ag.TargetReplanTime = 0.0
			} else {
				// The path is longer or potentially unreachable, full plan.
				ag.TargetState = TargetWaitingForQueue
			}
		}

		if ag.TargetState == TargetWaitingForQueue {
			nqueue = addToPathQueue(ag, queue[:], nqueue)
		}
	}

	for i := 0; i < nqueue; i++ {
		ag := queue[i]
		ag.TargetPathqRef = c.pathq.Request(ag.Corridor.LastPoly(), ag.TargetRef,
			ag.Corridor.Target(), ag.TargetPos, &c.filters[ag.Params.QueryFilterType])
		if ag.TargetPathqRef != PathQInvalid {
			ag.TargetState = TargetWaitingForPath
		}
	}

	// Update requests.
	c.pathq.Update(maxItersPerUpdate)

	var status detour.Status

	// Process path results.
	for i := 0; i < c.maxAgents; i++ {
		ag := &c.agents[i]
		if !ag.Active {
			continue
		}
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}

		if ag.TargetState == TargetWaitingForPath {
			// Poll path queue.
			status = c.pathq.RequestStatus(ag.TargetPathqRef)
			if status.Failed() {
				// Path find failed, retry if the target location is still valid.
				ag.TargetPathqRef = PathQInvalid
				if ag.TargetRef != 0 {
					ag.TargetState = TargetRequesting
				} else {
					ag.TargetState = TargetFailed
				}
				ag.TargetReplanTime = 0.0
			} else if status.Succeeded() {
				path := ag.Corridor.Path()
				npath := len(path)

				// Apply results.
				targetPos := ag.TargetPos

				res := c.pathResult
				valid := true
				var nres int
				nres, status = c.pathq.PathResult(ag.TargetPathqRef, res[:c.maxPathResult])
				if status.Failed() || nres == 0 {
					valid = false
				}

				if status.Detail(detour.PartialResult) {
					ag.Partial = true
				} else {
					ag.Partial = false
				}

				// Merge result and existing path.
				// The agent might have moved whilst the request is
				// being processed, so the path may have changed.
				// We assume that the end of the path is at the same location
				// where the request was issued.

				// The last ref in the old path should be the same as
				// the location where the request was issued..
				if valid && path[npath-1] != res[0] {
					valid = false
				}

				if valid {
					// Put the old path infront of the old path.
					if npath > 1 {
						// Make space for the old path.
						if (npath-1)+nres > c.maxPathResult {
							nres = c.maxPathResult - (npath - 1)
						}

						copy(res[npath-1:npath-1+nres], res[:nres])
						// Copy old path in the beginning.
						copy(res[:npath-1], path[:npath-1])
						nres += npath - 1

						// Remove trackbacks
						for j := 0; j < nres; j++ {
							if j-1 >= 0 && j+1 < nres {
								if res[j-1] == res[j+1] {
									copy(res[j-1:], res[j+1:nres])
									nres -= 2
									j -= 2
								}
							}
						}
					}

					// Check for partial path.
					if res[nres-1] != ag.TargetRef {
						// Partial path, constrain target position inside the last polygon.
						nearest, _, st := c.navquery.ClosestPointOnPoly(res[nres-1], targetPos)
						status = st
						if status.Succeeded() {
							targetPos = nearest
						} else {
							valid = false
						}
					}
				}

				if valid {
					// Set current corridor.
					ag.Corridor.SetCorridor(targetPos, res[:nres])
					// Force to update boundary.
					ag.Boundary.Reset()
					ag.TargetState = TargetValid
				} else {
					// Something went wrong.
					ag.TargetState = TargetFailed
				}

				ag.TargetReplanTime = 0.0
			}
		}
	}
}

func (c *Crowd) updateTopologyOptimization(agents []*Agent, dt float32) {
	if len(agents) == 0 {
		return
	}

	const optTimeThr = 0.5 // seconds
	const optMaxAgents = 1
	var queue [optMaxAgents]*Agent
	nqueue := 0

	for _, ag := range agents {
		if ag.State != AgentStateWalking {
			continue
		}
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}
		if ag.Params.UpdateFlags&OptimizeTopo == 0 {
			continue
		}
		ag.TopologyOptTime += dt
		if ag.TopologyOptTime >= optTimeThr {
			nqueue = addToOptQueue(ag, queue[:], nqueue)
		}
	}

	for i := 0; i < nqueue; i++ {
		ag := queue[i]
		ag.Corridor.OptimizePathTopology(c.navquery, &c.filters[ag.Params.QueryFilterType])
		ag.TopologyOptTime = 0
	}
}

func (c *Crowd) checkPathValidity(agents []*Agent, dt float32) {
	const checkLookahead = 10
	const targetReplanDelay = 1.0 // seconds

	for _, ag := range agents {
		if ag.State != AgentStateWalking {
			continue
		}

		ag.TargetReplanTime += dt

		replan := false

		// First check that the current location is valid.
		idx := ag.idx
		filter := &c.filters[ag.Params.QueryFilterType]
		agentRef := ag.Corridor.FirstPoly()
		agentPos := ag.NPos
		if !c.navquery.IsValidPolyRef(agentRef, filter) {
			// Current location is not valid, try to reposition.
			// TODO: this can snap agents, how to handle that?
			nearest := agentPos
			agentRef = 0
			ref, pt, _, st := c.navquery.FindNearestPoly(ag.NPos, c.agentPlacementHalfExtents, filter)
			if st.Succeeded() {
				agentRef = ref
				if ref != 0 {
					nearest = pt
				}
			}
			agentPos = nearest

			if agentRef == 0 {
				// Could not find location in navmesh, set state to invalid.
				ag.Corridor.Reset(0, agentPos)
				ag.Partial = false
				ag.Boundary.Reset()
				ag.State = AgentStateInvalid
				continue
			}

			// Make sure the first polygon is valid, but leave other valid
			// polygons in the path so that replanner can adjust the path better.
			ag.Corridor.FixPathStart(agentRef, agentPos)
			// ag.Corridor.TrimInvalidPath(agentRef, agentPos, c.navquery, filter)
			ag.Boundary.Reset()
			ag.NPos = agentPos

			replan = true
		}

		// If the agent does not have move target or is controlled by velocity, no need to recover the target nor replan.
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}

		// Try to recover move request position.
		if ag.TargetState != TargetNone && ag.TargetState != TargetFailed {
			if !c.navquery.IsValidPolyRef(ag.TargetRef, filter) {
				// Current target is not valid, try to reposition.
				nearest := ag.TargetPos
				ag.TargetRef = 0
				ref, pt, _, st := c.navquery.FindNearestPoly(ag.TargetPos, c.agentPlacementHalfExtents, filter)
				if st.Succeeded() {
					ag.TargetRef = ref
					if ref != 0 {
						nearest = pt
					}
				}
				ag.TargetPos = nearest
				replan = true
			}
			if ag.TargetRef == 0 {
				// Failed to reposition target, fail moverequest.
				ag.Corridor.Reset(agentRef, agentPos)
				ag.Partial = false
				ag.TargetState = TargetNone
			}
		}

		// If nearby corridor is not valid, replan.
		if !ag.Corridor.IsValid(checkLookahead, c.navquery, filter) {
			// Fix current path.
			// ag.Corridor.TrimInvalidPath(agentRef, agentPos, c.navquery, filter)
			// ag.Boundary.Reset()
			replan = true
		}

		// If the end of the path is near and it is not the requested location, replan.
		if ag.TargetState == TargetValid {
			if ag.TargetReplanTime > targetReplanDelay &&
				ag.Corridor.PathCount() < checkLookahead &&
				ag.Corridor.LastPoly() != ag.TargetRef {
				replan = true
			}
		}

		// Try to replan path to goal.
		if replan {
			if ag.TargetState != TargetNone {
				c.requestMoveTargetReplan(idx, ag.TargetRef, ag.TargetPos)
			}
		}
	}
}

// Update updates the steering and positions of all agents by dt seconds.
// debug is optional (nil).
func (c *Crowd) Update(dt float32, debug *AgentDebugInfo) {
	c.velocitySampleCount = 0

	debugIdx := -1
	if debug != nil {
		debugIdx = debug.Idx
	}

	c.activeAgents = c.ActiveAgents(c.activeAgents[:0])
	agents := c.activeAgents
	nagents := len(agents)

	// Check that all agents still have valid paths.
	c.checkPathValidity(agents, dt)

	// Update async move request and path finder.
	c.updateMoveRequest(dt)

	// Optimize path topology.
	c.updateTopologyOptimization(agents, dt)

	// Register agents to proximity grid.
	c.grid.Clear()
	for i := 0; i < nagents; i++ {
		ag := agents[i]
		p := ag.NPos[:]
		r := ag.Params.Radius
		c.grid.AddItem(uint16(i), p[0]-r, p[2]-r, p[0]+r, p[2]+r)
	}

	// Get nearby navmesh segments and agents to collide with.
	for i := 0; i < nagents; i++ {
		ag := agents[i]
		if ag.State != AgentStateWalking {
			continue
		}

		// Update the collision boundary after certain distance has been passed or
		// if it has become invalid.
		filter := &c.filters[ag.Params.QueryFilterType]
		updateThr := ag.Params.CollisionQueryRange * 0.25
		if vdist2DSqr(ag.NPos[:], ag.Boundary.center[:]) > sqr(updateThr) ||
			!ag.Boundary.IsValid(c.navquery, filter) {
			ag.Boundary.Update(ag.Corridor.FirstPoly(), ag.NPos, ag.Params.CollisionQueryRange,
				c.navquery, filter)
		}
		// Query neighbour agents
		ag.NNeis = getNeighbours(ag.NPos[:], ag.Params.Height, ag.Params.CollisionQueryRange,
			ag, ag.Neis[:], agents, c.grid)
		for j := 0; j < ag.NNeis; j++ {
			ag.Neis[j].Idx = agents[ag.Neis[j].Idx].idx
		}
	}

	// Find next corner to steer to.
	for i := 0; i < nagents; i++ {
		ag := agents[i]

		if ag.State != AgentStateWalking {
			continue
		}
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}

		// Find corners for steering
		filter := &c.filters[ag.Params.QueryFilterType]
		ag.NCorners = ag.Corridor.FindCorners(ag.Corners[:], c.navquery, filter)

		// Check to see if the corner after the next corner is directly visible,
		// and short cut to there.
		if ag.Params.UpdateFlags&OptimizeVis != 0 && ag.NCorners > 0 {
			target := ag.Corners[min(1, ag.NCorners-1)].Pos
			ag.Corridor.OptimizePathVisibility(target, ag.Params.PathOptimizationRange, c.navquery, filter)

			// Copy data for debug purposes.
			if debugIdx == i {
				debug.OptStart = ag.Corridor.Pos()
				debug.OptEnd = target
			}
		} else {
			// Copy data for debug purposes.
			if debugIdx == i {
				debug.OptStart = [3]float32{}
				debug.OptEnd = [3]float32{}
			}
		}
	}

	// Trigger off-mesh connections (depends on corners).
	for i := 0; i < nagents; i++ {
		ag := agents[i]

		if ag.State != AgentStateWalking {
			continue
		}
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			continue
		}

		// Check
		triggerRadius := ag.Params.Radius * 2.25
		if overOffmeshConnection(ag, triggerRadius) {
			// Prepare to off-mesh connection.
			anim := &c.agentAnims[ag.idx]

			// Adjust the path over the off-mesh connection.
			refs, startPos, endPos, ok := ag.Corridor.MoveOverOffmeshConnection(ag.Corners[ag.NCorners-1].Ref, c.navquery)
			if ok {
				anim.startPos = startPos
				anim.endPos = endPos
				anim.initPos = ag.NPos
				anim.polyRef = refs[1]
				anim.active = true
				anim.t = 0.0
				anim.tmax = (vdist2D(anim.startPos[:], anim.endPos[:]) / ag.Params.MaxSpeed) * 0.5

				ag.State = AgentStateOffMesh
				ag.NCorners = 0
				ag.NNeis = 0
				continue
			} else {
				// Path validity check will ensure that bad/blocked connections will be replanned.
			}
		}
	}

	// Calculate steering.
	for i := 0; i < nagents; i++ {
		ag := agents[i]

		if ag.State != AgentStateWalking {
			continue
		}
		if ag.TargetState == TargetNone {
			continue
		}

		var dvel [3]float32

		if ag.TargetState == TargetVelocity {
			dvel = ag.TargetPos
			ag.DesiredSpeed = vlen(ag.TargetPos[:])
		} else {
			// Calculate steering direction.
			if ag.Params.UpdateFlags&AnticipateTurns != 0 {
				calcSmoothSteerDirection(ag, dvel[:])
			} else {
				calcStraightSteerDirection(ag, dvel[:])
			}

			// Calculate speed scale, which tells the agent to slowdown at the end of the path.
			slowDownRadius := ag.Params.Radius * 2 // TODO: make less hacky.
			speedScale := getDistanceToGoal(ag, slowDownRadius) / slowDownRadius

			ag.DesiredSpeed = ag.Params.MaxSpeed
			vscale(dvel[:], dvel[:], ag.DesiredSpeed*speedScale)
		}

		// Separation
		if ag.Params.UpdateFlags&Separation != 0 {
			separationDist := ag.Params.CollisionQueryRange
			invSeparationDist := 1.0 / separationDist
			separationWeight := ag.Params.SeparationWeight

			var w float32
			var disp [3]float32

			for j := 0; j < ag.NNeis; j++ {
				nei := &c.agents[ag.Neis[j].Idx]

				var diff [3]float32
				vsub(diff[:], ag.NPos[:], nei.NPos[:])
				diff[1] = 0

				distSqr := vlenSqr(diff[:])
				if distSqr < 0.00001 {
					continue
				}
				if distSqr > sqr(separationDist) {
					continue
				}
				dist := sqrtf(distSqr)
				weight := separationWeight * (1.0 - sqr(dist*invSeparationDist))

				vmad(disp[:], disp[:], diff[:], weight/dist)
				w += 1.0
			}

			if w > 0.0001 {
				// Adjust desired velocity.
				vmad(dvel[:], dvel[:], disp[:], 1.0/w)
				// Clamp desired velocity to desired speed.
				speedSqr := vlenSqr(dvel[:])
				desiredSqr := sqr(ag.DesiredSpeed)
				if speedSqr > desiredSqr {
					vscale(dvel[:], dvel[:], desiredSqr/speedSqr)
				}
			}
		}

		// Set the desired velocity.
		ag.DVel = dvel
	}

	// Velocity planning.
	for i := 0; i < nagents; i++ {
		ag := agents[i]

		if ag.State != AgentStateWalking {
			continue
		}

		if ag.Params.UpdateFlags&ObstacleAvoidance != 0 {
			c.obstacleQuery.Reset()

			// Add neighbours as obstacles.
			for j := 0; j < ag.NNeis; j++ {
				nei := &c.agents[ag.Neis[j].Idx]
				c.obstacleQuery.AddCircle(nei.NPos, nei.Params.Radius, nei.Vel, nei.DVel)
			}

			// Append neighbour segments as obstacles.
			for j := 0; j < ag.Boundary.nsegs; j++ {
				s := &ag.Boundary.segs[j].s
				if triArea2D(ag.NPos[:], s[0:3], s[3:6]) < 0.0 {
					continue
				}
				c.obstacleQuery.AddSegment([3]float32{s[0], s[1], s[2]}, [3]float32{s[3], s[4], s[5]})
			}

			var vod *ObstacleAvoidanceDebugData
			if debugIdx == i {
				vod = debug.Vod
			}

			// Sample new safe velocity.
			adaptive := true
			ns := 0

			params := &c.obstacleQueryParams[ag.Params.ObstacleAvoidanceType]

			if adaptive {
				ag.NVel, ns = c.obstacleQuery.SampleVelocityAdaptive(ag.NPos, ag.Params.Radius, ag.DesiredSpeed,
					ag.Vel, ag.DVel, params, vod)
			} else {
				ag.NVel, ns = c.obstacleQuery.SampleVelocityGrid(ag.NPos, ag.Params.Radius, ag.DesiredSpeed,
					ag.Vel, ag.DVel, params, vod)
			}
			c.velocitySampleCount += ns
		} else {
			// If not using velocity planning, new velocity is directly the desired velocity.
			ag.NVel = ag.DVel
		}
	}

	// Integrate.
	for i := 0; i < nagents; i++ {
		ag := agents[i]
		if ag.State != AgentStateWalking {
			continue
		}
		integrate(ag, dt)
	}

	// Handle collisions.
	const collisionResolveFactor = 0.7

	for iter := 0; iter < 4; iter++ {
		for i := 0; i < nagents; i++ {
			ag := agents[i]
			idx0 := ag.idx

			if ag.State != AgentStateWalking {
				continue
			}

			vset(ag.Disp[:], 0, 0, 0)

			var w float32

			for j := 0; j < ag.NNeis; j++ {
				nei := &c.agents[ag.Neis[j].Idx]
				idx1 := nei.idx

				var diff [3]float32
				vsub(diff[:], ag.NPos[:], nei.NPos[:])
				diff[1] = 0

				dist := vlenSqr(diff[:])
				if dist > sqr(ag.Params.Radius+nei.Params.Radius) {
					continue
				}
				dist = sqrtf(dist)
				pen := (ag.Params.Radius + nei.Params.Radius) - dist
				if dist < 0.0001 {
					// Agents on top of each other, try to choose diverging separation directions.
					if idx0 > idx1 {
						vset(diff[:], -ag.DVel[2], 0, ag.DVel[0])
					} else {
						vset(diff[:], ag.DVel[2], 0, -ag.DVel[0])
					}
					pen = 0.01
				} else {
					pen = (1.0 / dist) * (pen * 0.5) * collisionResolveFactor
				}

				vmad(ag.Disp[:], ag.Disp[:], diff[:], pen)

				w += 1.0
			}

			if w > 0.0001 {
				iw := 1.0 / w
				vscale(ag.Disp[:], ag.Disp[:], iw)
			}
		}

		for i := 0; i < nagents; i++ {
			ag := agents[i]
			if ag.State != AgentStateWalking {
				continue
			}

			vadd(ag.NPos[:], ag.NPos[:], ag.Disp[:])
		}
	}

	for i := 0; i < nagents; i++ {
		ag := agents[i]
		if ag.State != AgentStateWalking {
			continue
		}

		// Move along navmesh.
		ag.Corridor.MovePosition(ag.NPos, c.navquery, &c.filters[ag.Params.QueryFilterType])
		// Get valid constrained position back.
		ag.NPos = ag.Corridor.Pos()

		// If not using path, truncate the corridor to just one poly.
		if ag.TargetState == TargetNone || ag.TargetState == TargetVelocity {
			ag.Corridor.Reset(ag.Corridor.FirstPoly(), ag.NPos)
			ag.Partial = false
		}
	}

	// Update agents using off-mesh connection.
	for i := 0; i < nagents; i++ {
		ag := agents[i]
		anim := &c.agentAnims[ag.idx]
		if !anim.active {
			continue
		}

		anim.t += dt
		if anim.t > anim.tmax {
			// Reset animation
			anim.active = false
			// Prepare agent for walking.
			ag.State = AgentStateWalking
			continue
		}

		// Update position
		ta := anim.tmax * 0.15
		tb := anim.tmax
		if anim.t < ta {
			u := tween(anim.t, 0.0, ta)
			vlerp(ag.NPos[:], anim.initPos[:], anim.startPos[:], u)
		} else {
			u := tween(anim.t, ta, tb)
			vlerp(ag.NPos[:], anim.startPos[:], anim.endPos[:], u)
		}

		// Update velocity.
		vset(ag.Vel[:], 0, 0, 0)
		vset(ag.DVel[:], 0, 0, 0)
	}
}

// Filter returns query filter i (0 <= i < MaxQueryFilterType), or nil. It
// can be edited (getFilter/getEditableFilter).
func (c *Crowd) Filter(i int) *detour.DefaultQueryFilter {
	if i >= 0 && i < MaxQueryFilterType {
		return &c.filters[i]
	}
	return nil
}

// QueryHalfExtents returns the search half extents used to place agents
// and targets on the navmesh.
func (c *Crowd) QueryHalfExtents() [3]float32 { return c.agentPlacementHalfExtents }

// VelocitySampleCount returns the number of velocity samples taken in the
// last Update.
func (c *Crowd) VelocitySampleCount() int { return c.velocitySampleCount }

// Grid returns the crowd's proximity grid.
func (c *Crowd) Grid() *ProximityGrid { return c.grid }

// PathQueue returns the crowd's path request queue.
func (c *Crowd) PathQueue() *PathQueue { return c.pathq }

// NavMeshQuery returns the query object used by the crowd.
func (c *Crowd) NavMeshQuery() *detour.NavMeshQuery { return c.navquery }
