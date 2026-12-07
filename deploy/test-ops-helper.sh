#!/usr/bin/env bash
# Dry tests for deploy/ponder-ops-helper: argument checks, the ponder-chat.service
# allowlist, the Caddyfile rendering and the restore-test path checks. Runs as any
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
echo ops.example.org > "$ROOT/ops-domain"
check_render ops-cloudflare yes yes
rm -f "$ROOT/cloudflare"
check_render ops-direct yes no
grep -q 'flush_interval -1' "$T/Caddyfile.ops-direct" && pass "ops site streams (flush_interval -1)" || fail "ops site streams"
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
# restored, counted and dropped, and the last line is the JSON ponder-ops reads.
pg() {
	echo "$*" >> "$T/pg.log"
	case $1 in psql) case "$*" in *-At*) echo '{"threadsCount" : 12, "usersCount" : 3, "workspacesCount" : null}' ;; esac ;; pg_restore) cat > /dev/null ;; esac
}
runuser() { shift 3; "$@"; } # runuser -u USER -- CMD...
OUT=$( (cmd_restore_test "$BACKUPS/ponder_chat-20261207-021500-scheduled.dump") 2>"$T/err")
if [ $? = 0 ] && printf '%s\n' "$OUT" | tail -1 | grep -q '"threadsCount" : 12'; then pass "restore-test prints the counts"; else fail "restore-test prints the counts: $OUT $(cat "$T/err")"; fi
grep -q "^dropdb --if-exists ponder_chat_restore_test" "$T/pg.log" && pass "restore-test drops the scratch database" || fail "restore-test drops the scratch database"
grep -q "pg_restore --no-owner --no-acl -d ponder_chat_restore_test" "$T/pg.log" && pass "restores into ponder_chat_restore_test only" || fail "restores into ponder_chat_restore_test only"
! grep -q -- "-d ponder_chat\$\|-d ponder_chat " "$T/pg.log" && pass "never touches ponder_chat" || fail "never touches ponder_chat"

echo
if [ $FAILED = 0 ]; then echo "All passed."; else echo "Some tests failed."; exit 1; fi
