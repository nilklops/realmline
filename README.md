# Realmline

Realmline is a browser game of large territorial wars between two armies. Players fight in fine-voxel
fields, build towers and siege gear, mine crystals, summon beasts and ride horses. Wars run from 5 v 5 up to
100 v 100; empty seats are filled by bots. The server is written in Go, the client in TypeScript with
three.js (WebGPU, with a WebGL2 fallback), and the shared movement code is compiled to WebAssembly so the
browser predicts exactly what the server computes.

This repository holds the **war game only**: the battle-room lobby, the match server, the bots, the client,
14 battlefields, the practice range and the tutorial stage, and the tools that generate the maps.

<p align="center"><img src="docs/images/title.jpg" alt="Realmline title screen" width="100%"></p>

| | |
|---|---|
| ![100 v 100 war](docs/images/war-100v100.jpg) | ![Two armies clash in the central field](docs/images/clash.jpg) |
| ![A high bridge over the rift](docs/images/high-bridge.jpg) | ![An army marching over a bridge](docs/images/march.jpg) |
| ![Main menu](docs/images/menu.jpg) | ![Preparation: pick a class and skills](docs/images/prep.jpg) |

## Requirements

- Go 1.26 or newer
- Node.js 22 or newer and npm (to build the client)
- A recent Chrome or Edge to play. Wars use WebTransport over UDP when it is available and fall back to a
  WebSocket otherwise.
- Optional, to regenerate maps: Python 3 with numpy and Pillow

## Quick start

```sh
cd client && npm ci && cd ..
make run-rooms
```

Open <http://localhost:8300>, enter a name, then create a room or join one. When the room owner presses
開始 (Start), the preparation phase and the war begin; bots fill the free seats. After the war everyone
returns to the room. The menu also has the practice range and the tutorial.

`make run-rooms` builds the client (`client/dist`), the match server (`bin/server`) and the lobby
(`bin/rooms`). The lobby starts one match server process per war.

### Ports

| What | Port |
|---|---|
| Lobby: page, `/info`, map files, WebSocket `/ws`, proxy to the matches (HTTP) | TCP 8300 |
| Lobby sessions over WebTransport | UDP 4700 |
| Match processes (HTTP / WebTransport) | TCP 8310-8329 / UDP 4710-4729 |

Change them with `bin/rooms -http :8300 -addr :4700 -match-ports 8310-8329 -match-udp 4710-4729`.
`bin/rooms -h` lists every flag.

The lobby signs battle tickets with an Ed25519 key (`rooms-ticket.key`, created with mode 0600 on first
start, path set by `-ticket-key`). Keep it private; `.gitignore` excludes `*.key`.

## Building and testing

```sh
make build      # client bundle (with the Wasm sim) + bin/server
make rooms      # + bin/rooms
make test       # go vet, go test, client typecheck and vitest
```

The Makefile builds the servers with `GOARCH=amd64 GOAMD64=v1`: without fused multiply-add, the server's
movement code matches the browser's WebAssembly bit for bit. See [CONTRIBUTING.md](CONTRIBUTING.md) for the
layout of the code, development flags and the map tools.

## Deploying

[docs/deploy/rooms-tunnel.md](docs/deploy/rooms-tunnel.md) (Japanese) describes a single-VPS deployment:
the lobby behind a Cloudflare Tunnel, wars over direct WebTransport, with example systemd and nftables
files in [deploy/](deploy/).

## Licences

- **Code**: MIT, see [LICENSE](LICENSE). [LICENSING.md](LICENSING.md) lists what each licence covers.
- **Images, maps and animation data**: CC BY 4.0, see [LICENSE-ASSETS](LICENSE-ASSETS) for the paths it
  covers.
- **Fonts** (`client/public/fonts`): SIL Open Font License 1.1, see
  [client/public/fonts/OFL.txt](client/public/fonts/OFL.txt).
- **Audio** (`client/public/audio`): **not** open. The files are provided only for running Realmline and
  may not be extracted or reused; see [client/public/audio/LICENSE.md](client/public/audio/LICENSE.md). The
  game runs without them (sound effects fall back to synthesised ones), so a fork can delete or replace
  them.
- Third-party code: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The copyright holder is named in [LICENSE](LICENSE) and [LICENSE-ASSETS](LICENSE-ASSETS) only; if the
holder's name changes, those two files are the place to update.

**Trademark**: the name "Realmline" and its logo are not covered by any of the licences above. You may
fork and modify the game, but please give a fork a different name and do not present it as the official
Realmline.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

---

## 日本語

Realmline（レルムライン）は、ブラウザで遊ぶ大人数の陣取り戦争ゲームです。細かいボクセルの戦場で、
建物や攻城兵器を建て、結晶を掘り、召喚し、馬に乗って戦います。5 対 5 から 100 対 100 まであり、
空いた席はボットが埋めます。サーバーは Go、クライアントは TypeScript（three.js）です。

このリポジトリには**戦争の部分だけ**が入っています（対戦部屋のロビー、試合サーバー、ボット、
クライアント、14 の戦場、練習場、チュートリアル、地形の生成ツール）。

### 起動

```sh
cd client && npm ci && cd ..
make run-rooms
```

Chrome か Edge で <http://localhost:8300> を開き、名前を入れて部屋をつくるか、一覧の部屋に入ります。
部屋の主が「開始」を押すと戦争が始まります。ポートは上の「Ports」の表のとおりです。

- 必要なもの: Go 1.26 以上、Node.js 22 以上。地形を作り直すときは Python 3（numpy、Pillow）。
- テスト: `make test`
- 遊び方（スタイル・操作・馬・召喚など）: [docs/guide.ja.md](docs/guide.ja.md)
- 本番への置き方: [docs/deploy/rooms-tunnel.md](docs/deploy/rooms-tunnel.md)

### ライセンス

- コードは MIT（[LICENSE](LICENSE)）、画像・地形・アニメーションのデータは CC BY 4.0
  （[LICENSE-ASSETS](LICENSE-ASSETS)）、フォントは OFL 1.1 です。
- 音声ファイル（`client/public/audio`）はオープンではありません。このゲームを動かすためだけに
  同梱しており、取り出しての再利用・再配布はできません（[LICENSE.md](client/public/audio/LICENSE.md)）。
  音声ファイルがなくても、効果音は合成音で鳴ります。
- 「Realmline」の名前とロゴは、どのライセンスの対象でもありません。フォークには別の名前を付けてください。
