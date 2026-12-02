#!/usr/bin/env bash
# Deploy the latest code: pull, rebuild the .gs bundle, restart. About 5 seconds of downtime.
set -euo pipefail
cd /opt/bestgas/app
git pull --ff-only
node tools/build-edge-bundle.js
(cd server && npm ci --omit=dev)
sudo systemctl restart bestgas-api
sleep 3 && curl -fsS http://127.0.0.1:8080/health && echo
