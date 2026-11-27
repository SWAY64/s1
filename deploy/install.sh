#!/bin/bash
# Runs ON THE SERVER, as root, from inside an unpacked release. Started by the
# "S1-Deploy" command in AWS Systems Manager after the release's checksum has
# been verified. Steps: settings and database logins, migrations, switch to the
# new release, restart, health check. If the health check fails, it switches
# back to the previous release.
set -euo pipefail

REL="$(cd "$(dirname "$0")/.." && pwd)"
# The release that is live now, if there is one (none on the very first install).
PREV=""
if [ -L /opt/s1/current ]; then PREV="$(readlink -f /opt/s1/current)"; fi
[ "$PREV" = "$REL" ] && PREV=""
echo "== Installing $(cat "$REL/VERSION")"

# Stack settings written when the server was created (database address, key id, domain).
set -a; . /etc/s1/stack.env; set +a

# 1. Database logins, secrets, and the app's settings file.
node "$REL/dist/provision.mjs"

# 2. Migrations, as the owner login (the app itself never has it).
( set -a; . /etc/s1/migrate.env; set +a; node "$REL/dist/migrate.mjs" )

# 3. Files: owned by root, readable by the app, nobody else.
chown -R root:s1 "$REL"
chmod -R u=rwX,g=rX,o= "$REL"
chmod o+x "$REL" && chmod -R o+rX "$REL/web"     # the web server reads only the static files

# 4. Service definition and web server config travel with the release.
install -m 0644 "$REL/deploy/s1-api.service" /etc/systemd/system/s1-api.service
sed "s/__DOMAIN__/${S1_DOMAIN}/g" "$REL/deploy/Caddyfile.tmpl" > /etc/caddy/Caddyfile.new
if ! out="$(HOME=/root /usr/local/bin/caddy validate --config /etc/caddy/Caddyfile.new --adapter caddyfile 2>&1)"; then echo "!! Web server config is invalid:"; echo "$out"; exit 1; fi
mv /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile
systemctl daemon-reload

# 5. Switch and restart.
ln -sfn "$REL" /opt/s1/current
systemctl enable s1-api caddy >/dev/null 2>&1
systemctl restart s1-api

# Healthy = the API is up AND every module's database login works.
healthy() { for i in $(seq 1 30); do curl -fsS -m 3 http://127.0.0.1:4000/api/ready >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
if ! healthy; then
  echo "!! The new release did not become ready."
  echo "   health: $(curl -s -m 3 http://127.0.0.1:4000/api/health || echo 'no answer')"
  echo "   ready:  $(curl -s -m 3 http://127.0.0.1:4000/api/ready || echo 'no answer')"
  echo "   Last log lines:"; journalctl -u s1-api -n 40 --no-pager -o cat || true
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    echo "!! Switching back to $(cat "$PREV/VERSION" 2>/dev/null || echo "$PREV")"
    ln -sfn "$PREV" /opt/s1/current; systemctl restart s1-api
  else
    echo "!! No earlier release to switch back to. Stopping S1 until a working release is installed."
    systemctl stop s1-api || true
  fi
  exit 1
fi
systemctl is-active --quiet caddy && systemctl reload caddy || systemctl restart caddy

# 6. Keep the last 5 releases for quick roll-back.
ls -1dt /opt/s1/releases/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf
echo "== S1 $(cat "$REL/VERSION") is live at https://${S1_DOMAIN}"
