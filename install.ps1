param(
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }),
  [string]$DshBin = $env:DSH_BIN
)

$ErrorActionPreference = "Stop"
if (-not $DshBin) {
  $command = Get-Command dsh -ErrorAction SilentlyContinue
  if ($command) { $DshBin = $command.Source }
}
if (-not $DshBin -or -not (Test-Path $DshBin)) {
  throw "找不到 dsh。请传入：.\install.ps1 -DshHome <path> -DshBin <path-to-dsh>"
}

$DshBin = (Resolve-Path $DshBin).Path
New-Item -ItemType Directory -Force -Path $DshHome | Out-Null
$DshHome = (Resolve-Path $DshHome).Path
$Source = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$Destination = Join-Path $DshHome "plugins\dsh-gpt-compat"
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$Destination = (Resolve-Path $Destination).Path

if ($Source -ne $Destination) {
  $Files = @(
    "package.json", "cli.mjs", "install.sh", "install.ps1",
    "uninstall.mjs", "README.md", "LICENSE"
  )
  foreach ($File in $Files) {
    Copy-Item -Force (Join-Path $Source $File) (Join-Path $Destination $File)
  }
}

Write-Host "==> 安装目录：$Destination"
$ResultText = (& node (Join-Path $Destination "cli.mjs") apply --home $DshHome --bin $DshBin --json | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host $ResultText
$Result = $ResultText | ConvertFrom-Json
$Record = @{
  version = 1
  dshHome = $DshHome
  dshBin = $DshBin
  root = $Result.root
} | ConvertTo-Json
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $Destination "install.json"), $Record + "`n", $Utf8NoBom)
Write-Host "==> 已记录目标 DSH：$($Result.root)"
Write-Host "==> 补丁已处理。本脚本没有重启 DSH。请在方便时自行重启以加载修改。"
