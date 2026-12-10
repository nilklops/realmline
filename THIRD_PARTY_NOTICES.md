# Third-party notices

Realmline includes or links the following third-party software and fonts. Their licences apply to those
parts only; see [LICENSE](LICENSE) for the rest of the repository.

## Go modules (linked into bin/server, bin/rooms and the other commands)

| Module | Version | Licence |
|---|---|---|
| github.com/coder/websocket | v1.8.15 | ISC |
| github.com/quic-go/quic-go | v0.66.0 | MIT |
| github.com/quic-go/webtransport-go | v0.13.0 | MIT |
| github.com/quic-go/qpack | v0.6.0 | MIT |
| github.com/dunglas/httpsfv | v1.1.1 | BSD-3-Clause |
| golang.org/x/crypto | v0.54.0 | BSD-3-Clause |
| golang.org/x/net | v0.56.0 | BSD-3-Clause |
| golang.org/x/sys | v0.49.0 | BSD-3-Clause |
| golang.org/x/text | v0.40.0 | BSD-3-Clause |

The full licence texts are in each module's source (`go mod download`, then the module directory under
`$(go env GOMODCACHE)`). The Go standard library and runtime are under the BSD-3-Clause licence of the Go
project (https://go.dev/LICENSE).

## Go `wasm_exec.js`

`client/public/wasm_exec.js` is copied from the Go distribution at build time
(`$(go env GOROOT)/lib/wasm/wasm_exec.js`, see `client/package.json`) and ships in the client bundle.
Copyright 2018 The Go Authors, BSD-3-Clause (https://go.dev/LICENSE).

## npm packages bundled into the client

| Package | Licence |
|---|---|
| three (three.js), including the `examples/jsm` modules the client imports (GLTFLoader, GLTFExporter, BufferGeometryUtils, BloomNode, GTAONode) | MIT, Copyright © 2010-2026 three.js authors |

Development-only packages (vite, vitest, typescript, playwright-core, @types/three) are not shipped in the
bundle; `client/package-lock.json` lists them with their licences.

## Recast Navigation (nav/)

`nav/` is a Go port of Recast & Detour (https://github.com/recastnavigation/recastnavigation),
Copyright (c) 2009 Mikko Mononen, zlib licence. It is an altered source version. `nav/crowd/mathf.go` ports
`sinf`/`cosf` from Arm's optimized-routines, Copyright (c) 1999-2022 Arm Limited, MIT licence. Both
notices are reproduced in full in [nav/LICENSE](nav/LICENSE).

## Fonts (client/public/fonts)

- `logo.woff2`: a subset of Cinzel, Copyright 2020 The Cinzel Project Authors
  (https://github.com/NDISCOVER/Cinzel)
- `logo-kana.woff2`: a subset of Shippori Mincho B1, Copyright 2021 The Shippori Mincho Project Authors
  (https://github.com/fontdasu/ShipporiMincho)

Both are under the SIL Open Font License 1.1; the notices and the licence text are in
[client/public/fonts/OFL.txt](client/public/fonts/OFL.txt).

## Audio (client/public/audio)

The sound effects, music, ambience and voice lines were generated with ElevenLabs under a paid plan and are
owned by Nilklops. They are **not** open: they are provided only for running Realmline and may not be
extracted, redistributed or reused. See [client/public/audio/LICENSE.md](client/public/audio/LICENSE.md).
The game runs without them.
