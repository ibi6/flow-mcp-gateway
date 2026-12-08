#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR_DIR="${ROOT_DIR}/vendor/flow-mcp"

echo "=== Flow MCP Gateway — macOS / Linux Setup ==="

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 22+ is required. Install from https://nodejs.org/" >&2
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "Error: Node.js 22+ required (found $(node -v))." >&2
  exit 1
fi
echo "[OK] Node.js $(node -v)"

mkdir -p "${ROOT_DIR}/vendor"
if [ -d "${VENDOR_DIR}/.git" ]; then
  echo "[1/3] Updating vendor/flow-mcp ..."
  git -C "${VENDOR_DIR}" pull --ff-only
else
  echo "[1/3] Cloning https://github.com/GTAI-1/flow-mcp.git ..."
  git clone https://github.com/GTAI-1/flow-mcp.git "${VENDOR_DIR}"
fi

echo "[2/3] Building flow-mcp ..."
(cd "${VENDOR_DIR}" && npm install && npm run build)

if [ ! -f "${ROOT_DIR}/.env" ]; then
  cp "${ROOT_DIR}/.env.example" "${ROOT_DIR}/.env"
  echo "[3/3] Created .env from .env.example."
else
  echo "[3/3] Kept existing .env."
fi

echo ""
echo "Setup complete! Next steps:"
echo "  1. First-time login:  npm run login"
echo "  2. Start API gateway: npm start"
echo "  3. Zero-credit check: npm test"
