#Requires -RunAsAdministrator
$ErrorActionPreference = 'Continue'
$ServiceName = 'resenstimetracker.exe'
$Port = 3000
$Log = Join-Path $PSScriptRoot 'ensure-service.log'

function Log([string]$msg) {
  $line = "$(Get-Date -Format o)  $msg"
  Add-Content -Path $Log -Value $line
  Write-Host $line
}

Log "=== RESENS service ensure start ==="

Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object {
    $_.Name -eq 'node.exe' -and
    $_.CommandLine -match 'server\.js' -and
    $_.CommandLine -notmatch 'node-windows|wrapper\.js'
  } |
  ForEach-Object {
    Log "Stopping conflicting node PID $($_.ProcessId)"
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }

Start-Sleep -Seconds 2

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
  Log "Service '$ServiceName' not installed. Run: npm run service:install"
  exit 1
}

& sc.exe config $ServiceName start= delayed-auto
Log "sc config start exit=$LASTEXITCODE"
& sc.exe config $ServiceName depend= MSSQL`$SQLEXPRESS
Log "sc config depend exit=$LASTEXITCODE"
& sc.exe failure $ServiceName reset= 86400 actions= restart/30000/restart/60000/restart/120000
Log "sc failure exit=$LASTEXITCODE"
& sc.exe failureflag $ServiceName 1
Log "sc failureflag exit=$LASTEXITCODE"

$ruleName = 'RESENS Suivi Quotidien API'
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port | Out-Null
  Log "Firewall rule created for TCP $Port"
} else {
  Log "Firewall rule already present"
}

try {
  Start-Service -Name $ServiceName -ErrorAction Stop
  Log "Start-Service OK"
} catch {
  Log "Start-Service error: $($_.Exception.Message)"
  & sc.exe start $ServiceName
  Log "sc start exit=$LASTEXITCODE"
}

Start-Sleep -Seconds 4
$svc.Refresh()
Log "Service status=$($svc.Status)"

try {
  $health = Invoke-RestMethod -Uri "http://localhost:$Port/api/health" -TimeoutSec 8
  Log "Health OK $($health | ConvertTo-Json -Compress)"
  exit 0
} catch {
  Log "Health failed: $($_.Exception.Message)"
  if (Test-Path (Join-Path $PSScriptRoot 'daemon\resenstimetracker.err.log')) {
    Log "--- err.log tail ---"
    Get-Content (Join-Path $PSScriptRoot 'daemon\resenstimetracker.err.log') -Tail 30 | ForEach-Object { Log $_ }
  }
  exit 1
}
