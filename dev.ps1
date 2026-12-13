<#
.SYNOPSIS
  Gets a development machine ready: run it from the repository root.

.DESCRIPTION
  1. Installs packages in ingest, api and web when node_modules is missing (or always, with -Install).
  2. Applies any database migrations not yet applied (ingest: npm run db:migrate:env). Fails if that fails.

  It does not start anything. In VS Code, run the task "IntelliDoc: start all" (Terminal > Run Task): it runs this script, then starts the watcher, API and web app,
  each in its own terminal (see .vscode\tasks.json).

  The database comes from INTELLIDOC_DB in ingest\.env, as when you run the migration by hand. Migrations need an account that may change the schema (an owner).
  If the services' own login is not one, pass -MigrateDb with an owner connection string, or set INTELLIDOC_DB in this terminal first.

.EXAMPLE
  .\dev.ps1                  # install what is missing, then migrate
  .\dev.ps1 -Install         # npm install everywhere first
  .\dev.ps1 -SkipMigrate     # install only
  .\dev.ps1 -MigrateDb "Server=...;Database=...;User Id=owner;Password=...;Encrypt=true;TrustServerCertificate=true"
#>
[CmdletBinding()]
param(
  [switch]$Install,
  [switch]$SkipMigrate,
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

Write-Host "`nReady." -ForegroundColor Green
