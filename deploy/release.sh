#!/usr/bin/env bash
# Runs on the server as `deploy`, from deploy/deploy.sh. Builds one release and makes it live.
set -euo pipefail
RELEASE=${1:?release name}
ROOT=/srv/ponder-chat
DIR=$ROOT/releases/$RELEASE
PREVIOUS=$(readlink -f $ROOT/current 2>/dev/null || true)
step() { printf '\n== %s\n' "$*"; }
cd "$DIR"

step "Install packages"
npm ci --no-audit --no-fund --loglevel=error

step "Python sandbox"
# Reuse the previous release's packages when the sandbox's package lists did not change.
SANDBOX_HASH=$(cat sandbox/pyodide/package-lock.json sandbox/pyodide/packages.ts sandbox/pyodide/setup.sh | sha256sum | cut -c1-16)
if [ -n "$PREVIOUS" ] && [ "$(cat "$PREVIOUS/sandbox/pyodide/.hash" 2>/dev/null)" = "$SANDBOX_HASH" ]; then
	cp -a "$PREVIOUS/sandbox/pyodide/node_modules" "$PREVIOUS/sandbox/pyodide/vendor" sandbox/pyodide/
	echo "Reused from $(basename "$PREVIOUS")"
else
	sandbox/pyodide/setup.sh
fi
echo "$SANDBOX_HASH" > sandbox/pyodide/.hash

step "Build"
npm run build --silent

# A tab opened before this deploy still asks for the old release's chunks, such as the
# Mermaid renderer it loads on first use. Their names carry a hash, so keep the last two
# weeks of them next to the new ones; otherwise the import fails in that tab.
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS/dist/assets" ]; then
	find "$PREVIOUS/dist/assets" -type f -mtime -14 -exec sh -c 'for f; do [ -e "dist/assets/${f##*/}" ] || cp -p "$f" dist/assets/; done' sh {} +
	echo "Kept the earlier releases' assets"
fi

step "Database migrations (the workflow tables; the app's own run at start-up)"
set -a; . /etc/ponder-chat/env; set +a
npx --no-install bootstrap

step "Server config: systemd units, Caddy"
sudo install -m 644 deploy/ponder-chat.service deploy/ponder-chat-backup.service deploy/ponder-chat-backup.timer \
	deploy/ponder-chat-sentinel.service deploy/ponder-chat-sentinel.timer deploy/ponder-chat-daily.service deploy/ponder-chat-daily.timer /etc/systemd/system/
sudo install -m 755 deploy/backup.sh deploy/sentinel.sh /usr/local/bin/
CLOUDFLARE_IPS=$(grep -v '^#' deploy/cloudflare-ips | tr '\n' ' ')
# Without /srv/ponder-chat/cloudflare, keep the site open to direct visitors. Without
# /srv/ponder-chat/ops-domain, there is no ops.<domain> site. ponder-ops-helper renders the same way.
CLOUDFLARE_ONLY='/# cloudflare-only:/,/# end cloudflare-only/d'
[ -e $ROOT/cloudflare ] && CLOUDFLARE_ONLY=''
# ponder-ops can write /srv/ponder-chat, so check the names before sed sees them.
HOST_RE='^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'
DOMAIN=$(cat $ROOT/domain)
OPS_DOMAIN=$(cat $ROOT/ops-domain 2>/dev/null || true)
[[ $DOMAIN =~ $HOST_RE ]] || { echo "$ROOT/domain is not a host name" >&2; exit 1; }
[ -z "$OPS_DOMAIN" ] || [[ $OPS_DOMAIN =~ $HOST_RE ]] || { echo "$ROOT/ops-domain is not a host name" >&2; exit 1; }
OPS_BLOCK='/# ops-domain:/,/# end ops-domain/d'
[ -n "$OPS_DOMAIN" ] && OPS_BLOCK=''
sed -e "$CLOUDFLARE_ONLY" -e "$OPS_BLOCK" -e "s/{\$DOMAIN}/$DOMAIN/g" -e "s/{\$OPS_DOMAIN}/$OPS_DOMAIN/g" \
	-e "s|{\$CLOUDFLARE_IPS}|$CLOUDFLARE_IPS|g" deploy/Caddyfile \
	| sudo tee /etc/caddy/Caddyfile >/dev/null
# As the caddy user: validating opens the log file, and a file that root opens first is closed to Caddy.
sudo install -d -o caddy -g caddy /var/log/caddy
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
sudo systemctl daemon-reload
# Once ponder-ops.service runs the backups and checks, the old timers stay off (deploy/README.md, "Cut over to ponder-ops").
if ! systemctl is-enabled --quiet ponder-ops 2>/dev/null; then
	sudo systemctl enable --now ponder-chat-backup.timer ponder-chat-sentinel.timer ponder-chat-daily.timer >/dev/null
	# backup.sh dumps as postgres into the folder that ponder-ops owns.
	if id ponder-ops >/dev/null 2>&1; then sudo install -d -m 770 -o ponder-ops -g postgres /var/backups/ponder-chat; fi
fi
sudo systemctl reload caddy || sudo systemctl restart caddy

step "Switch to $RELEASE and restart"
ln -sfn "$DIR" $ROOT/current
sudo systemctl enable ponder-chat >/dev/null
sudo systemctl restart ponder-chat

healthy() {
	for _ in $(seq 1 60); do
		curl -fsS --max-time 3 http://127.0.0.1:3500/health >/dev/null 2>&1 && return 0
		sleep 1
	done
	return 1
}
if healthy; then
	echo "Healthy. $RELEASE is live."
else
	echo "Not healthy after 60 seconds. The last log lines:"
	sudo journalctl -u ponder-chat -n 30 --no-pager
	if [ -n "$PREVIOUS" ]; then
		echo "Rolling back to $(basename "$PREVIOUS")"
		ln -sfn "$PREVIOUS" $ROOT/current
		sudo systemctl restart ponder-chat
		healthy && echo "Rolled back; the old release is healthy." || echo "The old release is not healthy either."
	fi
	exit 1
fi

step "Keep the last 5 releases"
# Give the release to ponder-ops, which owns the releases and prunes them too.
id ponder-ops >/dev/null 2>&1 && sudo chown -R ponder-ops:ponder-ops "$DIR"
# sudo: a release that ponder-ops unpacked is not the deploy user's to delete.
ls -1dt $ROOT/releases/*/ | tail -n +6 | xargs -r sudo rm -rf
