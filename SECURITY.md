# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue: use GitHub's private vulnerability
reporting ("Report a vulnerability" on this repository's Security tab).

Include what is affected (lobby, match server, client), how to reproduce it and what an attacker could do.
We will acknowledge the report, keep you informed while we fix it, and credit you in the release notes if
you wish.

## Scope

In scope: the code in this repository, for example the battle-ticket signing and checking (`match/`,
`server/ticket.go`), the WebTransport gate (`wtserve/gate.go`, `server/wtgate.go`), the per-IP limits, the
`/internal/` endpoints between the lobby and the match servers, and input handling in the match server.

Out of scope: denial of service by volume (flooding a server's bandwidth), issues that need a compromised
host, and third-party services.

## Operators

- Keep the lobby's ticket key (`rooms-ticket.key`) private and never commit it (`.gitignore` excludes
  `*.key`).
- Do not run with `-dev-*` flags or `-allow-direct` in production.
- Do not expose the match processes' HTTP ports (`-match-ports`) to the internet; see
  [docs/deploy/rooms-tunnel.md](docs/deploy/rooms-tunnel.md).
