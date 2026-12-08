$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$VendorDir = Join-Path $Root "vendor\flow-mcp"

Write-Host "=== Flow MCP Gateway — Windows One-Click Setup ===" -ForegroundColor Cyan

# 1. Verify Node >= 22
$nodeVerRaw = (& node -v 2>$null)
if (-not $nodeVerRaw) {
  throw "Node.js not found. Please install Node.js 22+ from https://nodejs.org/"
}
$major = [int]($nodeVerRaw.TrimStart('v').Split('.')[0])
if ($major -lt 22) {
  throw "Node.js 22+ is required (found $nodeVerRaw)."
}
Write-Host "[OK] Node.js $nodeVerRaw"

# 2. Verify Git
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "Git not found. Please install Git first."
}

# 3. Clone or update upstream GTAI-1/flow-mcp into ./vendor/flow-mcp
New-Item -ItemType Directory -Force -Path (Join-Path $Root "vendor") | Out-Null
if (Test-Path (Join-Path $VendorDir ".git")) {
  Write-Host "[1/3] Updating existing vendor\flow-mcp ..."
  git -C $VendorDir pull --ff-only
} else {
  Write-Host "[1/3] Cloning upstream https://github.com/GTAI-1/flow-mcp.git ..."
  git clone https://github.com/GTAI-1/flow-mcp.git $VendorDir
}

# 4. Install & build upstream flow-mcp
Write-Host "[2/3] Installing dependencies & building flow-mcp ..."
Push-Location $VendorDir
npm install
npm run build
Pop-Location

# 5. Create .env from .env.example if missing
$envFile = Join-Path $Root ".env"
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $Root ".env.example") $envFile
  Write-Host "[3/3] Created .env from .env.example (edit proxy/browser settings if needed)."
} else {
  Write-Host "[3/3] Kept existing .env."
}

Write-Host ""
Write-Host "Setup complete! Next steps:" -ForegroundColor Green
Write-Host "  1. First-time login:  npm run login"
Write-Host "  2. Start API gateway: npm start"
Write-Host "  3. Zero-credit check: npm test"
