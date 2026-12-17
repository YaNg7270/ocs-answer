@echo off
chcp 65001 >nul
setlocal

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [OCS Answer] 未检测到 Node.js，请先安装 Node.js 24+。
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo [OCS Answer] 未检测到 pnpm，请先安装 pnpm（npm install -g pnpm）。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [OCS Answer] 首次启动，正在安装依赖...
  call pnpm install
  if errorlevel 1 (
    echo [OCS Answer] 依赖安装失败。
    pause
    exit /b 1
  )
)

if not exist "packages\server\dist\index.js" (
  echo [OCS Answer] 正在构建服务端与控制台...
  call pnpm build
  if errorlevel 1 (
    echo [OCS Answer] 构建失败。
    pause
    exit /b 1
  )
)

if not exist "packages\web\dist\index.html" (
  if exist "packages\web\package.json" (
    echo [OCS Answer] 正在构建前端控制台...
    call pnpm build
    if errorlevel 1 (
      echo [OCS Answer] 前端构建失败。
      pause
      exit /b 1
    )
  )
)

if "%PORT%"=="" set PORT=3721
echo [OCS Answer] 正在启动本地服务: http://127.0.0.1:%PORT%
node packages\server\dist\index.js
endlocal
