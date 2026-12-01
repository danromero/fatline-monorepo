#!/usr/bin/env bash
# Deploys this folder as a Fatline network on your Cloudflare account, checks it, and prints a code
# that makes you its admin. Run it again with the same --name to update. ./deploy.sh --help, or SETUP.md.
set -euo pipefail
cd "$(dirname "$0")"
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 18)) { console.error("This needs Node.js 22.18 or later."); process.exit(1); }'
[ -x node_modules/.bin/wrangler ] || npm ci --no-audit --no-fund
exec node client/deploy.ts "$@"
