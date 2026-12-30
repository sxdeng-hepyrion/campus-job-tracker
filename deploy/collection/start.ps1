# Start WeRSS and wait until its admin UI is reachable. Requires Docker Desktop.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$compose = Join-Path $root 'deploy\collection\compose.yaml'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Error 'docker not found. Install and start Docker Desktop, then rerun this script.'
  exit 1
}
Push-Location $root
try {
  docker compose -f $compose up -d
  if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed; inspect the output above.' }
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    try {
      Invoke-WebRequest 'http://127.0.0.1:8001/' -UseBasicParsing -TimeoutSec 2 | Out-Null
      $ready = $true; break
    } catch { Start-Sleep -Seconds 2 }
  }
  if (-not $ready) {
    docker compose -f $compose logs --tail 60
    throw 'WeRSS did not become ready within 60 seconds; inspect the container logs above.'
  }
  Write-Host 'WeRSS is ready: http://127.0.0.1:8001'
  Write-Host 'Next: log in, scan the WeChat QR code, subscribe to target accounts, create AK/SK, and put them in .env.'
  Start-Process 'http://127.0.0.1:8001'
} finally {
  Pop-Location
}
