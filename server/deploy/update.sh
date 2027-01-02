#!/usr/bin/env bash
# Put the latest code live with nobody noticing: pull, rebuild the .gs bundle, start the new server beside the old
# one, let it load everything, then change over (server/main.mjs). If the new one does not come up, the old one stays
# and this script ends with an error.   --restart  stops and starts instead (.env, main.mjs or the service changed).
set -euo pipefail
up() { curl -fsS -m 5 http://127.0.0.1:8080/health | sed -nE 's/.*"up":([0-9]+).*/\1/p'; }
main() {
  cd /opt/bestgas/app
  local was lock now i
  was=$(git rev-parse HEAD)
  git pull --ff-only
  node tools/build-edge-bundle.js
  # the old server is still working with these files: replaced only when the list itself changed
  lock=$(git diff --name-only "$was" HEAD -- server/package-lock.json)
  if [ -n "$lock" ] || [ ! -d server/node_modules ]; then (cd server && npm ci --omit=dev); fi
  if [ "${1:-}" = "--restart" ] || ! systemctl is-active -q bestgas-api || ! systemctl show bestgas-api -p ExecStart --value | grep -q main.mjs; then
    sudo systemctl restart bestgas-api
    sleep 3; curl -fsS http://127.0.0.1:8080/health; echo; return
  fi
  if [ -n "$(git diff --name-only "$was" HEAD -- server/main.mjs server/deploy/bestgas-api.service)" ]; then
    echo "note: main.mjs or the service file changed; they apply at the next update.sh --restart"
  fi
  was=$(up)
  sudo systemctl reload bestgas-api
  echo "the new server is loading beside the old one..."
  for i in $(seq 1 125); do
    sleep 2; now=$(up || true)
    if [ -n "$now" ] && [ "$now" != "$was" ]; then echo "changed over after $((i * 2)) s"; curl -fsS http://127.0.0.1:8080/health; echo; return; fi
  done
  echo "the new server did not take over; the old one is still answering. See: journalctl -u bestgas-api" >&2
  exit 1
}
main "$@"; exit
