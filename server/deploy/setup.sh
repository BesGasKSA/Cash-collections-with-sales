#!/usr/bin/env bash
# One-time setup of the Oracle Cloud Always Free VM (Ubuntu 24.04, Jeddah region).
# Run as the default 'ubuntu' user:  bash setup.sh <your-api-hostname>
set -euo pipefail
# nothing may stop for a question: this runs over SSH from deploy-vm.ps1
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
apt() { sudo DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get "$@"; }
HOST="${1:?usage: bash setup.sh cash-api.bestgas.sa}"

# Node 22 LTS and Caddy, from their official package sources
apt update -y
apt install -y ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
apt install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
apt update -y && apt install -y caddy

# 2 GB of swap: the free AMD shape has only 1 GB of memory (the Ampere shape has more and loses nothing)
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# open 80/443 in the VM's own firewall (Oracle images ship iptables rules that block them)
# before the image's own REJECT rule, wherever it sits (a fixed position 6 landed after it on 2026-12-03)
REJ=$(sudo iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')
for p in 443 80; do sudo iptables -C INPUT -m state --state NEW -p tcp --dport $p -j ACCEPT 2>/dev/null || sudo iptables -I INPUT ${REJ:-1} -m state --state NEW -p tcp --dport $p -j ACCEPT; done
echo iptables-persistent iptables-persistent/autosave_v4 boolean true | sudo debconf-set-selections
echo iptables-persistent iptables-persistent/autosave_v6 boolean true | sudo debconf-set-selections
apt install -y iptables-persistent && sudo netfilter-persistent save

# the app, under its own user
sudo useradd --system --home /opt/bestgas --shell /usr/sbin/nologin bestgas || true
sudo mkdir -p /opt/bestgas && sudo chown "$USER" /opt/bestgas
if [ -d /opt/bestgas/app/.git ]; then git -C /opt/bestgas/app pull --ff-only; else git clone --branch supabase-backend https://github.com/BesGasKSA/Cash-collections-with-sales.git /opt/bestgas/app; fi
cd /opt/bestgas/app && node tools/build-edge-bundle.js && (cd server && npm ci --omit=dev)
sudo test -f server/.env || cp server/.env.example server/.env
sudo chmod 600 server/.env
sudo chown bestgas server/.env

sudo cp server/deploy/bestgas-api.service /etc/systemd/system/
sed "s/cash-api.bestgas.sa/$HOST/" server/deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
echo
echo "Next: put the real values in /opt/bestgas/app/server/.env (sudo nano), then:"
echo "  sudo systemctl enable --now bestgas-api && sudo systemctl reload caddy"
echo "  curl https://$HOST/health"
