# Publish RESENS Suivi Quotidien to GitHub Releases (enables auto-update).
# Prerequisites:
#   1. Public GitHub repo emn4jmi/resens-suivi-quotidien
#   2. Classic PAT with `repo` scope
#   3. Network that can reach GitHub (or Fortinet TLS bypass below)
#
# Usage:
#   $env:GH_TOKEN = "ghp_xxxxxxxx"
#   cd desktop
#   .\publish-release.ps1
#
# If Fortinet SSL inspection breaks publish:
#   $env:NODE_TLS_REJECT_UNAUTHORIZED = "0"
#   .\publish-release.ps1

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
Set-Location $Root

$pkg = Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$owner = $pkg.build.publish[0].owner
$repo = $pkg.build.publish[0].repo
$version = $pkg.version

if (-not $env:GH_TOKEN) {
  Write-Host "Set GH_TOKEN first:" -ForegroundColor Yellow
  Write-Host '  $env:GH_TOKEN = "ghp_your_token"'
  exit 1
}

if ($owner -eq 'YOUR_GITHUB_ORG_OR_USER' -or [string]::IsNullOrWhiteSpace($owner)) {
  Write-Host "Edit package.json build.publish.owner to your GitHub username/org." -ForegroundColor Red
  exit 1
}

Write-Host "Publishing v$version to github.com/$owner/$repo ..." -ForegroundColor Cyan
npm run publish
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "Publish FAILED (exit $LASTEXITCODE). Release was NOT created." -ForegroundColor Red
  Write-Host "Common cause here: Fortinet SSL (self-signed certificate)." -ForegroundColor Yellow
  Write-Host "Try:" -ForegroundColor Yellow
  Write-Host '  $env:NODE_TLS_REJECT_UNAUTHORIZED = "0"'
  Write-Host "  .\publish-release.ps1"
  Write-Host "Or create the release manually in the browser and upload files from dist\."
  exit $LASTEXITCODE
}

Write-Host ""
Write-Host "Done. Release should appear at:" -ForegroundColor Green
Write-Host "  https://github.com/$owner/$repo/releases/tag/v$version"
Write-Host "Installed apps will pick up newer versions on launch / tray check."
