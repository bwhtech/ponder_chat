#!/usr/bin/env bash
# Restarts Caddy and PostgreSQL after a crash, and keeps security updates and their
# reboots to 02:00-03:15 in India. provision.sh runs it. On a server that is already set
# up, run it alone as root: bash deploy/reliability.sh
# It restarts no service. Safe to run again.
set -euo pipefail

install -d /etc/systemd/system/{caddy,postgresql@}.service.d /etc/systemd/system/apt-daily-upgrade.timer.d

# StartLimitIntervalSec=0: never give up, however often it fails.
cat > /etc/systemd/system/caddy.service.d/90-ponder-restart.conf <<'CONF'
[Unit]
StartLimitIntervalSec=0

[Service]
Restart=always
RestartSec=2
CONF

# To stop it for maintenance, use systemctl or pg_ctlcluster as root. After a stop as the
# postgres user, systemd starts it again.
cat > /etc/systemd/system/postgresql@.service.d/90-ponder-restart.conf <<'CONF'
[Unit]
StartLimitIntervalSec=0

[Service]
Restart=on-failure
RestartSec=2
CONF

# An update may restart the app and PostgreSQL for a few seconds.
# Persistent=false: a server that was off at that time waits for the next night.
cat > /etc/systemd/system/apt-daily-upgrade.timer.d/90-ponder-window.conf <<'CONF'
[Timer]
OnCalendar=
OnCalendar=*-*-* 20:30 UTC
RandomizedDelaySec=15m
Persistent=false
CONF

# The reboot time is in the server's time zone.
REBOOT_AT=$(date -d '21:30 UTC' +%H:%M)
cat > /etc/apt/apt.conf.d/52ponder-unattended <<CONF
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "$REBOOT_AT";
CONF

systemctl daemon-reload
systemctl restart apt-daily-upgrade.timer
