#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="${HOME}/.local/bin:${PATH}"

cd "${REPO_DIR}"
echo "[OpenSerial Update] Pulling latest commits..."
git pull --ff-only

echo "[OpenSerial Update] Installing dependencies (npm ci)..."
npm ci --no-audit --no-fund

echo "[OpenSerial Update] Building production Web UI..."
npm run build

echo "[OpenSerial Update] Running test suite..."
npm test

echo "[OpenSerial Update] Restarting openserial-studio.service..."
sudo systemctl restart openserial-studio

echo "[OpenSerial Update] Checking local health endpoint..."
for _ in $(seq 1 15); do
  if curl -sf http://127.0.0.1:8765/api/health; then
    echo ""
    echo "[OpenSerial Update] Deployment healthy."
    exit 0
  fi
  sleep 0.5
done

echo "[OpenSerial Update] Health check failed!" >&2
sudo journalctl -u openserial-studio -n 30 --no-pager >&2
exit 1
