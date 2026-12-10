package main

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// CloseDropped is the close code of a session /debug/drop closed (the client
// takes it as a lost connection and reconnects).
const CloseDropped = 9

// dropHandler (-dev-drop, development only) serves POST /debug/drop: every
// human session (?transport=wt|ws: only those) is closed as if the network
// had lost it; the seats stay for the reconnect. ?hold=<seconds>: new
// sessions (WebTransport and WebSocket) are refused that long, as if the
// network were still down. The lobby's and the rooms' match proxy never pass
// /debug/ on: only a caller on this machine reaches it.
func (s *Server) dropHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST", http.StatusMethodNotAllowed)
			return
		}
		only := r.URL.Query().Get("transport")
		if h, err := strconv.ParseFloat(r.URL.Query().Get("hold"), 64); err == nil && h > 0 {
			s.downUntil.Store(time.Now().Add(time.Duration(h * float64(time.Second))).UnixNano())
		}
		s.mu.Lock()
		var cs []*Client
		for _, c := range s.clients {
			t := transportOf(c.conn)
			if t == "" || (only != "" && t != only) {
				continue // in-process bots
			}
			cs = append(cs, c)
		}
		s.mu.Unlock()
		for _, c := range cs {
			c.conn.Close(CloseDropped, "dropped (dev)")
		}
		fmt.Fprintf(w, "dropped %d\n", len(cs))
	})
}

// down: /debug/drop?hold= is refusing new sessions now.
func (s *Server) down() bool { return time.Now().UnixNano() < s.downUntil.Load() }
