# MonaLauncher Web Edition - One-command WS<->TCP custom proxy launcher (Windows PowerShell)
# Usage:
#   irm https://monalauncher-web.lolipop-now.app/proxy.ps1 | iex
#   & ([scriptblock]::Create((irm https://monalauncher-web.lolipop-now.app/proxy.ps1))) --tunnel
#   & ([scriptblock]::Create((irm https://monalauncher-web.lolipop-now.app/proxy.ps1))) --token <secret>

function Invoke-MonaLauncherProxy {
  param(
    [string[]]$ProxyArgs = @()
  )

  $ErrorActionPreference = 'Stop'

  $baseUrl = if ($env:MONA_PROXY_BASE_URL) { $env:MONA_PROXY_BASE_URL } else { 'https://monalauncher-web.lolipop-now.app' }
  $baseUrl = $baseUrl.TrimEnd('/')
  $proxyUrl = "$baseUrl/ws-tcp-proxy.mjs"

  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Host ''
    Write-Host '[MonaLauncher Proxy] Error: Node.js 18+ is required, but "node" was not found.' -ForegroundColor Red
    Write-Host '  Install via winget:  winget install OpenJS.NodeJS.LTS'
    Write-Host '  Or download from:    https://nodejs.org/'
    Write-Host ''
    return
  }

  $nodeMajor = 0
  try {
    $nodeMajor = [int]((& $nodeCmd.Source -p "parseInt(process.versions.node.split('.')[0], 10)") | Select-Object -First 1)
  } catch {
    $nodeMajor = 0
  }

  if ($nodeMajor -lt 18) {
    $nodeVer = & $nodeCmd.Source -v 2>$null
    Write-Host ''
    Write-Host "[MonaLauncher Proxy] Error: Node.js 18+ is required (found $nodeVer)." -ForegroundColor Red
    Write-Host '  Update Node.js at https://nodejs.org/'
    Write-Host ''
    return
  }

  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
  } catch {
    # Ignore on PowerShell 7+ / platforms where SecurityProtocol is managed automatically
  }

  $cacheRoot = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [IO.Path]::GetTempPath() }
  $cacheDir = Join-Path $cacheRoot 'monalauncher-proxy'
  New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null

  $proxyFile = Join-Path $cacheDir 'ws-tcp-proxy.mjs'
  $tmpFile = "$proxyFile.tmp.$PID"

  try {
    $iwrParams = @{
      Uri     = $proxyUrl
      OutFile = $tmpFile
    }
    if ($PSVersionTable.PSVersion.Major -lt 6) {
      $iwrParams['UseBasicParsing'] = $true
    }
    Invoke-WebRequest @iwrParams
    Move-Item -Path $tmpFile -Destination $proxyFile -Force
  } catch {
    if (Test-Path $tmpFile) {
      Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
    }
    Write-Host "[MonaLauncher Proxy] Failed to download ${proxyUrl}: $($_.Exception.Message)" -ForegroundColor Red
    return
  }

  $prevAppUrl = $env:MINEWEB_APP_URL
  $setAppUrl = [string]::IsNullOrEmpty($prevAppUrl)
  try {
    if ($setAppUrl) {
      $env:MINEWEB_APP_URL = $baseUrl
    }
    & $nodeCmd.Source $proxyFile @ProxyArgs
  } finally {
    if ($setAppUrl) {
      Remove-Item Env:MINEWEB_APP_URL -ErrorAction SilentlyContinue
    }
  }
}

Invoke-MonaLauncherProxy -ProxyArgs $args
