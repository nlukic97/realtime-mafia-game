#!/usr/bin/env bash
# Builds and restarts the app on the server, from the code already pulled.
# Run as the `mafia` user, after `git pull` (the GitHub deploy does both).
# Restarting ends any game in progress.

set -euo pipefail
cd "$(dirname "$0")"

echo "→ installing dependencies"
npm ci

echo "→ building the browser code"
npm run build

echo "→ restarting the app"
sudo systemctl restart mafia

# give it a moment, then make sure it actually came back up
sleep 3
if systemctl is-active --quiet mafia; then
    echo "✓ deployed $(git log -1 --format='%h %s')"
else
    echo "✗ the app didn't start; see: tail -n 50 logs/node.log" >&2
    exit 1
fi
