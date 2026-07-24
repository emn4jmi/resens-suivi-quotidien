# Sync GitHub owner/repo into package.json + config.defaults.json
# Usage: .\set-github-repo.ps1 -Owner YOUR_USER -Repo resens-suivi-quotidien

param(
  [Parameter(Mandatory = $true)][string]$Owner,
  [string]$Repo = 'resens-suivi-quotidien'
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot

node -e @"
const fs = require('fs');
const path = require('path');
const owner = process.argv[1];
const repo = process.argv[2];
const root = process.argv[3];
const pkgPath = path.join(root, 'package.json');
const cfgPath = path.join(root, 'config.defaults.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.build = pkg.build || {};
pkg.build.publish = [{ provider: 'github', owner, repo }];
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
cfg.github = { owner, repo };
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
console.log('Set GitHub publish target to ' + owner + '/' + repo);
"@ $Owner $Repo $Root
