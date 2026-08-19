$ErrorActionPreference = "Stop"
$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("dsh-gpt-compat-win-" + [guid]::NewGuid().ToString("N"))

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

try {
  $NpmRoot = Join-Path $TempRoot "npm"
  $DshRoot = Join-Path $NpmRoot "node_modules\@deepseek-ai\dsh"
  $Packages = Join-Path $DshRoot "node_modules\@deepseek-ai"
  $DshHome = Join-Path $TempRoot "home"
  $PackBash = Join-Path $TempRoot "bash"
  $PackFs = Join-Path $TempRoot "fs"
  New-Item -ItemType Directory -Force -Path $Packages, $PackBash, $PackFs | Out-Null

  $BashArchive = (& npm.cmd pack "@deepseek-ai/dsh-tool-bash@0.1.0-rc.8" --pack-destination $PackBash | Select-Object -Last 1)
  if ($LASTEXITCODE -ne 0) { throw "npm pack bash failed" }
  $FsArchive = (& npm.cmd pack "@deepseek-ai/dsh-tool-fs@0.1.0-rc.8" --pack-destination $PackFs | Select-Object -Last 1)
  if ($LASTEXITCODE -ne 0) { throw "npm pack fs failed" }
  & tar -xzf (Join-Path $PackBash $BashArchive) -C $PackBash
  if ($LASTEXITCODE -ne 0) { throw "extract bash failed" }
  & tar -xzf (Join-Path $PackFs $FsArchive) -C $PackFs
  if ($LASTEXITCODE -ne 0) { throw "extract fs failed" }

  Copy-Item -Recurse (Join-Path $PackBash "package") (Join-Path $Packages "dsh-tool-bash")
  Copy-Item -Recurse (Join-Path $PackFs "package") (Join-Path $Packages "dsh-tool-fs")
  New-Item -ItemType Directory -Force -Path $DshRoot | Out-Null
  [System.IO.File]::WriteAllText(
    (Join-Path $DshRoot "package.json"),
    "{`"name`":`"@deepseek-ai/dsh`",`"version`":`"0.1.0-rc.8`"}`n"
  )
  $DshBin = Join-Path $NpmRoot "dsh.cmd"
  [System.IO.File]::WriteAllText($DshBin, "@echo off`r`n")

  $BashTarget = Join-Path $Packages "dsh-tool-bash\lib\index.js"
  $FsTarget = Join-Path $Packages "dsh-tool-fs\lib\index.js"
  $BashBefore = (Get-FileHash -Algorithm SHA256 $BashTarget).Hash
  $FsBefore = (Get-FileHash -Algorithm SHA256 $FsTarget).Hash

  & (Join-Path $PSScriptRoot "..\install.ps1") -DshHome $DshHome -DshBin $DshBin
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $Installed = Join-Path $DshHome "plugins\dsh-gpt-compat"
  & (Join-Path $Installed "install.ps1") -DshHome $DshHome -DshBin $DshBin
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Assert-True (Test-Path (Join-Path $Installed "install.json")) "install record missing"
  Assert-True ((Get-Content -Raw $BashTarget).Contains("const isSameLevel = standingPolicy")) "bash patch missing"
  Assert-True ((Get-Content -Raw $FsTarget).Contains("args.sandbox_permissions === standingPolicy.mode) return standingPolicy")) "fs patch missing"

  & node (Join-Path $Installed "uninstall.mjs")
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Assert-True (-not (Test-Path $Installed)) "installed directory was not removed"
  Assert-True ((Get-FileHash -Algorithm SHA256 $BashTarget).Hash -eq $BashBefore) "bash restore mismatch"
  Assert-True ((Get-FileHash -Algorithm SHA256 $FsTarget).Hash -eq $FsBefore) "fs restore mismatch"

  Write-Host "PowerShell install lifecycle: OK"
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempRoot
}
