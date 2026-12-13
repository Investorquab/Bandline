#!/usr/bin/env bash
# Prints PASS or FAIL for each point. Never prints a secret. Run as root:
#   verify.sh tailfeed.example.com
set -uo pipefail
domain="${1:?usage: verify.sh <domain>}"
fails=0
check() { if eval "$2" >/dev/null 2>&1; then echo "PASS  $1"; else echo "FAIL  $1"; fails=$((fails + 1)); fi; }
port="$(sed -n 's/^PORT=//p' /etc/tailfeed/tailfeed.env 2>/dev/null | tail -1)"; port="${port:-8787}"

check "service is running" "systemctl is-active --quiet tailfeed"
check "service user has no login shell" "[ \"\$(getent passwd tailfeed | cut -d: -f7)\" = /usr/sbin/nologin ]"
check "env file is root:tailfeed 640" "[ \"\$(stat -c '%U:%G %a' /etc/tailfeed/tailfeed.env)\" = 'root:tailfeed 640' ]"
check "key files are root:tailfeed 640" "! find /etc/tailfeed/keys -type f ! -perm 640 | grep -q . && ! find /etc/tailfeed/keys -type f ! -user root | grep -q ."
check "no secrets in the release" "! find -L /opt/tailfeed/current -path '*/node_modules' -prune -o \( -name '.env' -o -name '*keypair*.json' -o -path '*/private/*' \) -print | grep -q ."
check "app listens on this machine only" "ss -ltnH \"sport = :$port\" | grep -q '127.0.0.1:$port' && ! ss -ltnH \"sport = :$port\" | grep -qv '127.0.0.1:$port'"
check "health answers locally" "curl -fsS http://127.0.0.1:$port/api/health | grep -q '\"ok\":true'"
check "feeds list tokens" "curl -fsS https://$domain/api/feeds | grep -q '\"tokens\":\[{'"
check "page loads over https" "curl -fsS -o /dev/null https://$domain/"
check "page sends a content security policy" "curl -fsSI https://$domain/ | grep -qi '^content-security-policy:'"
check "http redirects to https" "curl -sSI http://$domain/ | grep -qi '^location: https://'"
check "data folder is the service user's" "[ \"\$(stat -c %U /var/lib/tailfeed)\" = tailfeed ]"
check "a backup from the last 7 days exists" "find /var/backups/tailfeed -name 'data-*.tar.gz' -mtime -7 | grep -q ."

[ "$fails" -eq 0 ] && echo "All checks passed" || echo "$fails check(s) failed"
exit "$fails"
