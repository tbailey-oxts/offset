<#
.SYNOPSIS
  Copy the newest OXTS export (mobile*.zip) from the phone over adb and unzip it.

.DESCRIPTION
  The Offset Android app saves exports to Download/Offset on the phone. Android names a
  repeated export "mobile (1).zip", "mobile (2).zip"..., so this takes the newest one.
  The files are unzipped as mobile.gap, mobile.att, ... into the destination folder.

  Uses adb from PATH, or the adb.exe that comes inside the scrcpy zip: it looks next to this
  script, in any scrcpy* folder next to it, and in any scrcpy* folder in Downloads. Or pass -Adb.

.EXAMPLE
  .\pull-oxts.ps1
  .\pull-oxts.ps1 -Dest C:\Demo\mobile -Connect 192.168.1.50:41234
  .\pull-oxts.ps1 -Adb C:\Tools\scrcpy-win64-v5.0.1\adb.exe
#>
param(
  [string]$Dest = (Join-Path (Get-Location) 'mobile'),   # folder to unzip into
  [string]$Connect = '',                                  # optional ip:port for 'adb connect'
  [string]$Adb = ''                                       # optional full path to adb.exe
)
$ErrorActionPreference = 'Stop'

function Find-Adb {
  if ($Adb) { if (Test-Path $Adb) { return (Resolve-Path $Adb).Path }; throw "No adb.exe at $Adb" }
  $onPath = Get-Command adb -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  $here = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
  $downloads = Join-Path $env:USERPROFILE 'Downloads'
  $candidates = @(Join-Path $here 'adb.exe')
  foreach ($root in @($here, $downloads)) {
    if (Test-Path $root) {
      # scrcpy unzips to scrcpy-win64-vX.Y.Z\ (sometimes one folder deeper)
      Get-ChildItem $root -Directory -Filter 'scrcpy*' -ErrorAction SilentlyContinue | ForEach-Object {
        $candidates += Join-Path $_.FullName 'adb.exe'
        Get-ChildItem $_.FullName -Directory -ErrorAction SilentlyContinue | ForEach-Object { $candidates += Join-Path $_.FullName 'adb.exe' }
      }
    }
  }
  $found = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($found) { return $found }
  throw "adb.exe not found. Unzip scrcpy-win64-*.zip next to this script (or in Downloads), or pass -Adb <path to adb.exe>. A .zip that is not unzipped won't work."
}
$adbExe = Find-Adb
Write-Host "Using $adbExe"
if ($Connect) { & $adbExe connect $Connect | Write-Host }

$devices = @(& $adbExe devices | Select-Object -Skip 1 | Where-Object { $_ -match '\tdevice$' })
if ($devices.Count -eq 0) { throw "No phone connected. On the phone: Developer options > Wireless debugging. Then run: & '$adbExe' pair <ip:pairing-port>  and  & '$adbExe' connect <ip:port>  (or add -Connect <ip:port> here)." }
if ($devices.Count -gt 1) { throw "More than one device connected; disconnect the others (adb disconnect)." }

$remote = (& $adbExe shell "ls -t /sdcard/Download/Offset/mobile*.zip 2>/dev/null" | Select-Object -First 1)
if (-not $remote) { throw "No mobile.zip on the phone yet. Finish a Guided setup run (it saves automatically), or in Advanced: Session > Export OXTS config > Download mobile.zip." }
$remote = $remote.Trim()

$zip = Join-Path ([IO.Path]::GetTempPath()) 'offset-mobile.zip'
& $adbExe pull "$remote" "$zip" | Write-Host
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
