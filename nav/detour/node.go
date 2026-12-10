// Ported from recastnavigation Detour/Include/DetourNode.h and Detour/Source/DetourNode.cpp.
// Copyright (c) 2009-2010 Mikko Mononen memon@inside.org (zlib license, see nav/LICENSE).
// Altered: Go port.

package detour

// Node flags (dtNodeFlags).
const (
	NodeOpen           = 0x01
	NodeClosed         = 0x02
	NodeParentDetached = 0x04 // parent of the node is not adjacent; found using raycast
)

const (
	nullIdx          uint16 = 0xffff
	nodeParentBits          = 24
	nodeStateBits           = 2
	maxStatesPerNode        = 1 << nodeStateBits
)

// Node is a search node (dtNode).
type Node struct {
	Pos   [3]float32
	Cost  float32 // cost from previous node to current node
	Total float32 // cost up to the node
	Pidx  uint32  // index to parent node (1-based, 0 = none)
	State uint8   // extra state; a poly can have several nodes with different states
	Flags uint8   // NodeOpen, NodeClosed, NodeParentDetached
	ID    PolyRef
	idx   uint32 // position in the pool
}

func hashRef(a PolyRef) uint32 {
	a += ^(a << 15)
	a ^= a >> 10
	a += a << 3
	a ^= a >> 6
	a += ^(a << 11)
	a ^= a >> 16
	return uint32(a)
}

// NodePool is a fixed-size pool of nodes hashed by poly ref (dtNodePool).
type NodePool struct {
	nodes     []Node
	first     []uint16
	next      []uint16
	maxNodes  int
	hashSize  int
	nodeCount int
}

// NewNodePool creates a node pool; hashSize must be a power of two.
func NewNodePool(maxNodes, hashSize int) *NodePool {
	p := &NodePool{
		nodes:    make([]Node, maxNodes),
		first:    make([]uint16, hashSize),
		next:     make([]uint16, maxNodes),
		maxNodes: maxNodes,
		hashSize: hashSize,
	}
	for i := range p.first {
		p.first[i] = nullIdx
	}
	for i := range p.next {
		p.next[i] = nullIdx
	}
	for i := range p.nodes {
		p.nodes[i].idx = uint32(i)
	}
	return p
}

// Clear empties the pool.
func (p *NodePool) Clear() {
	for i := range p.first {
		p.first[i] = nullIdx
	}
	p.nodeCount = 0
}

// FindNodes returns up to maxNodes nodes for id (any state).
func (p *NodePool) FindNodes(id PolyRef, maxNodes int) []*Node {
	var out []*Node
	bucket := hashRef(id) & uint32(p.hashSize-1)
	i := p.first[bucket]
	for i != nullIdx {
		if p.nodes[i].ID == id {
			if len(out) >= maxNodes {
				return out
			}
			out = append(out, &p.nodes[i])
		}
		i = p.next[i]
	}
	return out
}

// FindNode returns the node for (id, state) or nil.
func (p *NodePool) FindNode(id PolyRef, state uint8) *Node {
	bucket := hashRef(id) & uint32(p.hashSize-1)
	i := p.first[bucket]
	for i != nullIdx {
		if p.nodes[i].ID == id && p.nodes[i].State == state {
			return &p.nodes[i]
		}
		i = p.next[i]
	}
	return nil
}

// GetNode returns the node for (id, state), allocating it if needed. It
// returns nil when the pool is full.
func (p *NodePool) GetNode(id PolyRef, state uint8) *Node {
	bucket := hashRef(id) & uint32(p.hashSize-1)
	i := p.first[bucket]
	for i != nullIdx {
		if p.nodes[i].ID == id && p.nodes[i].State == state {
			return &p.nodes[i]
		}
		i = p.next[i]
	}
	if p.nodeCount >= p.maxNodes {
		return nil
	}
	i = uint16(p.nodeCount)
	p.nodeCount++
	node := &p.nodes[i]
	node.Pidx = 0
	node.Cost = 0
	node.Total = 0
	node.ID = id
	node.State = state
	node.Flags = 0
	p.next[i] = p.first[bucket]
	p.first[bucket] = i
	return node
}

// NodeIdx returns the 1-based index of node (0 for nil).
func (p *NodePool) NodeIdx(node *Node) uint32 {
	if node == nil {
		return 0
	}
	return node.idx + 1
}

// NodeAtIdx returns the node for a 1-based index (nil for 0).
func (p *NodePool) NodeAtIdx(idx uint32) *Node {
	if idx == 0 {
		return nil
	}
	return &p.nodes[idx-1]
}

// MaxNodes returns the pool capacity.
func (p *NodePool) MaxNodes() int { return p.maxNodes }

// HashSize returns the hash table size.
func (p *NodePool) HashSize() int { return p.hashSize }

// First returns the first node index in a hash bucket.
func (p *NodePool) First(bucket int) uint16 { return p.first[bucket] }

// Next returns the next node index in a hash chain.
func (p *NodePool) Next(i int) uint16 { return p.next[i] }

// NodeCount returns the number of allocated nodes.
func (p *NodePool) NodeCount() int { return p.nodeCount }

// NodeQueue is a binary min-heap on Node.Total (dtNodeQueue).
type NodeQueue struct {
	heap     []*Node
	capacity int
	size     int
}

// NewNodeQueue creates a queue holding up to n nodes.
func NewNodeQueue(n int) *NodeQueue {
	return &NodeQueue{heap: make([]*Node, n+1), capacity: n}
}

func (q *NodeQueue) Clear()        { q.size = 0 }
func (q *NodeQueue) Top() *Node    { return q.heap[0] }
func (q *NodeQueue) Empty() bool   { return q.size == 0 }
func (q *NodeQueue) Capacity() int { return q.capacity }

func (q *NodeQueue) Pop() *Node {
	result := q.heap[0]
	q.size--
	q.trickleDown(0, q.heap[q.size])
	return result
}

func (q *NodeQueue) Push(node *Node) {
	q.size++
	q.bubbleUp(q.size-1, node)
}

func (q *NodeQueue) Modify(node *Node) {
	for i := 0; i < q.size; i++ {
		if q.heap[i] == node {
			q.bubbleUp(i, node)
			return
		}
	}
}

func (q *NodeQueue) bubbleUp(i int, node *Node) {
	parent := (i - 1) / 2
	for i > 0 && q.heap[parent].Total > node.Total {
		q.heap[i] = q.heap[parent]
		i = parent
		parent = (i - 1) / 2
	}
	q.heap[i] = node
}

func (q *NodeQueue) trickleDown(i int, node *Node) {
	child := i*2 + 1
	for child < q.size {
		if child+1 < q.size && q.heap[child].Total > q.heap[child+1].Total {
			child++
		}
		q.heap[i] = q.heap[child]
		i = child
		child = i*2 + 1
	}
	q.bubbleUp(i, node)
}
