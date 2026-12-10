// Package rooms is the battle-room prototype (cmd/rooms): players enter a
// name, make or join a room, pick a side, and the room's owner starts a war
// on the existing match server (lobby/sortie StartWar). After the war the
// room is back, sides kept, ready for the next one.
//
// Lobby is the room state: plain and single-threaded (Server guards it with
// one mutex). Every change marks what must be sent again; Flush turns that
// into messages (Out) for the players' sessions. Nothing is stored on disk:
// a guest token names a player while this process runs.
package rooms

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"ryoiki/match"
)

// Limits.
const (
	MaxNameRunes  = 16
	MaxRoomRunes  = 24
	MaxChatRunes  = 100
	MaxRooms      = 200
	chatInterval  = 500 * time.Millisecond
	playerForget  = 30 * time.Minute // an offline player not in a room is forgotten
	DefaultGrace  = 30 * time.Second // an offline member is removed from a waiting room
	DefaultBattle = 60 * time.Second // ... counted from the end of its battle
)

// Room states.
const (
	Waiting  = "waiting"
	Starting = "starting" // 開始 pressed, the match is being acquired
	Battle   = "battle"
)

// Errors a command is refused with (the code the client sees).
var (
	ErrNoRoom    = errors.New("その部屋はもうありません")
	ErrFull      = errors.New("この部屋は満員です")
	ErrSideFull  = errors.New("その陣営は満員です")
	ErrNotOwner  = errors.New("部屋の主だけができます")
	ErrNotIn     = errors.New("部屋に入っていません")
	ErrBadMode   = errors.New("その人数は選べません")
	ErrBadMap    = errors.New("その地図は選べません")
	ErrBadWar    = errors.New("その試合時間は選べません")
	ErrBusy      = errors.New("戦闘中は変更できません")
	ErrTooMany   = errors.New("人数を減らす前に、陣営の人数を減らしてください")
	ErrNeedFull  = errors.New("ボットで埋めない場合は、両陣営が満員のときだけ開始できます")
	ErrTooFast   = errors.New("発言が速すぎます")
	ErrBadStyle  = errors.New("そのスタイルは選べません")
	ErrManyRooms = errors.New("部屋が多すぎます。既存の部屋に入ってください")
	ErrNoTut     = errors.New("チュートリアルはいま使えません")
	ErrTutInRoom = errors.New("部屋を出てから、チュートリアルを始めてください")
	ErrTutBusy   = errors.New("チュートリアルを準備しています")
	ErrNoRange   = errors.New("練習場はいま使えません")
	ErrRngInRoom = errors.New("部屋を出てから、練習場に入ってください")
	ErrRngBusy   = errors.New("練習場を準備しています")
)

// TutorialInfo is the tutorial a lobby offers: a solo war of Mode on the
// map in Dir (the match server runs the tutorial on it), the player playing
// Style.
type TutorialInfo struct {
	Mode, Dir, Style string
}

// MapInfo is one map a room can play.
type MapInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Dir  string `json:"-"` // the match server's -map directory
}

// ModeInfo is one war size a room can play: Per players a side.
// Lengths are the 試合時間 a room may pick (minutes, ascending; empty: the
// mode's own length only), DefaultMin the mode's own length and PickMin a
// new room's (see WarLengths).
type ModeInfo struct {
	ID         string    `json:"id"`
	Per        int       `json:"per"`
	Maps       []MapInfo `json:"maps"`
	Lengths    []int     `json:"lengths,omitempty"`
	DefaultMin int       `json:"defaultMin,omitempty"`
	PickMin    int       `json:"pickMin,omitempty"`
}

// WarChoices are the shorter war lengths a room may pick (minutes).
var WarChoices = []int{10, 15, 20, 25}

// WarPick is a new room's war length when the mode's own is longer
// (minutes): a full-length war of 25–35 minutes is long for a room.
const WarPick = 15

// WarLengths are a mode's 試合時間 choices for its max_duration_sec: the
// WarChoices shorter than its own length, and its own length (minutes);
// pick is WarPick when offered, else the mode's own length.
func WarLengths(defaultSec int) (lengths []int, defMin, pick int) {
	defMin = (defaultSec + 30) / 60
	if defMin <= 0 {
		return nil, 0, 0
	}
	for _, v := range WarChoices {
		if v < defMin {
			lengths = append(lengths, v)
		}
	}
	lengths = append(lengths, defMin)
	pick = defMin
	if slices.Contains(lengths, WarPick) {
		pick = WarPick
	}
	return lengths, defMin, pick
}

// warMin checks a room's war length v (minutes; 0: the mode's pick) for
// the mode: the length to keep (0 when the mode offers no choice).
func (md *ModeInfo) warMin(v int) (int, bool) {
	if v == 0 {
		return md.PickMin, true
	}
	return v, slices.Contains(md.Lengths, v)
}

// warSec is the match server's -war-sec of a room's length: 0 for the
// mode's own length.
func (md *ModeInfo) warSec(min int) int {
	if min <= 0 || min == md.DefaultMin {
		return 0
	}
	return min * 60
}

// Config is what a Lobby offers.
type Config struct {
	Modes  []ModeInfo // in menu order (the first is the default)
	Styles []string   // offered styles (the first is the default)
	Clock  func() time.Time
	// Grace: an offline member stays in a waiting room this long (0:
	// DefaultGrace); BattleGrace: from the end of the room's battle (0:
	// DefaultBattle)
	Grace, BattleGrace time.Duration
	// Tutorial: the tutorial offered (nil: none)
	Tutorial *TutorialInfo
	// Range: the practice range offered (nil: none; its Style is unused:
	// the player enters with its lobby style and changes it there)
	Range *TutorialInfo
}

// Player is one guest.
type Player struct {
	ID       string // public (tickets' acct, the room's member ids)
	Token    string // secret: the browser keeps it
	Name     string
	Style    string
	Online   bool
	OffSince time.Time
	Room     *Room
	// Sortie: the running battle's sortie message (the match's address and
	// this player's ticket), kept for a rejoin; nil when not in a battle
	Sortie   json.RawMessage
	lastChat time.Time
	seq      uint64 // when it joined its room
	// Tut: the key of this player's running tutorial or practice range
	// ("starting" while the sortie acquires it; "" none)
	Tut string
}

// Room is one battle room.
type Room struct {
	ID      int
	Name    string
	Mode    string
	Map     string
	Fill    bool
	WarMin  int  // 試合時間 in minutes (0: the mode's own length, no choice offered)
	warSet  bool // WarMin was picked (not the mode's pick): a new size keeps it when offered
	Owner   *Player
	Members []*Player // in join order
	Side    map[*Player]int
	State   string
	War     string           // the running battle's key (match.WarKey)
	InWar   map[*Player]bool // the members sent into the running battle
	Bots    [2]int           // the running battle's bots
	Last    string           // the last battle's outcome line
	OverAt  time.Time        // when the last battle ended
	dirty   bool
}

// Out is one message for a player's session.
type Out struct {
	To  string // Player.ID
	Msg any
}

// StartReq is a room's 開始: the war Server asks the sortie for.
type StartReq struct {
	Room   int
	Mode   string
	MapDir string
	WarSec int            // the war's length (the match server's -war-sec; 0 = the mode's own)
	Teams  map[string]int // player id → team
	Styles map[string]string
}

// Lobby is the rooms and their players.
type Lobby struct {
	cfg       Config
	players   map[string]*Player // by ID
	byToken   map[string]*Player
	rooms     map[int]*Room
	nextRoom  int
	seq       uint64
	dirtyList bool
	out       []Out
	// left: the seats given up in running battles since TakeLeft (a member
	// that left its battle or the room): the sortie gives them to bots
	left []LeftSeat
}

// LeftSeat is a seat its player gave up in running battle War.
type LeftSeat struct{ War, Acct string }

// TakeLeft returns the seats given up since the last call.
func (l *Lobby) TakeLeft() []LeftSeat {
	out := l.left
	l.left = nil
	return out
}

// quitWar takes p out of its room's running battle for good (no 「戦いに
// 戻る」): its seat goes to a bot (TakeLeft). False when p was not in it.
func (l *Lobby) quitWar(p *Player) bool {
	r := p.Room
	if r == nil || r.State != Battle || !r.InWar[p] {
		return false
	}
	delete(r.InWar, p)
	p.Sortie = nil
	l.left = append(l.left, LeftSeat{War: r.War, Acct: p.ID})
	l.touch(r)
	l.dirtyList = true
	return true
}

// LeaveWar is 「戦場を離れる」: player id leaves its room's running battle
// for good and waits in the room for the next one; a bot plays its seat.
func (l *Lobby) LeaveWar(id string) error {
	p := l.players[id]
	if p == nil || p.Room == nil {
		return ErrNotIn
	}
	if !l.quitWar(p) {
		return nil // the battle is over already (or it was not in it): nothing to give up
	}
	l.send(p, l.listFor(p))
	return nil
}

// NewLobby makes an empty lobby.
func NewLobby(cfg Config) *Lobby {
	if cfg.Clock == nil {
		cfg.Clock = time.Now
	}
	if cfg.Grace <= 0 {
		cfg.Grace = DefaultGrace
	}
	if cfg.BattleGrace <= 0 {
		cfg.BattleGrace = DefaultBattle
	}
	return &Lobby{cfg: cfg, players: map[string]*Player{}, byToken: map[string]*Player{}, rooms: map[int]*Room{}}
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// cleanName trims s and cuts it to max runes (invalid UTF-8 and control
// characters dropped).
func cleanName(s string, max int) string {
	var b strings.Builder
	n := 0
	for _, r := range strings.TrimSpace(s) {
		if r == utf8.RuneError || r < 0x20 || r == 0x7f {
			continue
		}
		if n == max {
			break
		}
		b.WriteRune(r)
		n++
	}
	return strings.TrimSpace(b.String())
}

// Player is the player with id (nil: none).
func (l *Lobby) Player(id string) *Player { return l.players[id] }

// Room is the room with id (nil: none).
func (l *Lobby) Room(id int) *Room { return l.rooms[id] }

// Hello is a session's first message: token names a known player (it comes
// back online, renamed when name is given), else a new player is made. The
// player gets its welcome, the room list and its room.
func (l *Lobby) Hello(token, name string) *Player {
	name = cleanName(name, MaxNameRunes)
	p := l.byToken[token]
	if token == "" || p == nil {
		if name == "" {
			name = "名無し"
		}
		p = &Player{ID: randHex(4), Token: randHex(16), Name: name, Style: l.defaultStyle()}
		for l.players[p.ID] != nil {
			p.ID = randHex(4)
		}
		l.players[p.ID], l.byToken[p.Token] = p, p
	} else if name != "" && name != p.Name {
		p.Name = name
		l.touch(p.Room)
	}
	p.Online, p.OffSince = true, time.Time{}
	l.touch(p.Room)
	l.send(p, l.welcome(p))
	l.send(p, l.listFor(p))
	if p.Room == nil {
		l.send(p, roomMsg{T: "room"})
	}
	return p
}

func (l *Lobby) defaultStyle() string {
	if len(l.cfg.Styles) > 0 {
		return l.cfg.Styles[0]
	}
	return ""
}

// Disconnect: the player's session ended (a reload comes back with Hello).
func (l *Lobby) Disconnect(id string) {
	p := l.players[id]
	if p == nil || !p.Online {
		return
	}
	p.Online, p.OffSince = false, l.cfg.Clock()
	l.touch(p.Room)
}

func (l *Lobby) mode(id string) *ModeInfo {
	for i := range l.cfg.Modes {
		if l.cfg.Modes[i].ID == id {
			return &l.cfg.Modes[i]
		}
	}
	return nil
}

func (md *ModeInfo) mapInfo(id string) *MapInfo {
	for i := range md.Maps {
		if md.Maps[i].ID == id {
			return &md.Maps[i]
		}
	}
	return nil
}

// Per is the room's seats a side.
func (l *Lobby) Per(r *Room) int {
	if md := l.mode(r.Mode); md != nil {
		return md.Per
	}
	return 0
}

// Humans counts the room's members per side.
func (r *Room) Humans() [2]int {
	var n [2]int
	for _, p := range r.Members {
		n[r.Side[p]]++
	}
	return n
}

// Create makes a room owned by player id (leaving its room first). warMin
// is its 試合時間 (minutes, one of the mode's Lengths; 0: the mode's pick).
func (l *Lobby) Create(id, name, mode, mapID string, fill bool, warMin int) (*Room, error) {
	p := l.players[id]
	if p == nil {
		return nil, ErrNotIn
	}
	md := l.mode(mode)
	if md == nil || len(md.Maps) == 0 {
		return nil, ErrBadMode
	}
	if mapID == "" {
		mapID = md.Maps[0].ID
	}
	if md.mapInfo(mapID) == nil {
		return nil, ErrBadMap
	}
	warSet := warMin != 0
	warMin, ok := md.warMin(warMin)
	if !ok {
		return nil, ErrBadWar
	}
	if len(l.rooms) >= MaxRooms {
		return nil, ErrManyRooms
	}
	if name = cleanName(name, MaxRoomRunes); name == "" {
		name = p.Name + " の部屋"
	}
	l.leave(p, "")
	l.nextRoom++
	r := &Room{ID: l.nextRoom, Name: name, Mode: mode, Map: mapID, Fill: fill, WarMin: warMin, warSet: warSet, Owner: p, Side: map[*Player]int{}, State: Waiting}
	l.rooms[r.ID] = r
	l.add(r, p, 0)
	l.dirtyList = true
	return r, nil
}

func (l *Lobby) add(r *Room, p *Player, team int) {
	l.seq++
	p.seq, p.Room = l.seq, r
	r.Members = append(r.Members, p)
	r.Side[p] = team
	l.touch(r)
}

// Join puts player id in room rid on the side with fewer players (A on a
// tie) that has a free seat.
func (l *Lobby) Join(id string, rid int) error {
	p, r := l.players[id], l.rooms[rid]
	if p == nil {
		return ErrNotIn
	}
	if r == nil {
		return ErrNoRoom
	}
	if p.Room == r {
		return nil
	}
	n, per := r.Humans(), l.Per(r)
	team := 0
	if n[1] < n[0] {
		team = 1
	}
	if n[team] >= per {
		return ErrFull
	}
	l.leave(p, "")
	l.add(r, p, team)
	l.dirtyList = true
	return nil
}

// Leave takes player id out of its room.
func (l *Lobby) Leave(id string) {
	if p := l.players[id]; p != nil {
		l.leave(p, "")
	}
}

// leave takes p out of its room (why: a notice for p, "" none): the
// earliest-joined remaining member becomes owner; an empty room closes.
func (l *Lobby) leave(p *Player, why string) {
	r := p.Room
	if r == nil {
		return
	}
	l.quitWar(p) // its seat in the running battle goes to a bot
	r.Members = slices.DeleteFunc(r.Members, func(q *Player) bool { return q == p })
	delete(r.Side, p)
	delete(r.InWar, p)
	p.Room, p.Sortie = nil, nil
	if r.Owner == p && len(r.Members) > 0 {
		r.Owner = r.Members[0]
	}
	if len(r.Members) == 0 {
		delete(l.rooms, r.ID)
	} else {
		l.touch(r)
	}
	l.dirtyList = true
	l.send(p, roomMsg{T: "room"})
	if why != "" {
		l.send(p, errorMsg{T: "error", Code: "kicked", Msg: why})
	}
	l.send(p, l.listFor(p))
}

// SetSide moves player id to team (0, 1) when that side has a free seat.
func (l *Lobby) SetSide(id string, team int) error {
	p := l.players[id]
	if p == nil || p.Room == nil {
		return ErrNotIn
	}
	r := p.Room
	if team != 0 && team != 1 {
		return ErrSideFull
	}
	if r.Side[p] == team {
		return nil
	}
	if r.Humans()[team] >= l.Per(r) {
		return ErrSideFull
	}
	if r.InWar[p] {
		return ErrBusy // fighting on its side now
	}
	r.Side[p] = team
	l.touch(r)
	l.dirtyList = true
	return nil
}

// Settings is a Set command: nil fields are kept.
type Settings struct {
	Mode *string `json:"mode"`
	Map  *string `json:"map"`
	Fill *bool   `json:"fill"`
	Name *string `json:"name"`
	War  *int    `json:"war"` // 試合時間 (minutes)
}

// Set changes the room's size, map, bot fill, name or war length (owner
// only, not in battle). A new size keeps the map when it is one of the
// size's, else takes the size's first, and keeps a war length picked by
// the owner when the size offers it, else takes the size's pick; it is
// refused while a side holds more players.
func (l *Lobby) Set(id string, s Settings) error {
	p := l.players[id]
	if p == nil || p.Room == nil {
		return ErrNotIn
	}
	r := p.Room
	if r.Owner != p {
		return ErrNotOwner
	}
	if r.State != Waiting {
		return ErrBusy
	}
	mode, mapID := r.Mode, r.Map
	if s.Mode != nil {
		mode = *s.Mode
	}
	md := l.mode(mode)
	if md == nil || len(md.Maps) == 0 {
		return ErrBadMode
	}
	if s.Map != nil {
		mapID = *s.Map
	} else if md.mapInfo(mapID) == nil {
		mapID = md.Maps[0].ID
	}
	if md.mapInfo(mapID) == nil {
		return ErrBadMap
	}
	warMin, warSet, ok := r.WarMin, r.warSet, true
	if s.War != nil {
		warMin, ok = md.warMin(*s.War)
		warSet = *s.War != 0
	} else if mode != r.Mode && (!warSet || !slices.Contains(md.Lengths, warMin)) {
		warMin, warSet = md.PickMin, false
	}
	if !ok {
		return ErrBadWar
	}
	if n := r.Humans(); n[0] > md.Per || n[1] > md.Per {
		return ErrTooMany
	}
	r.Mode, r.Map, r.WarMin, r.warSet = mode, mapID, warMin, warSet
	if s.Fill != nil {
		r.Fill = *s.Fill
	}
	if s.Name != nil {
		if n := cleanName(*s.Name, MaxRoomRunes); n != "" {
			r.Name = n
		}
	}
	l.touch(r)
	l.dirtyList = true
	return nil
}

// Kick removes member target from the owner's room.
func (l *Lobby) Kick(id, target string) error {
	p, t := l.players[id], l.players[target]
	if p == nil || p.Room == nil {
		return ErrNotIn
	}
	if p.Room.Owner != p {
		return ErrNotOwner
	}
	if t == nil || t.Room != p.Room || t == p {
		return ErrNotIn
	}
	l.leave(t, "部屋の主に外されました")
	return nil
}

// Rename changes player id's name (empty: kept).
func (l *Lobby) Rename(id, name string) {
	p := l.players[id]
	if name = cleanName(name, MaxNameRunes); p == nil || name == "" {
		return
	}
	p.Name = name
	l.touch(p.Room)
	l.send(p, l.welcome(p))
}

func (l *Lobby) welcome(p *Player) welcomeMsg {
	return welcomeMsg{T: "welcome", ID: p.ID, Token: p.Token, Name: p.Name, Style: p.Style, Modes: l.cfg.Modes, Styles: l.cfg.Styles, Tutorial: l.cfg.Tutorial != nil, Range: l.cfg.Range != nil}
}

// tutStarting is Player.Tut while the sortie acquires the tutorial's match.
const tutStarting = "starting"

// TutorialReq is player id's 「チュートリアル」: the tutorial's war to ask the
// sortie for (one player on team A). Refused inside a room, without a
// tutorial, and while one is being started.
func (l *Lobby) TutorialReq(id string) (*TutorialInfo, match.Entry, error) {
	p := l.players[id]
	switch {
	case p == nil:
		return nil, match.Entry{}, ErrNotIn
	case l.cfg.Tutorial == nil:
		return nil, match.Entry{}, ErrNoTut
	case p.Room != nil:
		return nil, match.Entry{}, ErrTutInRoom
	case p.Tut == tutStarting:
		return nil, match.Entry{}, ErrTutBusy
	}
	p.Tut = tutStarting
	return l.cfg.Tutorial, match.Entry{Acct: p.ID, Style: l.cfg.Tutorial.Style, Team: 0, Nation: match.NoNation}, nil
}

// RangeReq is player id's 「練習場」: the range's war to ask the sortie for
// (one player on team A, with its lobby style). Refused inside a room,
// without a range, and while a solo war (tutorial or range) is being started.
func (l *Lobby) RangeReq(id string) (*TutorialInfo, match.Entry, error) {
	p := l.players[id]
	switch {
	case p == nil:
		return nil, match.Entry{}, ErrNotIn
	case l.cfg.Range == nil:
		return nil, match.Entry{}, ErrNoRange
	case p.Room != nil:
		return nil, match.Entry{}, ErrRngInRoom
	case p.Tut == tutStarting:
		return nil, match.Entry{}, ErrRngBusy
	}
	p.Tut = tutStarting
	return l.cfg.Range, match.Entry{Acct: p.ID, Style: p.Style, Team: 0, Nation: match.NoNation}, nil
}

// TutorialStarted is the sortie's answer: the tutorial war's key, or why it
// could not start (the player is told).
func (l *Lobby) TutorialStarted(id, key string, err error) {
	l.soloStarted(id, key, "tutorial", "チュートリアル", err)
}

// RangeStarted is TutorialStarted for the practice range.
func (l *Lobby) RangeStarted(id, key string, err error) {
	l.soloStarted(id, key, "range", "練習場", err)
}

func (l *Lobby) soloStarted(id, key, code, what string, err error) {
	p := l.players[id]
	if p == nil {
		return
	}
	if err != nil {
		p.Tut = ""
		l.send(p, errorMsg{T: "error", Code: code, Msg: what + "を始められませんでした: " + err.Error()})
		return
	}
	p.Tut = key
}

// SetStyle sets the style player id's next tickets start with.
func (l *Lobby) SetStyle(id, style string) error {
	p := l.players[id]
	if p == nil {
		return ErrNotIn
	}
	if !slices.Contains(l.cfg.Styles, style) {
		return ErrBadStyle
	}
	p.Style = style
	l.touch(p.Room)
	return nil
}

// Chat sends text to player id's room.
func (l *Lobby) Chat(id, text string) error {
	p := l.players[id]
	if p == nil || p.Room == nil {
		return ErrNotIn
	}
	text = cleanName(text, MaxChatRunes)
	if text == "" {
		return nil
	}
	now := l.cfg.Clock()
	if now.Sub(p.lastChat) < chatInterval {
		return ErrTooFast
	}
	p.lastChat = now
	for _, q := range p.Room.Members {
		l.send(q, chatMsg{T: "chat", From: p.Name, Text: text, Team: p.Room.Side[p]})
	}
	return nil
}

// Start is the owner's 開始: the room's online members on their sides.
// With fill off both sides must be full. The room waits in Starting until
// Started.
func (l *Lobby) Start(id string) (*StartReq, error) {
	p := l.players[id]
	if p == nil || p.Room == nil {
		return nil, ErrNotIn
	}
	r := p.Room
	if r.Owner != p {
		return nil, ErrNotOwner
	}
	if r.State != Waiting {
		return nil, ErrBusy
	}
	md := l.mode(r.Mode)
	mi := md.mapInfo(r.Map)
	req := &StartReq{Room: r.ID, Mode: r.Mode, MapDir: mi.Dir, WarSec: md.warSec(r.WarMin), Teams: map[string]int{}, Styles: map[string]string{}}
	var n [2]int
	for _, q := range r.Members {
		if q.Online {
			req.Teams[q.ID] = r.Side[q]
			req.Styles[q.ID] = q.Style
			n[r.Side[q]]++
		}
	}
	if !r.Fill && (n[0] < md.Per || n[1] < md.Per) {
		return nil, ErrNeedFull
	}
	r.State = Starting
	l.touch(r)
	l.dirtyList = true
	return req, nil
}

// Started is the sortie's answer to a StartReq: the battle's key, or why
// it could not start (the room waits again and its owner is told).
func (l *Lobby) Started(req *StartReq, key string, err error) {
	r := l.rooms[req.Room]
	if r == nil || r.State != Starting {
		return
	}
	l.touch(r)
	l.dirtyList = true
	if err != nil {
		r.State = Waiting
		if r.Owner != nil {
			l.send(r.Owner, errorMsg{T: "error", Code: "start", Msg: "開始できませんでした: " + err.Error()})
		}
		return
	}
	r.State, r.War, r.InWar = Battle, key, map[*Player]bool{}
	var n [2]int
	for _, q := range r.Members {
		if _, ok := req.Teams[q.ID]; ok {
			r.InWar[q] = true
			n[req.Teams[q.ID]]++
		}
	}
	per := l.Per(r)
	r.Bots = [2]int{per - n[0], per - n[1]}
}

// Sortie is the sortie's ticket message for player id (t "sortie"): sent
// on, and kept for a rejoin while its battle runs.
func (l *Lobby) Sortie(id string, raw json.RawMessage) {
	p := l.players[id]
	if p == nil {
		return
	}
	p.Sortie = raw
	l.send(p, raw)
	l.touch(p.Room)
}

// RejoinReq is player id's 「戦いに戻る」: the running battle's key and the
// entry its fresh ticket is signed for; false when id was not sent into its
// room's running battle.
func (l *Lobby) RejoinReq(id string) (string, match.Entry, bool) {
	p := l.players[id]
	if p == nil || p.Room == nil || p.Room.State != Battle || !p.Room.InWar[p] || p.Room.War == "" {
		return "", match.Entry{}, false
	}
	return p.Room.War, match.Entry{Acct: p.ID, Style: p.Style, Team: p.Room.Side[p], Nation: match.NoNation}, true
}

// Result is the sortie's result message for player id (t "result").
func (l *Lobby) Result(id string, raw json.RawMessage) {
	if p := l.players[id]; p != nil {
		l.send(p, raw)
	}
}

// OutcomeLine is the room's line about a finished battle.
func OutcomeLine(winner int, ok bool) string {
	switch {
	case !ok:
		return "前の戦いは成立しませんでした"
	case winner == 0:
		return "前の戦い: 陣営A の勝利"
	case winner == 1:
		return "前の戦い: 陣営B の勝利"
	}
	return "前の戦い: 引き分け"
}

// WarOver: the battle key ended (sortie Config.WarOver): its room waits
// again, sides kept.
func (l *Lobby) WarOver(key string, winner int, ok bool) {
	for _, p := range l.players { // a tutorial or practice range
		if p.Tut == key {
			p.Tut, p.Sortie = "", nil
		}
	}
	for _, r := range l.rooms {
		if r.War != key || r.State != Battle {
			continue
		}
		for _, q := range r.Members {
			q.Sortie = nil
		}
		r.State, r.War, r.InWar, r.Bots = Waiting, "", nil, [2]int{}
		r.Last, r.OverAt = OutcomeLine(winner, ok), l.cfg.Clock()
		l.touch(r)
		l.dirtyList = true
	}
}

// Tick removes the members offline past their grace (from a waiting room)
// and forgets players offline long and in no room.
func (l *Lobby) Tick() {
	now := l.cfg.Clock()
	for _, p := range l.players {
		if p.Online {
			continue
		}
		if r := p.Room; r != nil {
			if r.State == Waiting && now.Sub(p.OffSince) >= l.cfg.Grace && now.Sub(r.OverAt) >= l.cfg.BattleGrace {
				l.leave(p, "")
			}
			continue
		}
		if now.Sub(p.OffSince) >= playerForget {
			delete(l.players, p.ID)
			delete(l.byToken, p.Token)
		}
	}
}

func (l *Lobby) touch(r *Room) {
	if r != nil {
		r.dirty = true
	}
}

func (l *Lobby) send(p *Player, v any) {
	if p.Online {
		l.out = append(l.out, Out{To: p.ID, Msg: v})
	}
}

// Flush returns the messages owed since the last Flush: the direct ones,
// then every changed room's state to its members and, when a room was made,
// changed or closed, the list to everyone not in a room.
func (l *Lobby) Flush() []Out {
	for _, id := range sortedRooms(l.rooms) {
		r := l.rooms[id]
		if !r.dirty {
			continue
		}
		r.dirty = false
		for _, p := range r.Members {
			l.send(p, l.RoomView(r, p))
		}
	}
	if l.dirtyList {
		l.dirtyList = false
		for _, id := range sortedPlayers(l.players) {
			if p := l.players[id]; p.Room == nil {
				l.send(p, l.listFor(p))
			}
		}
	}
	out := l.out
	l.out = nil
	return out
}

func sortedRooms(m map[int]*Room) []int {
	ks := make([]int, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	slices.Sort(ks)
	return ks
}

func sortedPlayers(m map[string]*Player) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	slices.Sort(ks)
	return ks
}

// ---- messages ----

type welcomeMsg struct {
	T      string     `json:"t"`
	ID     string     `json:"id"`
	Token  string     `json:"token"`
	Name   string     `json:"name"`
	Style  string     `json:"style"`
	Modes  []ModeInfo `json:"modes"`
	Styles []string   `json:"styles"`
	// Tutorial: the lobby offers the tutorial (its 「チュートリアル」 button)
	Tutorial bool `json:"tutorial,omitempty"`
	// Range: the lobby offers the practice range (its 「練習場」 button)
	Range bool `json:"range,omitempty"`
}

type errorMsg struct {
	T    string `json:"t"`
	Code string `json:"code"`
	Msg  string `json:"msg"`
}

type chatMsg struct {
	T    string `json:"t"`
	From string `json:"from"`
	Text string `json:"text"`
	Team int    `json:"team"`
}

// ListEntry is one room of the room list.
type ListEntry struct {
	ID      int    `json:"id"`
	Name    string `json:"name"`
	Mode    string `json:"mode"`
	Per     int    `json:"per"`
	Map     string `json:"map"`
	MapName string `json:"mapName"`
	Humans  [2]int `json:"humans"`
	Bots    [2]int `json:"bots"`
	State   string `json:"state"`
	War     int    `json:"war,omitempty"` // 試合時間 (minutes)
	// Rejoin: this player was sent into the room's running battle
	Rejoin bool `json:"rejoin,omitempty"`
}

type listMsg struct {
	T     string      `json:"t"`
	Rooms []ListEntry `json:"rooms"`
}

// MemberView is one member in a room column.
type MemberView struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Style  string `json:"style,omitempty"` // "" for the other side's members
	Owner  bool   `json:"owner,omitempty"`
	Online bool   `json:"online"`
	// Wait: the room is in battle and this member is not in it
	Wait bool `json:"wait,omitempty"`
}

// SideView is one room column.
type SideView struct {
	Players []MemberView `json:"players"`
	Bots    int          `json:"bots"`
}

type roomMsg struct {
	T       string     `json:"t"`
	ID      int        `json:"id"` // 0: not in a room
	Name    string     `json:"name,omitempty"`
	Mode    string     `json:"mode,omitempty"`
	Per     int        `json:"per,omitempty"`
	Map     string     `json:"map,omitempty"`
	MapName string     `json:"mapName,omitempty"`
	Fill    bool       `json:"fill,omitempty"`
	War     int        `json:"war,omitempty"` // 試合時間 (minutes)
	State   string     `json:"state,omitempty"`
	Owner   string     `json:"owner,omitempty"`
	Sides   []SideView `json:"sides,omitempty"`
	Last    string     `json:"last,omitempty"`
	// Battle: the running battle's sortie message for this member, if one
	// came; Rejoin: this member was sent into the running battle (「戦いに
	//戻る」 asks for a fresh ticket: t "rejoin")
	Battle json.RawMessage `json:"battle,omitempty"`
	Rejoin bool            `json:"rejoin,omitempty"`
}

// bots is the bot count per side shown now: the battle's, or, while
// waiting with fill on, the seats no member takes.
func (l *Lobby) bots(r *Room) [2]int {
	if r.State == Battle {
		// the seats no player of the battle holds (one that left it gave its seat to a bot)
		var n [2]int
		for q := range r.InWar {
			n[r.Side[q]]++
		}
		per := l.Per(r)
		return [2]int{max(per-n[0], 0), max(per-n[1], 0)}
	}
	if !r.Fill {
		return [2]int{}
	}
	n, per := r.Humans(), l.Per(r)
	return [2]int{max(per-n[0], 0), max(per-n[1], 0)}
}

func (l *Lobby) mapName(r *Room) string {
	if md := l.mode(r.Mode); md != nil {
		if mi := md.mapInfo(r.Map); mi != nil {
			return mi.Name
		}
	}
	return r.Map
}

// RoomView is room r as member p sees it. The other side's members come
// without their style: a side sees only its own composition (the enemy's
// player count stays visible).
func (l *Lobby) RoomView(r *Room, p *Player) roomMsg {
	v := roomMsg{T: "room", ID: r.ID, Name: r.Name, Mode: r.Mode, Per: l.Per(r), Map: r.Map, MapName: l.mapName(r), Fill: r.Fill, War: r.WarMin,
		State: r.State, Owner: r.Owner.ID, Last: r.Last, Sides: make([]SideView, 2)}
	bots := l.bots(r)
	for t := range 2 {
		v.Sides[t] = SideView{Players: []MemberView{}, Bots: bots[t]}
	}
	mine, in := r.Side[p]
	for _, q := range r.Members {
		t := r.Side[q]
		st := q.Style
		if !in || t != mine {
			st = "" // the enemy's composition stays hidden
		}
		v.Sides[t].Players = append(v.Sides[t].Players, MemberView{ID: q.ID, Name: q.Name, Style: st, Owner: q == r.Owner, Online: q.Online,
			Wait: r.State == Battle && !r.InWar[q]})
	}
	if r.State == Battle && r.InWar[p] {
		v.Battle, v.Rejoin = p.Sortie, true
	}
	return v
}

// List is the room list as player p sees it.
func (l *Lobby) List(p *Player) []ListEntry {
	out := []ListEntry{}
	for _, id := range sortedRooms(l.rooms) {
		r := l.rooms[id]
		humans := r.Humans()
		if r.State == Battle { // the battle's players (a member waiting for the next one holds no seat now)
			humans = [2]int{}
			for q := range r.InWar {
				humans[r.Side[q]]++
			}
		}
		out = append(out, ListEntry{ID: r.ID, Name: r.Name, Mode: r.Mode, Per: l.Per(r), Map: r.Map, MapName: l.mapName(r),
			Humans: humans, Bots: l.bots(r), State: listState(r.State), War: r.WarMin, Rejoin: p != nil && r.State == Battle && r.InWar[p]})
	}
	return out
}

func listState(s string) string {
	if s == Starting {
		return Battle
	}
	return s
}

func (l *Lobby) listFor(p *Player) listMsg { return listMsg{T: "rooms", Rooms: l.List(p)} }

// String is a short dump for logs and tests.
func (r *Room) String() string {
	var b strings.Builder
	fmt.Fprintf(&b, "room %d %q %s %s fill=%v war=%d %s owner=%s", r.ID, r.Name, r.Mode, r.Map, r.Fill, r.WarMin, r.State, r.Owner.Name)
	for t := range 2 {
		fmt.Fprintf(&b, " [%d:", t)
		for _, p := range r.Members {
			if r.Side[p] == t {
				b.WriteString(" " + p.Name)
			}
		}
		b.WriteString("]")
	}
	return b.String()
}
