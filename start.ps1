param(
  [int]$Port = 3721,
  [string]$ListenHost = "127.0.0.1",
  [switch]$Dev,
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "未检测到 Node.js，请先安装 Node.js 24+"
  exit 1
}

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Error "未检测到 pnpm，请先安装 pnpm (npm install -g pnpm)"
  exit 1
}

if (-not (Test-Path "node_modules")) {
  Write-Host "[OCS Answer] 正在安装工作区依赖..." -ForegroundColor Cyan
  pnpm install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$env:HOST = $ListenHost
$env:PORT = "$Port"

if ($Dev) {
  Write-Host "[OCS Answer] 开发模式启动中 (API: http://${ListenHost}:${Port})..." -ForegroundColor Cyan
  pnpm dev
  exit $LASTEXITCODE
}

$needBuild = $Rebuild -or (-not (Test-Path "packages/server/dist/index.js")) -or ((Test-Path "packages/web/package.json") -and (-not (Test-Path "packages/web/dist/index.html")))
if ($needBuild) {
  Write-Host "[OCS Answer] 正在构建项目..." -ForegroundColor Cyan
  pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "[OCS Answer] 正在启动单进程生产服务 -> http://${ListenHost}:${Port}" -ForegroundColor Green
node packages/server/dist/index.js
