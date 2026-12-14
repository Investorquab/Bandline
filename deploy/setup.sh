#!/usr/bin/env bash
# One-time server setup. Run as root on Ubuntu: creates the service user,
# the folders and the systemd unit. Changes nothing else.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run as root"; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"

command -v node >/dev/null || { echo "Install Node 22 first"; exit 1; }
command -v pnpm >/dev/null || { echo "Install pnpm 10 first (corepack enable)"; exit 1; }

id tailfeed >/dev/null 2>&1 || useradd --system --home-dir /var/lib/tailfeed --shell /usr/sbin/nologin tailfeed

install -d -o root -g root -m 755 /opt/tailfeed /opt/tailfeed/releases
install -d -o tailfeed -g tailfeed -m 700 /var/lib/tailfeed
install -d -o root -g tailfeed -m 750 /etc/tailfeed /etc/tailfeed/keys
install -d -o root -g root -m 700 /var/backups/tailfeed
# pnpm's store and its own downloads go here, so the data backups stay small.
install -d -o tailfeed -g tailfeed -m 700 /var/cache/tailfeed

install -o root -g root -m 644 "$here/tailfeed.service" /etc/systemd/system/tailfeed.service
systemctl daemon-reload
systemctl enable tailfeed >/dev/null

echo "Done. Next: put the env file and keys in /etc/tailfeed (see deploy/README.md), then run release.sh."
