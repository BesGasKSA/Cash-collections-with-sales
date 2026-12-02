#!/usr/bin/env bash
# One-time setup of the Oracle Cloud Always Free VM (Ubuntu 24.04, Jeddah region).
# Run as the default 'ubuntu' user:  bash setup.sh <your-api-hostname>
set -euo pipefail
HOST="${1:?usage: bash setup.sh cash-api.bestgas.sa}"

# Node 22 LTS and Caddy, from their official package sources
sudo apt-get update -y
sudo apt-get install -y ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update -y && sudo apt-get install -y caddy

# open 80/443 in the VM's own firewall (Oracle images ship iptables rules that block them)
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent && sudo netfilter-persistent save

# the app, under its own user
sudo useradd --system --home /opt/bestgas --shell /usr/sbin/nologin bestgas || true
sudo mkdir -p /opt/bestgas && sudo chown "$USER" /opt/bestgas
[ -d /opt/bestgas/app ] || git clone --branch supabase-backend https://github.com/BesGasKSA/Cash-collections-with-sales.git /opt/bestgas/app
cd /opt/bestgas/app && node tools/build-edge-bundle.js && (cd server && npm ci --omit=dev)
[ -f server/.env ] || cp server/.env.example server/.env
chmod 600 server/.env
sudo chown -R bestgas /opt/bestgas/app/server/.env

sudo cp server/deploy/bestgas-api.service /etc/systemd/system/
sed "s/cash-api.bestgas.sa/$HOST/" server/deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
echo
echo "Next: put the real values in /opt/bestgas/app/server/.env (sudo nano), then:"
echo "  sudo systemctl enable --now bestgas-api && sudo systemctl reload caddy"
echo "  curl https://$HOST/health"
