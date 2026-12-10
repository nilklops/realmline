#!/usr/bin/env bash
# certbot --deploy-hook for the play.<domain> certificate (WebTransport).
# certbot runs it as root after each issue/renewal with RENEWED_LINEAGE set
# (e.g. /etc/letsencrypt/live/play1.example.jp). Copies the chain and key to
# /var/lib/ryoiki/tls/ readable by the ryoiki user only; the rooms server and
# its matches notice the new mtime and reload within 60 s (no restart).
set -euo pipefail

src=${RENEWED_LINEAGE:?run by certbot --deploy-hook (RENEWED_LINEAGE unset)}
dst=${TLS_DIR:-/var/lib/ryoiki/tls}
owner=${RYOIKI_OWNER:-ryoiki}

install -d -m 0750 -o "$owner" -g "$owner" "$dst"
# key first, then the chain: a server reloads when either changes and keeps
# the old pair if it reads a mismatched one, so a reload in between is safe
for pair in "privkey.pem play.key 0640" "fullchain.pem play.crt 0644"; do
	read -r from to mode <<<"$pair"
	install -m "$mode" -o "$owner" -g "$owner" "$src/$from" "$dst/.$to.new"
	mv -f "$dst/.$to.new" "$dst/$to"
done
echo "certbot-deploy-hook: $src -> $dst/play.crt, play.key"
