#!/usr/bin/env bash
# Dry tests for deploy/ponder-ops-helper: argument checks, the ponder-chat.service
# allowlist, the Caddyfile rendering, the restore-test path checks and its isolated
# restore role (deploy/provision.sh's checks are at the end). Runs as any
# user and changes nothing outside a temp folder: no root, systemd or PostgreSQL.
#   bash deploy/test-ops-helper.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
HELPER=$HERE/ponder-ops-helper
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FAILED=0
pass() { printf 'ok    %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAILED=1; }

# expect_exit CODE NAME CMD...: the command exits with CODE.
expect_exit() {
	local want=$1 name=$2 got
	shift 2
	# In a subshell, so the helper's die (exit 2) ends only this check.
	(set -e; "$@") >"$T/out" 2>&1
	got=$?
	if [ "$got" = "$want" ]; then pass "$name"; else fail "$name (exit $got, want $want): $(head -c 300 "$T/out")"; fi
}

echo "== Arguments (run as this user: refused before anything happens)"
expect_exit 2 "no subcommand" bash "$HELPER"
expect_exit 2 "unknown subcommand" bash "$HELPER" rm-rf
expect_exit 2 "restart-app takes no argument" bash "$HELPER" restart-app now
expect_exit 2 "apply-config needs a release" bash "$HELPER" apply-config
expect_exit 2 "apply-config takes one release" bash "$HELPER" apply-config a b
expect_exit 2 "empty release name" bash "$HELPER" apply-config ""
expect_exit 2 "restore-test needs a path" bash "$HELPER" restore-test
if [ "$(id -u)" != 0 ]; then
	expect_exit 2 "a valid call as non-root is refused" bash "$HELPER" restart-app
	grep -q "must run as root" "$T/out" && pass "says it needs root" || fail "says it needs root"
fi

# The rest loads the helper's functions with test paths. Sourcing does not run main.
# shellcheck source=deploy/ponder-ops-helper
. "$HELPER"
set +e
ROOT=$T/srv
RELEASES=$ROOT/releases
BACKUPS=$T/backups
WORK=$T/work
mkdir -p "$RELEASES/20261207-120000-1.2.3/deploy" "$BACKUPS/sub" "$WORK"
# Test stand-ins: read files as this user; no runuser, no PostgreSQL.
# (mkdir: restore-test's EXIT trap removes $WORK.)
read_as_ops() { local tmp; mkdir -p "$WORK"; tmp=$(mktemp "$WORK/in.XXXXXX"); cat -- "$1" > "$tmp" || die "cannot read $1"; printf '%s\n' "$tmp"; }

echo "== Release names"
for bad in . .. -rf ../etc 'a/b' 'a b' '$(id)' '.hidden' 'x;y' "$(printf 'a\nb')"; do
	expect_exit 2 "refuses release name '$bad'" release_dir "$bad"
done
expect_exit 2 "refuses a release that does not exist" release_dir 20990101-000000-9.9.9
expect_exit 0 "accepts an existing release" release_dir 20261207-120000-1.2.3

echo "== ponder-chat.service allowlist"
expect_exit 0 "deploy/ponder-chat.service passes" check_unit "$HERE/ponder-chat.service"
unit_with() { # NAME SED-EXPR: the real unit with one change must be refused
	sed -e "$2" "$HERE/ponder-chat.service" > "$T/unit"
	expect_exit 2 "refuses: $1" check_unit "$T/unit"
}
unit_with "User=root" 's/^User=ponder-chat/User=root/'
unit_with "Group=root" 's/^Group=ponder-chat/Group=root/'
unit_with "no User" '/^User=/d'
unit_with "NoNewPrivileges=false" 's/^NoNewPrivileges=true/NoNewPrivileges=false/'
unit_with "ExecStart=+ (runs as root)" 's|^ExecStart=|ExecStart=+|'
unit_with "ExecStartPre=!" '/^ExecStart=/a ExecStartPre=!/bin/sh -c id'
unit_with "relative ExecStart" 's|^ExecStart=/usr/bin/node|ExecStart=node|'
unit_with "a second EnvironmentFile" '/^EnvironmentFile=/i EnvironmentFile=/etc/shadow'
unit_with "StandardOutput=file:" '/^ExecStart=/a StandardOutput=file:/etc/passwd'
unit_with "LoadCredential" '/^ExecStart=/a LoadCredential=x:/etc/shadow'
unit_with "SupplementaryGroups" '/^ExecStart=/a SupplementaryGroups=sudo'
unit_with "AmbientCapabilities" '/^ExecStart=/a AmbientCapabilities=CAP_SYS_ADMIN'
unit_with "Wants=reboot.target" 's/^Wants=network-online.target/Wants=network-online.target reboot.target/'
unit_with "WorkingDirectory=/" 's|^WorkingDirectory=.*|WorkingDirectory=/|'
unit_with "CacheDirectory elsewhere" 's|^CacheDirectory=ponder-chat|CacheDirectory=../etc|'
unit_with "an unknown section" '$a [Socket]\nListenStream=80'
unit_with "a line continuation" 's|^ExecStart=\(.*\)|ExecStart=\1 \\|'
unit_with "WantedBy another target" 's/^WantedBy=.*/WantedBy=rescue.target/'

echo "== Caddyfile rendering"
echo chat.example.org > "$ROOT/domain"
render() { # NAME: render with the current flags into $T/Caddyfile.NAME
	render_caddyfile "$HERE/Caddyfile" "$HERE/cloudflare-ips" "$T/Caddyfile.$1"
}
# Caddy 2.7 or later parses each rendering (adapt opens no logs and gets no
# certificates). CADDY=/path/to/caddy picks another binary.
CADDY=${CADDY:-caddy}
if command -v "$CADDY" >/dev/null && printf '%s\n' 2.7 "$("$CADDY" version | grep -o '^v\?[0-9.]*' | tr -d v)" | sort -VC; then
	caddy_ok() { "$CADDY" adapt --config "$1" --adapter caddyfile >/dev/null 2>"$T/caddy.err"; }
else
	echo "skip  Caddy 2.7 or later is not installed: the renderings are not parsed"
	caddy_ok() { return 0; }
fi
check_render() { # NAME OPS(yes|no) CLOUDFLARE(yes|no)
	local f=$T/Caddyfile.$1 ok=1
	if ! (render "$1"); then fail "renders $1"; return; fi
	grep -q '{\$' "$f" && ok=0
	grep -q '^chat.example.org {' "$f" || ok=0
	if [ "$2" = yes ]; then grep -q '^ops.example.org {' "$f" || ok=0; else ! grep -q 'ops.example.org\|127.0.0.1:3501' "$f" || ok=0; fi
	if [ "$3" = yes ]; then [ "$(grep -c 'abort @direct' "$f")" = "$([ "$2" = yes ] && echo 2 || echo 1)" ] || ok=0; else ! grep -q 'abort @direct' "$f" || ok=0; fi
	caddy_ok "$f" || { ok=0; cat "$T/caddy.err"; }
	if [ $ok = 1 ]; then pass "renders $1"; else fail "renders $1"; fi
}
rm -f "$ROOT/ops-domain" "$ROOT/cloudflare"
check_render plain no no
touch "$ROOT/cloudflare"
check_render cloudflare no yes
grep -q '@direct not remote_ip 127.0.0.1 ::1 ' "$T/Caddyfile.cloudflare" && pass "ponder-ops can check Caddy from the server" || fail "ponder-ops can check Caddy from the server"
echo ops.example.org > "$ROOT/ops-domain"
check_render ops-cloudflare yes yes
rm -f "$ROOT/cloudflare"
check_render ops-direct yes no
grep -q 'flush_interval -1' "$T/Caddyfile.ops-direct" && pass "ops site streams (flush_interval -1)" || fail "ops site streams"
# Only Tailscale Serve may say who a caller is: a request through Caddy never brings its own.
for h in Tailscale-User-Login Tailscale-User-Name Tailscale-User-Profile-Pic Tailscale-Headers-Info Tailscale-Cap; do
	grep -q "header_up -$h\$" "$T/Caddyfile.ops-direct" || fail "ops site strips $h"
done
[ "$(grep -c 'header_up -Tailscale-' "$T/Caddyfile.ops-direct")" = 5 ] && pass "ops site strips the Tailscale identity headers" || fail "ops site strips the Tailscale identity headers"
echo 'chat.example.org/e id' > "$ROOT/domain"
expect_exit 2 "refuses a domain file that is not a host name" render bad-domain
echo chat.example.org > "$ROOT/domain"
echo 'ops.example.org { }' > "$ROOT/ops-domain"
expect_exit 2 "refuses an ops-domain file that is not a host name" render bad-ops
rm -f "$ROOT/ops-domain"
printf '173.245.48.0/20\nevil|s\n' > "$T/ips"
expect_exit 2 "refuses a cloudflare-ips line that is not a range" render_caddyfile "$HERE/Caddyfile" "$T/ips" "$T/Caddyfile.bad-ips"

echo "== restore-test paths"
echo dump > "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump"
echo dump > "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump.age"
echo dump > "$BACKUPS/sub/nested.dump"
echo secret > "$T/outside.dump"
ln -s "$T/outside.dump" "$BACKUPS/link.dump"
ln -s "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump.age" "$BACKUPS/link-to-age.dump"
mkdir "$BACKUPS/dir.dump"
expect_exit 2 "refuses a path outside the backups" cmd_restore_test "$T/outside.dump"
expect_exit 2 "refuses ../ out of the backups" cmd_restore_test "$BACKUPS/../outside.dump"
expect_exit 2 "refuses a symlink out of the backups" cmd_restore_test "$BACKUPS/link.dump"
expect_exit 2 "refuses an .age file" cmd_restore_test "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump.age"
expect_exit 2 "refuses a symlink to an .age file" cmd_restore_test "$BACKUPS/link-to-age.dump"
expect_exit 2 "refuses a nested folder" cmd_restore_test "$BACKUPS/sub/nested.dump"
expect_exit 2 "refuses a folder" cmd_restore_test "$BACKUPS/dir.dump"
expect_exit 2 "refuses a missing file" cmd_restore_test "$BACKUPS/nope.dump"

# The good path, with PostgreSQL and runuser stubbed: the scratch database is made,
# restored and counted as the restricted role, then dropped, and the last line is the
# JSON ponder-ops reads. pg (postgres) logs to pg.log and its SQL to admin.sql; what
# runs as the restore role logs to restore.log with the user and connection it used.
ROLE_CHECK=t
pg() {
	echo "$*" >> "$T/pg.log"
	case "$1 $*" in
	psql*-At*) cat >> "$T/admin.sql"; echo "$ROLE_CHECK" ;;
	psql*-c*) ;;
	psql*) cat >> "$T/admin.sql" ;;
	esac
}
runuser() { local user=$2; shift 3; RUN_AS=$user "$@"; } # runuser -u USER -- CMD...
restore_log() { echo "as=$RUN_AS user=${PGUSER:-} host=${PGHOST:-} db=${PGDATABASE:-} pw=${#PGPASSWORD} $*" >> "$T/restore.log"; }
pg_restore() {
	restore_log pg_restore "$@"
	case " $* " in
	*" -l "*) printf '%s\n' '2; 3079 16388 EXTENSION - vector ' '3741; 0 0 COMMENT - EXTENSION vector' '220; 1259 17000 TABLE public threads ponder_chat' ;;
	*" -L "*)
		local prev="" a
		for a in "$@"; do
			if [ "$prev" = "-L" ]; then cp "$a" "$T/toc.used"; break; fi
			prev=$a
		done
		;;
	esac
}
psql() { restore_log psql "$@"; cat > "$T/count.sql"; echo '{"threadsCount" : 12, "usersCount" : 3, "workspacesCount" : 2, "memoriesCount" : 40}'; }
restore_ok() { (cmd_restore_test "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump") 2>"$T/err"; }
mkdir -p "$WORK"
OUT=$(restore_ok)
if [ $? = 0 ] && printf '%s\n' "$OUT" | tail -1 | grep -q '"memoriesCount" : 40'; then pass "restore-test prints the four counts"; else fail "restore-test prints the four counts: $OUT $(cat "$T/err")"; fi
grep -q "^dropdb --if-exists --force ponder_chat_restore_test" "$T/pg.log" && pass "restore-test drops the scratch database" || fail "restore-test drops the scratch database"
grep -q "^createdb -O ponder_restore_test ponder_chat_restore_test" "$T/pg.log" && pass "the restore role owns the scratch database" || fail "the restore role owns the scratch database"
! grep -q "pg_restore\|core_count" "$T/pg.log" && pass "postgres never restores or counts the dump" || fail "postgres never restores or counts the dump"
[ "$(grep -c 'pg_restore' "$T/restore.log")" = 2 ] && ! grep 'pg_restore\|psql' "$T/restore.log" | grep -qv "as=nobody user=ponder_restore_test host=127.0.0.1 db=ponder_chat_restore_test pw=64 " \
	&& pass "pg_restore and the counts run as nobody, connected as ponder_restore_test over 127.0.0.1 with a 64-character password" \
	|| fail "restore runs as the restricted role: $(cat "$T/restore.log")"
grep -q -- "--no-owner --no-acl -L .* -d ponder_chat_restore_test" "$T/restore.log" && pass "restores into ponder_chat_restore_test only" || fail "restores into ponder_chat_restore_test only"
! grep -q -- "-d ponder_chat\$\|-d ponder_chat " "$T/pg.log" "$T/restore.log" && pass "never connects to ponder_chat" || fail "never connects to ponder_chat"
grep -q '^;2; 3079 16388 EXTENSION - vector' "$T/toc.used" && grep -q '^;3741; 0 0 COMMENT - EXTENSION vector' "$T/toc.used" && grep -q '^220; ' "$T/toc.used" \
	&& pass "the dump's extension entries are left out, its tables kept" || fail "TOC filter: $(cat "$T/toc.used")"
grep -q "nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls" "$T/admin.sql" && pass "the restore role has no attributes" || fail "the restore role has no attributes"
grep -q "from pg_auth_members where member = 'ponder_restore_test'" "$T/admin.sql" && pass "the restore role's memberships are revoked" || fail "the restore role's memberships are revoked"
grep -q "revoke all on database ponder_chat from public;" "$T/admin.sql" && grep -q "revoke all on database ponder_chat from ponder_restore_test;" "$T/admin.sql" \
	&& pass "the restore role cannot connect to ponder_chat" || fail "the restore role cannot connect to ponder_chat"
grep -q "grant connect on database ponder_chat to %I', rolname) from pg_roles where rolname = 'ponder_backup'" "$T/admin.sql" && pass "ponder_backup keeps CONNECT" || fail "ponder_backup keeps CONNECT"
! grep -qE "[0-9a-f]{64}" "$T/pg.log" && pass "the password is never on a command line" || fail "the password is never on a command line"
for table in threads users workspaces memories; do
	grep -q "pg_temp.core_count('$table')" "$T/count.sql" || fail "counts $table"
done
grep -q "relkind in ('r', 'p')" "$T/count.sql" && pass "counts the four core tables, plain tables only" || fail "counts plain tables only"
grep -q "alter role ponder_restore_test nologin password null" "$T/pg.log" && pass "the restore role cannot log in after the run" || fail "the restore role cannot log in after the run"
: > "$T/restore.log"
ROLE_CHECK=f
expect_exit 2 "refuses to restore when the role has more rights than it needs" restore_ok
! grep -q pg_restore "$T/restore.log" && pass "nothing is restored then" || fail "nothing is restored then"
ROLE_CHECK=t

echo "== provision.sh checks (before it changes anything)"
# apt-get and friends are stubs: a check that does not stop provision.sh shows up as
# a run of the first step instead of a clean refusal.
mkdir -p "$T/bin"
for cmd in apt-get swapon adduser; do printf '#!/bin/sh\necho "ran %s" >&2; exit 97\n' "$cmd" > "$T/bin/$cmd"; chmod +x "$T/bin/$cmd"; done
provision() { env -i PATH="$T/bin:/usr/bin:/bin" HOME="$T" DOMAIN=chat.example.org DEPLOY_KEY="ssh-ed25519 AAAA test" "$@" bash "$HERE/provision.sh"; }
expect_exit 1 "provision refuses OPS_AUTH=tailscale with an OPS_DOMAIN" provision OPS_AUTH=tailscale OPS_DOMAIN=ops.example.org
grep -q "OPS_AUTH=tailscale cannot be used with OPS_DOMAIN" "$T/out" && pass "says why" || fail "says why: $(head -c 300 "$T/out")"
expect_exit 97 "provision goes on with OPS_AUTH=tailscale and no OPS_DOMAIN" provision OPS_AUTH=tailscale
expect_exit 97 "provision goes on with OPS_DOMAIN and cloudflare_access" provision OPS_DOMAIN=ops.example.org

# A fresh server has no /etc/ponder-chat/env yet: reading the old internal secret must
# not stop the script (set -euo pipefail). The lines run as they are in provision.sh.
secret_lines=$(grep 'EXISTING=' "$HERE/provision.sh")
read_secret() { APP_ENV=$1 bash -c "set -euo pipefail; $secret_lines"'; printf "%s" "$EXISTING"'; }
expect_exit 0 "provision reads no internal secret when the env file is missing" read_secret "$T/no-such-env"
[ -z "$(read_secret "$T/no-such-env")" ] && pass "and finds none" || fail "and finds none"
printf 'A=1\nPONDER_OPS_INTERNAL_SECRET=old\nPONDER_OPS_INTERNAL_SECRET=kept\n' > "$T/env"
[ "$(read_secret "$T/env")" = kept ] && pass "provision keeps the internal secret of an existing env file" || fail "keeps the existing secret: $(read_secret "$T/env")"

echo
if [ $FAILED = 0 ]; then echo "All passed."; else echo "Some tests failed."; exit 1; fi
