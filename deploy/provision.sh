#!/usr/bin/env bash
# Sets up a fresh Ubuntu server (24.04 or later) for Ponder Chat and its ops console,
# ponder-ops. Copy the whole deploy/ folder, then run it as root:
#   DOMAIN=chat.example.org DEPLOY_KEY="ssh-ed25519 ..." bash deploy/provision.sh
# Optional: OPS_DOMAIN=ops.example.org (Caddy serves the console there),
# INSTANCE_ID=acme (the slug in S3 keys; default from DOMAIN), OPS_AUTH=token
# (cloudflare_access, tailscale or token; default cloudflare_access with OPS_DOMAIN,
# else token), AGE_RECIPIENT=age1... (the off-site backups' public key).
# Safe to run again: each step checks what is there first.
set -euo pipefail

DOMAIN=${DOMAIN:?Set DOMAIN, such as chat.example.org (or <ip>.sslip.io until DNS is ready)}
DEPLOY_KEY=${DEPLOY_KEY:?Set DEPLOY_KEY to the public SSH key that deploys}
OPS_DOMAIN=${OPS_DOMAIN:-}
INSTANCE_ID=${INSTANCE_ID:-$(printf '%s' "${DOMAIN%%.sslip.io}" | tr 'A-Z.' 'a-z-' | tr -cd 'a-z0-9-' | cut -c1-63)}
OPS_AUTH=${OPS_AUTH:-$([ -n "$OPS_DOMAIN" ] && echo cloudflare_access || echo token)}
AGE_RECIPIENT=${AGE_RECIPIENT:-}
APP=ponder-chat
APP_ENV=/etc/$APP/env
DB=ponder_chat
OPS=ponder-ops
HERE=$(cd "$(dirname "$0")" && pwd)
export DEBIAN_FRONTEND=noninteractive

HOST_RE='^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'
[[ $DOMAIN =~ $HOST_RE ]] || { echo "DOMAIN is not a host name: $DOMAIN" >&2; exit 1; }
[ -z "$OPS_DOMAIN" ] || [[ $OPS_DOMAIN =~ $HOST_RE ]] || { echo "OPS_DOMAIN is not a host name: $OPS_DOMAIN" >&2; exit 1; }
[[ $INSTANCE_ID =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || { echo "INSTANCE_ID must be a lowercase slug: $INSTANCE_ID" >&2; exit 1; }
case $OPS_AUTH in cloudflare_access | tailscale | token) ;; *) echo "OPS_AUTH must be cloudflare_access, tailscale or token" >&2; exit 1 ;; esac
# Tailscale Serve handles HTTPS for the console itself. Behind Caddy's public OPS_DOMAIN
# site, tailscale mode would trust identity headers from the internet (ponder-ops
# refuses that config too).
if [ "$OPS_AUTH" = tailscale ] && [ -n "$OPS_DOMAIN" ]; then
	echo "OPS_AUTH=tailscale cannot be used with OPS_DOMAIN: Tailscale Serve serves the console, not Caddy. Leave OPS_DOMAIN empty, or use cloudflare_access or token." >&2
	exit 1
fi
[ -z "$AGE_RECIPIENT" ] || [[ $AGE_RECIPIENT =~ ^age1[a-z0-9]+$ ]] || { echo "AGE_RECIPIENT is not an age public key" >&2; exit 1; }
for f in ponder-ops-helper ponder-ops.service sudoers-ponder-ops config.toml.example; do
	[ -f "$HERE/$f" ] || { echo "$HERE/$f is missing: copy the whole deploy/ folder, not provision.sh alone." >&2; exit 1; }
done

step() { printf '\n== %s\n' "$*"; }

step "Packages"
apt-get update -q
apt-get install -yq ca-certificates curl gnupg unzip jq ufw fail2ban unattended-upgrades rsync git build-essential python3 age rclone

step "Swap (4 GB) if there is none"
if ! swapon --show | grep -q .; then
	fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
	grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
	sysctl -w vm.swappiness=10 && echo 'vm.swappiness=10' > /etc/sysctl.d/90-swappiness.conf
fi

step "Users: deploy (SSH, sudo) and $APP (runs the service, no login)"
id deploy >/dev/null 2>&1 || adduser --disabled-password --gecos "" deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
grep -qF "$DEPLOY_KEY" /home/deploy/.ssh/authorized_keys 2>/dev/null || echo "$DEPLOY_KEY" >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-deploy && chmod 440 /etc/sudoers.d/90-deploy
id $APP >/dev/null 2>&1 || adduser --system --group --home /var/lib/$APP --shell /usr/sbin/nologin $APP
usermod -aG $APP deploy

step "User: $OPS (runs the ops console; root only through ponder-ops-helper)"
id $OPS >/dev/null 2>&1 || adduser --system --group --home /var/lib/$OPS --shell /usr/sbin/nologin $OPS
usermod -aG systemd-journal $OPS
# deploy shares the releases with ponder-ops (deploy/deploy.sh still works).
usermod -aG $OPS deploy
install -d -m 750 -o root -g $OPS /etc/$OPS
# The loopback secret for Ponder Chat's /_internal/* routes. The same value goes in
# /etc/ponder-chat/env as PONDER_OPS_INTERNAL_SECRET (below).
if [ ! -s /etc/$OPS/internal-secret ]; then
	# A fresh server has no env file yet (it is written below).
	EXISTING=""
	[ ! -f "$APP_ENV" ] || EXISTING=$(sed -n 's/^PONDER_OPS_INTERNAL_SECRET=//p' "$APP_ENV" | tail -1)
	( umask 077; printf '%s\n' "${EXISTING:-$(openssl rand -hex 32)}" > /etc/$OPS/internal-secret )
fi
chown root:$OPS /etc/$OPS/internal-secret && chmod 640 /etc/$OPS/internal-secret
INTERNAL_SECRET=$(cat /etc/$OPS/internal-secret)

step "SSH: keys only, no root login"
cat > /etc/ssh/sshd_config.d/90-hardening.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
CONF
sshd -t && systemctl reload ssh

step "Firewall: SSH, HTTP, HTTPS only"
if ! (ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable); then
	echo "Warning: ufw could not start on this VM kernel; configure your provider's firewall instead." >&2
fi
systemctl enable --now fail2ban

step "Security updates, with a reboot at 04:30 when one needs it (replies survive restarts)"
cat > /etc/apt/apt.conf.d/52ponder-unattended <<'CONF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
CONF
systemctl enable --now unattended-upgrades

step "Logs: kept across reboots, at most 1 GB"
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=persistent\nSystemMaxUse=1G\n' > /etc/systemd/journald.conf.d/90-ponder.conf
systemctl restart systemd-journald

step "Node.js 24"
if ! node --version 2>/dev/null | grep -q '^v24'; then
	curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
	apt-get install -yq nodejs
fi

step "Deno 2 and uv (the Python sandbox)"
command -v deno >/dev/null || curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh -s -- -y --no-modify-path
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

step "PostgreSQL 18 with pgvector, on localhost only"
if [ ! -f /etc/apt/sources.list.d/pgdg.sources ]; then
	install -d /usr/share/postgresql-common/pgdg
	curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
	. /etc/os-release
	cat > /etc/apt/sources.list.d/pgdg.sources <<SRC
Types: deb
URIs: https://apt.postgresql.org/pub/repos/apt
Suites: ${VERSION_CODENAME}-pgdg
Components: main
Signed-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
SRC
	apt-get update -q
fi
apt-get install -yq postgresql-18 postgresql-18-pgvector
# Memory settings from the server's RAM: a quarter for shared buffers.
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
cat > /etc/postgresql/18/main/conf.d/90-ponder.conf <<CONF
listen_addresses = 'localhost'
shared_buffers = $((MEM_MB / 4))MB
effective_cache_size = $((MEM_MB * 3 / 4))MB
work_mem = 16MB
maintenance_work_mem = 256MB
max_connections = 100
random_page_cost = 1.1
wal_compression = lz4
max_wal_size = 2GB
jit = off
timezone = 'UTC'
CONF
systemctl restart postgresql
if [ ! -f /etc/$APP/env ]; then
	DB_PASSWORD=$(openssl rand -hex 24)
	sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create role $DB login password '$DB_PASSWORD'" || true
	sudo -u postgres createdb -O $DB $DB || true
	sudo -u postgres psql -d $DB -c "create extension if not exists vector"

	step "App settings in /etc/$APP/env (fill in the secrets marked FILL_IN)"
	install -d -m 750 -o root -g $APP /etc/$APP
	cat > /etc/$APP/env <<CONF
NODE_ENV=production
HOST=127.0.0.1
PORT=3500
DATABASE_URL=postgres://$DB:$DB_PASSWORD@127.0.0.1:5432/$DB
WORKFLOW_TARGET_WORLD=@workflow/world-postgres
WORKFLOW_POSTGRES_URL=postgres://$DB:$DB_PASSWORD@127.0.0.1:5432/$DB
WORKFLOW_POSTGRES_APPLICATION_MANAGED_SHUTDOWN=1
WORKFLOW_POSTGRES_MAX_POOL_SIZE=35
WORKFLOW_POSTGRES_POLL_INTERVAL_MS=5000
WORKFLOW_POSTGRES_WORKER_CONCURRENCY=20
UV_THREADPOOL_SIZE=16
PONDER_HOSTS=$DOMAIN
# ponder-ops's key to /_internal/* (drain and status). The same as /etc/ponder-ops/internal-secret.
PONDER_OPS_INTERNAL_SECRET=$INTERNAL_SECRET
PONDER_DENO=/usr/local/bin/deno
PONDER_DENO_DIR=/var/cache/$APP/deno
BETTER_AUTH_SECRET=$(openssl rand -base64 32)
# Or leave it empty and paste the key in /admin, Settings, which saves it encrypted and wins over this one.
OPENROUTER_API_KEY=FILL_IN
# The RAG Max server that reads workspace documents and answers from them, and a key for it. Without them a workspace takes no documents.
RAG_URL=FILL_IN
RAG_API_KEY=FILL_IN
# Sign-in emails (Cloudflare Email Service). Without them, links only go to the log.
PONDER_EMAIL_FROM=FILL_IN
CLOUDFLARE_ACCOUNT_ID=FILL_IN
CLOUDFLARE_EMAIL_TOKEN=FILL_IN
# Credits: read once, on the app's first start. After that they live in the settings table (/admin, Settings).
CHAT_DAILY_CREDITS=100
CHAT_CREDITS_PER_USD=1000
PYTHON_MAX_RUNS=3
# Monitoring (deploy/sentinel.sh): an ntfy topic URL, such as https://ntfy.sh/<long random name>.
NOTIFY_URL=
SPEND_ALERT_USD=10
# Traces (deploy/README.md, "Traces"): http://127.0.0.1:4318 once deploy/jaeger.sh has installed Jaeger. Empty: off.
OTEL_EXPORTER_OTLP_ENDPOINT=
# Off-site backups (deploy/backup.sh): an rclone remote and an age public key. Both optional.
BACKUP_RCLONE_REMOTE=
BACKUP_AGE_RECIPIENT=
CONF
	chmod 640 /etc/$APP/env && chown root:$APP /etc/$APP/env
fi
if ! grep -q '^PONDER_OPS_INTERNAL_SECRET=.' /etc/$APP/env; then
	sed -i '/^PONDER_OPS_INTERNAL_SECRET=/d' /etc/$APP/env
	printf '# The key of ponder-ops to /_internal/* (drain and status). The same as /etc/ponder-ops/internal-secret.\nPONDER_OPS_INTERNAL_SECRET=%s\n' "$INTERNAL_SECRET" >> /etc/$APP/env
	echo "Added PONDER_OPS_INTERNAL_SECRET to /etc/$APP/env. It takes effect on the next restart of $APP."
fi

step "PostgreSQL: the read-only ponder_backup role, for pg_dump and the health checks"
# pg_read_all_data reads every table and changes none. ponder-ops connects over
# 127.0.0.1 with a password, so it needs no sudo -u postgres.
BACKUP_PASSWORD=""
if [ -z "$(sudo -u postgres psql -Atc "select 1 from pg_roles where rolname = 'ponder_backup'")" ]; then
	BACKUP_PASSWORD=$(openssl rand -hex 24)
	sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c "create role ponder_backup login password '$BACKUP_PASSWORD'"
elif [ ! -f /etc/$OPS/config.toml ]; then
	# The role is there but its password is not written anywhere: set a new one.
	BACKUP_PASSWORD=$(openssl rand -hex 24)
	sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c "alter role ponder_backup login password '$BACKUP_PASSWORD'"
fi
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c "alter role ponder_backup bypassrls" -c "grant pg_read_all_data to ponder_backup" -c "grant connect on database $DB to ponder_backup"
# Only the app (the owner) and ponder_backup may connect to $DB: not other roles, such as
# the one that restore tests run as (ponder-ops-helper restore-test).
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -c "revoke all on database $DB from public"

step "Caddy (HTTPS from Let's Encrypt)"
if ! command -v caddy >/dev/null; then
	curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
	apt-get update -q && apt-get install -yq caddy
fi
install -d -o caddy -g caddy -m 755 /var/log/caddy

step "Folders for releases and backups"
# ponder-ops owns the releases; deploy writes there through the ponder-ops group.
install -d -m 2775 -o $OPS -g $OPS /srv/$APP /srv/$APP/releases /srv/$APP/.staging
find /srv/$APP/releases -mindepth 1 -maxdepth 1 -type d -exec chown -R $OPS:$OPS {} +
# While the old backup.sh timer is on, it dumps here as postgres: group postgres can
# write until the cut-over (deploy/README.md, "Cut over to ponder-ops").
if systemctl is-enabled --quiet ponder-chat-backup.timer 2>/dev/null; then
	install -d -m 770 -o $OPS -g postgres /var/backups/$APP
else
	install -d -m 750 -o $OPS -g $OPS /var/backups/$APP
fi
install -d -m 750 -o $OPS -g $OPS /var/lib/$OPS /opt/$OPS
echo "$DOMAIN" > /srv/$APP/domain
if [ -n "$OPS_DOMAIN" ]; then echo "$OPS_DOMAIN" > /srv/$APP/ops-domain; fi

step "ponder-ops: helper, sudoers, unit and config"
# From this deploy/ folder, which an operator copied. Never from a release: ponder-ops
# can write the releases, and these files decide what it may do as root.
install -d -m 755 /usr/local/libexec
install -m 755 -o root -g root "$HERE/ponder-ops-helper" /usr/local/libexec/ponder-ops-helper
install -m 440 -o root -g root "$HERE/sudoers-ponder-ops" /etc/sudoers.d/.90-ponder-ops.new
visudo -cf /etc/sudoers.d/.90-ponder-ops.new >/dev/null
mv -f /etc/sudoers.d/.90-ponder-ops.new /etc/sudoers.d/90-ponder-ops
install -m 644 -o root -g root "$HERE/ponder-ops.service" /etc/systemd/system/ponder-ops.service
systemctl daemon-reload
if [ ! -f /etc/$OPS/config.toml ]; then
	sed -e "s|^id = \"acme\"|id = \"$INSTANCE_ID\"|" \
		-e "s|^domain = \"chat.acme.org\"|domain = \"$DOMAIN\"|" \
		-e "s|^ops_domain = \"ops.acme.org\"|ops_domain = \"$OPS_DOMAIN\"|" \
		-e "s|^mode = \"cloudflare_access\"|mode = \"$OPS_AUTH\"|" \
		-e "s|ponder_backup:FILL_IN@|ponder_backup:$BACKUP_PASSWORD@|" \
		-e "s|^age_recipients = \[\"age1FILL_IN\"\]|age_recipients = [$([ -n "$AGE_RECIPIENT" ] && printf '"%s"' "$AGE_RECIPIENT")]|" \
		"$HERE/config.toml.example" > /etc/$OPS/config.toml
	# Only the chosen mode's settings are left to fill in.
	if [ "$OPS_AUTH" != cloudflare_access ]; then
		sed -i 's|^cf_team_domain = .*|cf_team_domain = ""|; s|^cf_audience = .*|cf_audience = ""|' /etc/$OPS/config.toml
	fi
	if [ "$OPS_AUTH" = token ]; then
		sed -i 's|^password_hash = ""|password_hash = "FILL_IN"|' /etc/$OPS/config.toml
	fi
	chown root:$OPS /etc/$OPS/config.toml && chmod 640 /etc/$OPS/config.toml
	echo "Wrote /etc/$OPS/config.toml (auth.mode = $OPS_AUTH)."
elif [ -n "$BACKUP_PASSWORD" ]; then
	echo "Created the ponder_backup role. Set its password in /etc/$OPS/config.toml, ponder.db_dsn: $BACKUP_PASSWORD"
fi
if [ -x /opt/$OPS/ponder-ops ] && ! grep -q FILL_IN /etc/$OPS/config.toml; then
	systemctl enable ponder-ops >/dev/null && systemctl restart ponder-ops
	echo "ponder-ops is running: journalctl -u ponder-ops"
else
	echo "ponder-ops is not started yet: install /opt/$OPS/ponder-ops and fill in /etc/$OPS/config.toml (deploy/README.md, \"Ops console\")."
fi

echo
echo "Done. Next: fill in FILL_IN values in /etc/$APP/env, then run deploy/deploy.sh from the build machine."
echo "Keep a copy of /etc/$APP/env and /etc/$OPS/config.toml in the team's password manager (deploy/README.md, \"Restore\")."
