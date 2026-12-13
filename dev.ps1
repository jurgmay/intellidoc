<#
.SYNOPSIS
  Brings a development machine up to date and starts everything: run it from the repository root.

.DESCRIPTION
  1. Installs packages in ingest, api and web when node_modules is missing (or always, with -Install).
  2. Applies any database migrations not yet applied (ingest: npm run db:migrate:env). Stops here if that fails.
  3. Starts the folder watcher, the API and the web app, each in its own PowerShell window.

  The database comes from INTELLIDOC_DB in ingest\.env (and api\.env for the API), as when you start them by hand.
  Migrations need an account that may change the schema (an owner). If the services' own login is not one, pass -MigrateDb with an owner connection string,
  or set INTELLIDOC_DB in this window first.

.EXAMPLE
  .\dev.ps1                   # migrate, then start the watcher, API and web app
  .\dev.ps1 -MigrateOnly      # just apply migrations
  .\dev.ps1 -NoWeb            # leave the web app out
  .\dev.ps1 -Install          # npm install everywhere first
  .\dev.ps1 -MigrateDb "Server=...;Database=...;User Id=owner;Password=...;Encrypt=true;TrustServerCertificate=true"
#>
[CmdletBinding()]
param(
  [switch]$Install,
  [switch]$SkipMigrate,
  [switch]$MigrateOnly,
  [switch]$NoWatcher,
  [switch]$NoApi,
  [switch]$NoWeb,
  [string]$MigrateDb
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

function Step([string]$text) { Write-Host "`n=== $text" -ForegroundColor Cyan }
function Run([string]$dir, [string]$what) {
  Push-Location (Join-Path $root $dir)
  try {
    & cmd /c "npm $what"
    if ($LASTEXITCODE -ne 0) { throw "npm $what failed in $dir (exit code $LASTEXITCODE)" }
  } finally { Pop-Location }
}

foreach ($dir in 'ingest', 'api', 'web') {
  if ($Install -or -not (Test-Path (Join-Path $root "$dir\node_modules"))) { Step "Installing packages in $dir"; Run $dir 'install' }
}

if (-not $SkipMigrate) {
  Step 'Applying database migrations'
  $saved = $env:INTELLIDOC_DB
  try {
    if ($MigrateDb) { $env:INTELLIDOC_DB = $MigrateDb }
    Run 'ingest' 'run db:migrate:env'
  } finally { $env:INTELLIDOC_DB = $saved }
}
if ($MigrateOnly) { Write-Host "`nDone." -ForegroundColor Green; return }

function Launch([string]$title, [string]$dir, [string]$npmArgs) {
  $path = Join-Path $root $dir
  $cmd = "`$host.UI.RawUI.WindowTitle = '$title'; Set-Location '$path'; npm $npmArgs"
  Start-Process powershell -ArgumentList '-NoExit', '-Command', $cmd | Out-Null
  Write-Host "Started $title"
}
Step 'Starting'
if (-not $NoWatcher) { Launch 'IntelliDoc watcher' 'ingest' 'run watch:env' }
if (-not $NoApi)     { Launch 'IntelliDoc API' 'api' 'run dev' }
if (-not $NoWeb)     { Launch 'IntelliDoc web' 'web' 'run dev' }
Write-Host "`nEach one is running in its own window; close a window to stop it." -ForegroundColor Green
