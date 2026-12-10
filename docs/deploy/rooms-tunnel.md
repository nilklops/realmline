# 対戦部屋（cmd/rooms）を Cloudflare Tunnel ＋ 直結 WebTransport で公開する

対戦部屋ロビー（`bin/rooms`）を 1 台の VPS で公開する手順です。ここでは**通信の経路**と、それに伴う DNS・ファイアウォール・証明書・フラグを書きます。

- ビルド: リポジトリの根で `make rooms`。`bin/rooms`・`bin/server`・`client/dist`・`data/`・`maps/` を VPS の `/opt/ryoiki/current/` に置きます。
- 実行: `deploy/ryoiki-rooms.service`（systemd の例）。入場券の鍵 `rooms-ticket.key` は初回に作られます。外に出さないでください。
- ファイアウォール: `deploy/nftables.conf`（例）。

## 0. 全体の形

```
ブラウザ
  ├─ https 443 ──▶ Cloudflare（プロキシ ON）──▶ cloudflared（VPS から外向きのトンネル）──▶ rooms 127.0.0.1:8300
  │                game.example.jp                 ページ、/info、ロビーの WebSocket /ws、試合の HTTP と WebSocket /m/<port>/ws
  └─ WebTransport（HTTP/3、UDP）───────────────────────────────────────────────▶ 試合のプロセス :4710-4729（UDP）
                   play1.example.jp（DNS のみ、プロキシ OFF）
```

- **戦いの通信は WebTransport を先に試します**（`-war-transport both`）。つながらない回線（UDP を通さない会社や学校のネットワークなど）では、約 1.8 秒で WebSocket（Cloudflare 経由）に切り替えます。
  - 損失のある回線での実測: WebSocket は遅れて届くデータが 5〜11 %、揺らぎ p95 は約 66 ms。WebTransport は 1〜3 %、約 3 ms。
- WebTransport が失敗し、同じ試行の WebSocket がつながったとき、ブラウザはその失敗を 1 日覚えます（localStorage `ryoiki.wtFailedAt`）。両方つながらない停電のような断では覚えません。その間の次の参加は、待たずに WebSocket でつなぎます。WebTransport で一度つながると、この記録は消えます。
- WebTransport でつながっても、最初のスナップショットが 3 秒来なければ失敗として扱い、WebSocket に移ります。
- 戦いの途中で接続が切れたとき（Cloudflare のエッジの再起動、回線の瞬断、UDP 経路の断）は、自動で同じ席に戻ります。画面上部に小さく「再接続中…」と出ます。再接続も WebTransport → WebSocket の順に試します。
  - 60 秒たってもつながらなければ、あきらめて部屋に戻ります。部屋の「戦いに戻る」を押すと、新しい入場券で同じ席に戻れます。
- ロビー自身（部屋の一覧・チャット）は WebSocket だけを使います（`-transport ws`）。
- ページの `?transport=ws|wt`、またはロビーの「設定 → 通信方式（自動 / WebSocket / WebTransport）」で、戦いの経路を固定できます。

## 1. DNS（Cloudflare）

| 名前 | 種類 | 値 | プロキシ |
|---|---|---|---|
| `game` | CNAME | `<トンネル ID>.cfargotunnel.com`（`cloudflared tunnel route dns` が作る） | **ON** |
| `play1` | A（と AAAA） | VPS の IP | **OFF（DNS のみ）** |

- `play1` をプロキシ ON にすると、WebTransport はつながりません。Cloudflare は QUIC をオリジンまで中継しないためです。
- `play1` を向けた IP は公開されます（UDP を直接受けるため避けられません）。`game` の側は、トンネルなので VPS の IP を出しません。
- 試合サーバーを増やすときは、`play2` … のように VPS ごとに 1 つ名前を作ります。

## 2. cloudflared（トンネル）

```sh
cloudflared tunnel login
cloudflared tunnel create ryoiki
cloudflared tunnel route dns ryoiki game.example.jp
sudo tee /etc/cloudflared/config.yml <<'EOF'
tunnel: ryoiki
credentials-file: /etc/cloudflared/<トンネル ID>.json
ingress:
  - hostname: game.example.jp
    service: http://127.0.0.1:8300
  - service: http_status:404
EOF
sudo cloudflared service install && sudo systemctl enable --now cloudflared
```

- WebSocket はそのまま通ります（Cloudflare の 100 秒の無通信切断は、30 秒ごとの空メッセージで避けています）。
- cloudflared は loopback からつなぐので、rooms と試合は `CF-Connecting-IP` を本当のプレイヤー IP として使います（`wtserve.ClientIP`）。これで IP ごとの制限が、トンネル越しでも 1 人ずつに効きます。

## 3. ファイアウォール（VPS）

| 向き | 通すもの |
|---|---|
| TCP 入り | **SSH だけ**（送信元を絞る、回数制限）。ページ・ロビー・試合の HTTP/WS は、すべてトンネルの外向き接続で届きます。443、8300、8310-8329 は開けません |
| UDP 入り | 試合の `-match-udp` の範囲（既定 4710-4729）だけ。ロビーの `-addr`（4700）は開けません |
| 出 | 制限なし（cloudflared は 443/7844 へ外向きに接続します） |

- `deploy/nftables.conf` を使う場合は、`MATCH_UDP` を `-match-udp` に合わせます。
- 1 送信元あたりの UDP 制限は、毎秒 3300 パケット、新しいフローは毎分 120 です（`deploy/nftables.conf`）。
- 試合のプロセスは HTTP を `:8310` などの全アドレスで待ち受けます。必ずファイアウォールで閉じてください。`/internal/` は loopback からだけ受け付けますが、それでも閉じます。

## 4. 証明書（play1 だけ）

`game` の TLS は Cloudflare とトンネルが受け持つので、VPS に証明書は要りません。WebTransport の `play1.example.jp` だけ、ブラウザが直接確かめる公開証明書が要ります。

**DNS-01（おすすめ）**: TCP のポートを 1 つも開けずに取れます。

```sh
sudo certbot certonly --dns-cloudflare --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini \
  -d play1.example.jp -m you@example.jp --agree-tos -n \
  --deploy-hook /opt/ryoiki/current/deploy/certbot-deploy-hook.sh
ls -l /var/lib/ryoiki/tls/     # play.crt / play.key（所有者 ryoiki）
```

- 更新は certbot のタイマーが自動で行います。deploy hook がファイルを差し替えると、rooms と試合は 60 秒以内に読み直します（`wtserve.CertSource`）。再起動は要りません。
- **HTTP-01 は、トンネル越しにはできません。** `play1` は DNS のみで VPS を直接指すので、Let's Encrypt は VPS の TCP 80 に来ます。どうしても HTTP-01 を使う場合は、更新のときだけ 80 を開けます（certbot の `--standalone --pre-hook 'nft add rule …' --post-hook 'nft delete rule …'`）。ふだんは DNS-01 にしてください。
- 手元の開発では `-cert-file` を付けません。自己署名の証明書が作られ、そのハッシュ（serverCertificateHashes）でつながります。これまでどおりです。

## 5. フラグと環境変数（rooms）

```
bin/rooms -http 127.0.0.1:8300 -addr 127.0.0.1:4700 \
  -match-ports 8310-8329 -match-udp 4710-4729 \
  -wt-public-host play1.example.jp \
  -cert-file /var/lib/ryoiki/tls/play.crt -key-file /var/lib/ryoiki/tls/play.key \
  -war-transport both -transport ws
```

| フラグ / 環境変数 | 意味 |
|---|---|
| `-wt-public-host` | 試合の WebTransport でブラウザが使う名前（DNS のみの `play1`）。証明書の名前と一致させます。空なら `-public-host`、それも空ならページのホスト名です |
| `-war-transport` / `RYOIKI_WAR_TRANSPORT` | 戦いの経路: `both`（WT を先に試す）、`ws`（WebSocket だけ）、`wt`（WT だけ）。既定は `both`。ただし `-cert-file` があって `-wt-public-host` がないときは `ws` です（ページのホストは Cloudflare なので UDP が届かないため） |
| `-transport` / `RYOIKI_TRANSPORT` | ロビー自身の経路。トンネルでは `ws` |
| `-match-udp` | 試合の UDP ポートの範囲。ファイアウォールで開ける範囲と同じにします |
| `-cert-file` / `-key-file` | `play1` の証明書（PEM）。試合にも同じファイルが渡ります |

ロビーが送る `sortie` メッセージの `info` は、`{host: "play1.example.jp", port: "4710", path: "/play", hash: "", offer: "both"}` です。WebSocket の URL は、ページと同じオリジンの `/m/<port>/ws` です。

UDP を開けられない間は `-war-transport ws` にしておけば、WebTransport を試して待つ時間もかかりません。

## 6. 直結 UDP の守り

- **入場の鍵**: 試合の UDP ポートは、CONNECT の URL の `k=` に有効な鍵があるときだけ WebTransport のセッションを作ります（`wtserve/gate.go`、`server/wtgate.go`）。
  - 最初の参加の鍵: ロビーが署名した入場券（Ed25519、有効 90 秒、その試合とモード専用）。
  - 再接続の鍵: 試合が welcome で渡す pass。HMAC で、鍵はプロセスごとに乱数、有効 3 時間、その試合でだけ使えます。
  - 鍵がない・正しくない CONNECT には 403 を返し、QUIC の接続もすぐ閉じます。セッション、ストリーム、IP ごとの枠は作りません。拒否は `gate` として数え、ログは 10 秒に 1 行までです。
- **これまでの守りも続きます**:
  - join を 5 秒以内に送らないセッションは閉じます。
  - 1 つの IP が持てるセッションは 20 本までです（`wtserve.MaxSessionsPerIP`）。
  - join の入場券は 1 回しか使えません。
  - nftables で、送信元ごとにパケット数と新しいフローの数を制限します。
- WebSocket の経路（トンネル）には鍵をかけていません。Cloudflare の守りの内側にあり、join には入場券か再接続トークンが要るためです。

### オリジンへの DDoS について

- `play1` の IP は公開されます。UDP の大量送信（帯域を埋める攻撃）は、Cloudflare では防げません。**DDoS 対策込みの VPS** を選んでください。
- 鍵と nftables が防ぐのは「ハンドシェイクやセッションを作らせて CPU やメモリを使わせる」攻撃までです。回線を埋める攻撃は、事業者の網で止めるしかありません。
- UDP が攻撃で使えなくなっても、ページ・ロビー・WebSocket はトンネルの向こうにあり、VPS の IP を出していません。プレイヤーは自動で WebSocket に移って遊び続けられます（そのブラウザは 1 日 WebSocket を使います）。攻撃が長引くときは、`-war-transport ws` にして再起動します（ドレイン中の戦いはそのまま続きます）。
- `play1` を別の IP（追加 IP や別の小さな VPS）にしておくと、攻撃されたときにその IP だけ差し替えられます。DNS の TTL は短めにします。
- まだやっていないこと: WebTransport の CONNECT の `Origin` の確認（`CheckOrigin` は今もすべて許可しています）。

## 7. 確かめる

```sh
curl -s https://game.example.jp/info            # kind "rooms", transport "ws"
journalctl -u ryoiki-rooms | grep 'wars over'    # rooms: wars over both (WebTransport host "play1.example.jp" …)
```

- ブラウザの開発者ツール → Network → WS で、ロビーの `sortie` メッセージの `info.offer` が `both`、`info.host` が `play1…` になっていることを見ます。
- 戦いに入ったら、性能表示（`?perf`、または戦いの ≡ メニュー）の経路が `WT` になっていることを見ます。
- モバイル回線と、UDP を閉じた回線（テザリング先のファイアウォールなど）の両方で試します。後者では約 2 秒で `WS` になり、次の参加からは待たずに `WS` でつながるはずです。

開発用（本番では使わないもの）:
- `-dev-wt-refuse`: 試合が WebTransport をすべて拒否します。切り替えの確認に使います。
- `-dev-drop`: 試合の HTTP ポートで `POST /debug/drop?transport=wt|ws` を受け付けます。人のセッションを、回線が切れたときと同じように閉じます。この機械の中からだけ使えます。
