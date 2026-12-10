package match

import (
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strconv"
	"strings"
)

// MatchProxy serves /m/<port>/<rest> from the match process on
// 127.0.0.1:<port> as /<rest> (its /info and map files), so the browser
// reaches every match on the page's own origin (https behind Caddy: no
// mixed content, one upstream). Only ports in -match-ports are proxied, and
// never the match's loopback-only /internal/ or dev /debug/ routes (the
// proxied request comes from loopback). WebTransport is not proxied: it
// goes to the match's UDP port directly; the WebSocket fallback
// (/m/<port>/ws) is proxied (ReverseProxy passes the upgrade on), and
// onWS (nil: none) is called for each such upgrade (the admin stats).
func MatchProxy(ports PortRange, clientIP func(*http.Request) string, onWS func()) http.Handler {
	rp := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			port, rest, _ := splitMatchPath(r.In.URL.Path)
			r.SetURL(&url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", strconv.Itoa(port))})
			r.Out.URL.Path, r.Out.URL.RawPath = rest, ""
			r.SetXForwarded()
			// the match believes this header from loopback (the lobby):
			// only the IP the proxy itself believes (clientIP) goes on
			r.Out.Header.Set("CF-Connecting-IP", clientIP(r.In))
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		port, rest, ok := splitMatchPath(r.URL.Path)
		if !ok || port < ports.Lo || port > ports.Hi || strings.HasPrefix(rest, "/internal/") || strings.HasPrefix(rest, "/debug/") {
			http.NotFound(w, r)
			return
		}
		if onWS != nil && rest == "/ws" && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			onWS()
		}
		rp.ServeHTTP(w, r)
	})
}

// splitMatchPath reads "/m/8181/info" as (8181, "/info").
func splitMatchPath(p string) (port int, rest string, ok bool) {
	s, found := strings.CutPrefix(p, "/m/")
	if !found {
		return 0, "", false
	}
	ps, rest, _ := strings.Cut(s, "/")
	port, err := strconv.Atoi(ps)
	if err != nil || port <= 0 || port > 65535 || strconv.Itoa(port) != ps {
		return 0, "", false
	}
	return port, path.Clean("/" + rest), true // "//internal/x", "/a/../internal/x" → "/internal/x"
}
