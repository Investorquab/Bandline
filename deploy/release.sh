#!/usr/bin/env bash
# Installs one release from a git archive and switches to it. Run as root:
#   release.sh /tmp/tailfeed-<commit>.tar.gz
# Rolls back to the previous release if the new one doesn't answer /api/health.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run as root"; exit 1; }
archive="${1:?usage: release.sh tailfeed-<commit>.tar.gz}"
name="$(basename "$archive" .tar.gz)"
root=/opt/tailfeed
dir="$root/releases/$name"
port="$(sed -n 's/^PORT=//p' /etc/tailfeed/tailfeed.env | tail -1)"
port="${port:-8787}"

[ -e "$dir" ] && { echo "$dir already exists"; exit 1; }

# Back up the data folder first.
tar -czf "/var/backups/tailfeed/data-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" -C /var/lib tailfeed
ls -1t /var/backups/tailfeed/data-*.tar.gz | tail -n +11 | xargs -r rm -f

# Unpack and build as the service user, then make the release read-only to it.
install -d -o tailfeed -g tailfeed -m 755 "$dir"
tar -xzf "$archive" -C "$dir"
chown -R tailfeed:tailfeed "$dir"
if find "$dir" \( -name '.env' -o -name '*keypair*.json' -o -path '*/private/*' \) | grep -q .; then
  echo "Refusing: the archive holds a private file"; rm -rf "$dir"; exit 1
fi
runuser -u tailfeed -- env HOME=/var/lib/tailfeed XDG_DATA_HOME=/var/cache/tailfeed XDG_CACHE_HOME=/var/cache/tailfeed CI=1 bash -c "cd '$dir' && pnpm install --frozen-lockfile && pnpm build"
chown -R root:root "$dir"

previous="$(readlink -f "$root/current" || true)"
ln -sfn "$dir" "$root/current.new" && mv -T "$root/current.new" "$root/current"
systemctl restart tailfeed

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
    echo "Release $name is up"
    ls -1dt "$root"/releases/* | tail -n +4 | xargs -r rm -rf
    exit 0
  fi
  sleep 2
done

echo "Release $name did not answer /api/health; rolling back"
if [ -n "$previous" ] && [ -d "$previous" ]; then
  ln -sfn "$previous" "$root/current.new" && mv -T "$root/current.new" "$root/current"
  systemctl restart tailfeed
fi
exit 1
