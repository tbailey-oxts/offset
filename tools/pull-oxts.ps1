<#
.SYNOPSIS
  Watch the phone for new OXTS exports (mobile*.zip) over adb, and turn each one into a ready
  NAVconfig folder: the mobile.* files plus a mobile.cfg patched with the new values.

.DESCRIPTION
  The Offset Android app saves exports to Download/Offset on the phone (a repeated export becomes
  "mobile (1).zip", ...). This script polls the phone; each time a new zip appears it:
    1. copies it to the PC and unzips it into a new folder  <Dest>\yyyy-MM-dd_HHmmss
    2. copies the template mobile.cfg (next to this script) into that folder
    3. patches the -blength line (antenna separation) with the value the app measured.
  The separation is recovered from mobile.ata: its pitch accuracy is asin(0.1 m / separation).
  The accuracy part of -blength is kept from the template. Single-antenna exports (no mobile.att)
  leave mobile.cfg unchanged.

  adb: from PATH, or the adb.exe inside an unzipped scrcpy folder (next to this script or in
  Downloads), or -Adb <path>.

  Stop watching with Ctrl+C.

.EXAMPLE
  .\pull-oxts.ps1                         # watch; existing zips on the phone are ignored
  .\pull-oxts.ps1 -Once                   # just import the newest zip now, then exit
  .\pull-oxts.ps1 -Connect 192.168.1.50:41234 -Dest C:\Demo\runs
#>
param(
  [string]$Dest = '',              # parent folder for the timestamped run folders (default: runs\ next to this script)
  [string]$Template = '',          # template cfg (default: mobile.cfg next to this script)
  [string]$Connect = '',           # optional ip:port for 'adb connect' (also used to reconnect)
  [string]$Adb = '',               # optional full path to adb.exe
  [switch]$Once,                   # import the newest zip once and exit
  [double]$IntervalS = 2           # how often to check the phone
)
$ErrorActionPreference = 'Stop'
$Here = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$Inv = [Globalization.CultureInfo]::InvariantCulture
$PhoneDir = '/sdcard/Download/Offset'

function Find-Adb {
  if ($Adb) { if (Test-Path $Adb) { return (Resolve-Path $Adb).Path }; throw "No adb.exe at $Adb" }
  $onPath = Get-Command adb -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  $downloads = Join-Path $env:USERPROFILE 'Downloads'
  $candidates = @(Join-Path $Here 'adb.exe')
  foreach ($root in @($Here, $downloads)) {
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

# Separation (m) from mobile.ata's pitch accuracy, asin(0.1 / sep) in degrees; $null when not dual antenna.
function Get-Separation([string]$Folder) {
  $ata = Join-Path $Folder 'mobile.ata'
  if (-not (Test-Path (Join-Path $Folder 'mobile.att')) -or -not (Test-Path $ata)) { return $null }
  $lines = @(Get-Content $ata | Where-Object { $_.Trim() })
  if ($lines.Count -lt 2) { return $null }
  $deg = [double]::Parse($lines[1].Trim(), $Inv)
  if ($deg -le 0 -or $deg -ge 90) { return $null }
  return 0.1 / [math]::Sin($deg * [math]::PI / 180)
}

# Copy the template into the run folder and set -blength<sep>_<acc> (acc kept from the template).
function Write-Cfg([string]$Folder, [string]$TemplatePath) {
  $out = Join-Path $Folder 'mobile.cfg'
  Copy-Item $TemplatePath $out -Force
  $sep = Get-Separation $Folder
  if ($null -eq $sep) { return 'single antenna: mobile.cfg copied unchanged' }
  $text = [IO.File]::ReadAllText($out)
  $nl = if ($text -match "`r`n") { "`r`n" } else { "`n" }
  $sepTxt = [math]::Round($sep, 3).ToString($Inv)
  $m = [regex]::Match($text, '(?m)^-blength([0-9.]+)_([0-9.]+)')
  if ($m.Success) {
    # Only the separation changes; the accuracy and the line ending stay as in the template.
    $text = $text.Substring(0, $m.Index) + "-blength${sepTxt}_$($m.Groups[2].Value)" + $text.Substring($m.Index + $m.Length)
    $msg = "-blength set to $sepTxt m (template had $($m.Groups[1].Value))"
  } else {
    if (-not $text.EndsWith($nl)) { $text += $nl }
    $text += "-blength${sepTxt}_0.05$nl"
    $msg = "-blength${sepTxt}_0.05 added (template had no -blength line)"
  }
  [IO.File]::WriteAllText($out, $text, (New-Object Text.UTF8Encoding($false)))
  return $msg
}

# Newest mobile*.zip on the phone: @{ Path; Stamp } or $null.
function Get-NewestOnPhone([string]$AdbExe) {
  $ErrorActionPreference = 'Continue'   # adb errors on stderr must not stop the watcher
  $lines = @(& $AdbExe shell "stat -c %Y:%n $PhoneDir/mobile*.zip 2>/dev/null" 2>$null)
  $best = $null
  foreach ($l in $lines) {
    if ($l -match '^(\d+):(.+\.zip)\s*$') {
      $s = [long]$Matches[1]
      if (-not $best -or $s -gt $best.Stamp) { $best = @{ Stamp = $s; Path = $Matches[2] } }
    }
  }
  return $best
}

function Test-Phone([string]$AdbExe) {
  $ErrorActionPreference = 'Continue'
  $state = (& $AdbExe get-state 2>$null | Out-String).Trim()
  return $state -eq 'device'
}

function Import-Zip([string]$AdbExe, $Item, [string]$RunsRoot, [string]$TemplatePath) {
  $folder = Join-Path $RunsRoot (Get-Date -Format 'yyyy-MM-dd_HHmmss')
  New-Item -ItemType Directory -Force $folder | Out-Null
  $zip = Join-Path $folder 'mobile.zip'
  $ErrorActionPreference = 'Continue'
  & $AdbExe pull "$($Item.Path)" "$zip" 2>&1 | Out-Null
  $ErrorActionPreference = 'Stop'
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $zip)) { throw "adb pull failed for $($Item.Path)" }
  Expand-Archive $zip -DestinationPath $folder -Force
  Remove-Item $zip -Force
  $cfgMsg = Write-Cfg $folder $TemplatePath
  Write-Host ""
  Write-Host ("[{0}] New export {1}" -f (Get-Date -Format 'HH:mm:ss'), $Item.Path) -ForegroundColor Green
  Write-Host "  -> $folder"
  Get-ChildItem $folder -Filter 'mobile.*' | Where-Object { $_.Extension -ne '.cfg' } | ForEach-Object {
    Write-Host ("  {0,-12} {1}" -f $_.Name, ((Get-Content $_.FullName) -join ', '))
  }
  Write-Host "  mobile.cfg   $cfgMsg"
}

# ------------------------------------------------------------------ main (skipped when dot-sourced for tests)
if ($MyInvocation.InvocationName -ne '.') {
  if (-not $Dest) { $Dest = Join-Path $Here 'runs' }
  if (-not $Template) { $Template = Join-Path $Here 'mobile.cfg' }
  if (-not (Test-Path $Template)) { throw "Template not found: $Template. Put the example mobile.cfg next to this script, or pass -Template <path>." }
  $adbExe = Find-Adb
  Write-Host "Using $adbExe"
  Write-Host "Template  $Template"
  Write-Host "Runs go to $Dest"
  if ($Connect) { & $adbExe connect $Connect | Write-Host }
  if (-not (Test-Phone $adbExe)) {
    throw "No phone connected. On the phone: Developer options > Wireless debugging. Then run: & '$adbExe' pair <ip:pairing-port>  and  & '$adbExe' connect <ip:port>  (or add -Connect <ip:port> here)."
  }
  New-Item -ItemType Directory -Force $Dest | Out-Null

  if ($Once) {
    $item = Get-NewestOnPhone $adbExe
    if (-not $item) { throw "No mobile.zip on the phone yet. Finish a Guided setup run (it saves automatically), or in Advanced: Session > Export OXTS config > Download mobile.zip." }
    Import-Zip $adbExe $item $Dest $Template
    return
  }

  $seen = Get-NewestOnPhone $adbExe   # what is already on the phone doesn't count as new
  $lastStamp = if ($seen) { $seen.Stamp } else { 0 }
  Write-Host "`nWatching the phone for new exports (Ctrl+C to stop)..." -ForegroundColor Cyan
  $offline = $false; $lastTry = [datetime]::MinValue
  while ($true) {
    Start-Sleep -Milliseconds ([int]($IntervalS * 1000))
    if (-not (Test-Phone $adbExe)) {
      if (-not $offline) { Write-Host "Phone disconnected - waiting for it..." -ForegroundColor Yellow; $offline = $true }
      if ($Connect -and ((Get-Date) - $lastTry).TotalSeconds -ge 10) {
        $ErrorActionPreference = 'Continue'; & $adbExe connect $Connect 2>&1 | Out-Null; $ErrorActionPreference = 'Stop'; $lastTry = Get-Date
      }
      continue
    }
    if ($offline) { Write-Host "Phone connected again." -ForegroundColor Cyan; $offline = $false }
    $item = Get-NewestOnPhone $adbExe
    if ($item -and $item.Stamp -gt $lastStamp) {
      Start-Sleep -Milliseconds 500   # let the app finish writing
      try { Import-Zip $adbExe $item $Dest $Template; $lastStamp = $item.Stamp }
      catch { Write-Host "  Import failed: $($_.Exception.Message) - will retry." -ForegroundColor Red }
    }
  }
}
