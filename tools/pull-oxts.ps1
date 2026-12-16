<#
.SYNOPSIS
  Copy the newest OXTS export (mobile*.zip) from the phone over adb and unzip it.

.DESCRIPTION
  The Offset Android app saves exports to Download/Offset on the phone. Android names a
  repeated export "mobile (1).zip", "mobile (2).zip"..., so this takes the newest one.
  The files are unzipped as mobile.gap, mobile.att, ... into the destination folder.

.EXAMPLE
  .\tools\pull-oxts.ps1
  .\tools\pull-oxts.ps1 -Dest C:\Demo\mobile -Connect 192.168.1.50:41234
#>
param(
  [string]$Dest = (Join-Path (Get-Location) 'mobile'),   # folder to unzip into
  [string]$Connect = ''                                   # optional ip:port for 'adb connect'
)
$ErrorActionPreference = 'Stop'

if (-not (Get-Command adb -ErrorAction SilentlyContinue)) {
  throw "adb not found. Install it with: winget install Google.PlatformTools (then open a new terminal)."
}
if ($Connect) { adb connect $Connect | Write-Host }

$devices = @(adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\tdevice$' })
if ($devices.Count -eq 0) { throw "No phone connected. Pair/connect with 'adb pair' and 'adb connect' first." }
if ($devices.Count -gt 1) { throw "More than one device connected; disconnect the others (adb disconnect)." }

$remote = (adb shell "ls -t /sdcard/Download/Offset/mobile*.zip 2>/dev/null" | Select-Object -First 1)
if (-not $remote) { throw "No mobile.zip on the phone. In Offset: Session > Export OXTS config > Download mobile.zip." }
$remote = $remote.Trim()

$zip = Join-Path ([IO.Path]::GetTempPath()) 'offset-mobile.zip'
adb pull "$remote" "$zip" | Write-Host
if ($LASTEXITCODE -ne 0) { throw "adb pull failed." }

New-Item -ItemType Directory -Force $Dest | Out-Null
Get-ChildItem $Dest -Filter 'mobile.*' | Remove-Item -Force   # don't leave stale axle files behind
Expand-Archive $zip -DestinationPath $Dest -Force
Remove-Item $zip -Force

Write-Host "`nFrom $remote -> $Dest"
Get-ChildItem $Dest -Filter 'mobile.*' | ForEach-Object {
  $vals = (Get-Content $_.FullName) -join ', '
  Write-Host ("  {0,-12} {1}" -f $_.Name, $vals)
}
