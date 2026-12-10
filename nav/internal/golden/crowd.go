package golden

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// CrowdAgentParams mirrors dtCrowdAgentParams in the crowd goldens.
type CrowdAgentParams struct {
	Radius, Height, MaxAcceleration, MaxSpeed  F32
	CollisionQueryRange, PathOptimizationRange F32
	SeparationWeight                           F32
	UpdateFlags                                int
	ObstacleAvoidanceType                      int
	QueryFilterType                            int
}

// AvoidanceParams mirrors dtObstacleAvoidanceParams.
type AvoidanceParams struct {
	VelBias, WeightDesVel, WeightCurVel, WeightSide, WeightToi, HorizTime F32
	GridSize, AdaptiveDivs, AdaptiveRings, AdaptiveDepth                  int
}

// CrowdEvent is one scripted call made before the update of Tick: add,
// remove, target, velocity, reset, params, polyFlags, removeTile, addTile.
// Result is what the C++ call returned (agent index, bool or status).
type CrowdEvent struct {
	Tick   int
	Op     string
	Agent  int
	Pos    []F32
	Vel    []F32
	Params *CrowdAgentParams
	Ref    uint32
	Flags  int
	Tx, Ty int
	Result int64
}

// CrowdAgentFrame is the state of an active agent after an update.
// N: index, state, target state, partial, corners, neighbours, corridor
// length, first poly, last poly, target ref, then corner flags, corner
// polys and neighbour indices. F: desired speed, position, velocity,
// desired velocity, avoidance velocity, corridor target, corners.
type CrowdAgentFrame struct {
	N []uint32
	F []F32
}

// CrowdFrame is the crowd state after one update.
type CrowdFrame struct {
	Vsc int // velocity sample count
	A   []CrowdAgentFrame
}

// CrowdScenario is a recorded crowd run on the navmesh of golden scenario Nav.
type CrowdScenario struct {
	Name           string
	Nav            string
	MaxAgents      int
	MaxAgentRadius F32
	Dt             F32
	Ticks          int
	Avoidance      []AvoidanceParams
	Events         []CrowdEvent
	Frames         []CrowdFrame
}

// CrowdNames lists the crowd goldens.
var CrowdNames = []string{"crowd_dungeon", "crowd_navtest_tiles", "crowd_voxel", "crowd_dense"}

func loadGz(name string, v any) error {
	f, err := os.Open(filepath.Join(Dir(), name+".json.gz"))
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	if err := json.NewDecoder(gz).Decode(v); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

// LoadCrowd reads a crowd golden.
func LoadCrowd(name string) (*CrowdScenario, error) {
	var s CrowdScenario
	if err := loadGz(name, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// AvoidanceCircle is a circle obstacle of an avoidance case.
type AvoidanceCircle struct {
	P, Vel, DVel []F32
	Rad          F32
}

// AvoidanceSegment is a segment obstacle of an avoidance case.
type AvoidanceSegment struct{ P, Q []F32 }

// AvoidanceResult is the result of one sampling call. Dbg holds the debug
// samples (vel x, vel z, size, penalty, desired, current and time penalty)
// for the first cases.
type AvoidanceResult struct {
	Ns   int
	NVel []F32
	Dbg  [][]F32
}

// AvoidanceCase is one obstacle avoidance query.
type AvoidanceCase struct {
	Pos       []F32
	Rad, Vmax F32
	Vel, DVel []F32
	Params    AvoidanceParams
	Circles   []AvoidanceCircle
	Segments  []AvoidanceSegment
	Grid      AvoidanceResult
	Adaptive  AvoidanceResult
}

// LoadAvoidanceCases reads crowd_avoidance.json.gz.
func LoadAvoidanceCases() ([]AvoidanceCase, error) {
	var s struct{ Cases []AvoidanceCase }
	if err := loadGz("crowd_avoidance", &s); err != nil {
		return nil, err
	}
	return s.Cases, nil
}
