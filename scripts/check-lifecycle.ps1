# Real NSIS lifecycle qualification. ONLY on a disposable hosted Windows CI runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable GitHub-hosted Windows runner required' }
$root = Join-Path $env:RUNNER_TEMP 'OMM Lifecycle QA'
$dest = Join-Path $root 'One More Move'
$artifact = (Get-ChildItem dist/desktop -Filter '*.exe' -File)
if (@($artifact).Count -ne 1) { throw 'Expected exactly one installer' }
$installer = $artifact.FullName
# Use the actual NSIS worker for exit-code tests: its bootstrap process can
# return success before the copied temporary uninstaller finishes.
$evidence = Join-Path (Join-Path (Get-Location) 'dist/release-isolation') 'lifecycle.log'
New-Item -ItemType Directory -Force (Split-Path $evidence) | Out-Null
function Log([string]$message) {
  $line = "$(Get-Date -Format o) $message"
  Add-Content -LiteralPath $evidence -Value $line
  Write-Host $line
}
function Invoke-Bounded([string]$binary, [string]$arguments, [string]$label) {
  Log "START $label"
  $p = Start-Process -FilePath $binary -ArgumentList $arguments -PassThru
  if (!$p.WaitForExit(90000)) {
    Log "TIMEOUT $label PID=$($p.Id)"
    # Collect only the disposable test process tree and target state.
    try {
      $processes = @(Get-CimInstance Win32_Process)
      $ids = @([uint32]$p.Id)
      do {
        $previous = $ids.Count
        $ids = @($ids + @($processes | Where-Object { $_.ParentProcessId -in $ids } | ForEach-Object ProcessId) | Select-Object -Unique)
      } while ($ids.Count -gt $previous)
      foreach ($proc in ($processes | Where-Object { $_.ProcessId -in $ids })) {
        $window = Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
        Log ("PROCESS PID={0} PPID={1} Name={2} Window={3}" -f $proc.ProcessId, $proc.ParentProcessId, $proc.Name, $window.MainWindowTitle)
      }
      Log ("TARGET exists={0} executable={1} asar={2} uninstaller={3}" -f (Test-Path $dest), (Test-Path $exe), (Test-Path $asar), (Test-Path $uninstaller))
    } catch { Log "Timeout evidence unavailable: $($_.Exception.Message)" }
    # Disposable hosted runner only; terminate only this test process tree.
    & taskkill.exe /PID $p.Id /T /F | Out-Null
    throw "Lifecycle process timed out: $label"
  }
  $p.Refresh()
  Log "EXIT $label code=$($p.ExitCode)"
  return $p.ExitCode
}
function Invoke-Uninstall([string]$original, [string]$target, [string]$label) {
  $worker = Join-Path $root ("worker-" + [guid]::NewGuid().ToString() + ".exe")
  Copy-Item -LiteralPath $original -Destination $worker
  # NSIS _?= bypasses the bootstrap copy, must be last and unquoted.
  return (Invoke-Bounded $worker "/S /allusers _?=$target" $label)
}
$expected = (Get-FileHash dist/desktop/win-unpacked/resources/app.asar -Algorithm SHA256).Hash
$exe = Join-Path $dest 'One More Move.exe'
$asar = Join-Path $dest 'resources/app.asar'
$uninstaller = Join-Path $dest 'Uninstall One More Move.exe'
$hklm = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$hkcu = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
function Entries($hive) {
  @(Get-ItemProperty "$hive\*" -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'One More Move*' })
}
if ((Entries $hklm).Count -ne 0 -or (Entries $hkcu).Count -ne 0 -or (Test-Path $root)) { throw 'Runner is not clean' }
New-Item -ItemType Directory -Path $root | Out-Null
$data = Join-Path $env:APPDATA 'one-more-move'
if (Test-Path $data) { throw 'Unexpected preexisting game data' }
New-Item -ItemType Directory -Path $data | Out-Null
$sentinel = Join-Path $data 'lifecycle-sentinel.txt'
Set-Content -LiteralPath $sentinel -Value 'preserve-user-data' -NoNewline
function Assert-Data {
  if (!(Test-Path $sentinel) -or (Get-Content -LiteralPath $sentinel -Raw) -ne 'preserve-user-data') { throw 'User data was not preserved' }
}
function Install([string]$label = "install") {
  $exit = Invoke-Bounded $installer "/S /allusers /D=$dest" $label
  if ($exit -ne 0) { throw "Install exit $exit" }
  if (!(Test-Path $exe) -or !(Test-Path $uninstaller) -or !(Test-Path $asar)) { throw 'Missing installed payload' }
  if ((Get-FileHash $asar -Algorithm SHA256).Hash -ne $expected) { throw 'Installed ASAR differs from qualified source' }
  $machine = @(Entries $hklm)
  if ($machine.Count -ne 1 -or (Entries $hkcu).Count -ne 0) { throw 'Expected one machine registration and zero user registrations' }
  if ($machine[0].DisplayVersion -ne '2.0.1' -or $machine[0].UninstallString -ne ('"' + $uninstaller + '" /allusers')) { throw 'Incorrect version or uninstall target' }
  $key = 'HKLM:\Software\' + $machine[0].PSChildName
  if ((Get-ItemProperty -LiteralPath $key -Name InstallLocation).InstallLocation -ne $dest) { throw 'Incorrect registered installation directory' }
  Assert-Data
  Log "INSTALL PASS: $dest; ASAR $expected; one machine registration"
  return $key
}
function Uninstall {
  $exit = Invoke-Uninstall $uninstaller $dest 'uninstall'
  if ($exit -ne 0) { throw "Uninstall exit $exit" }
  if (Test-Path $dest) { throw 'Uninstaller left the installation directory behind' }
  if ((Entries $hklm).Count -ne 0 -or (Entries $hkcu).Count -ne 0) { throw 'Uninstaller left registration behind' }
  Assert-Data
  Log 'UNINSTALL PASS: files and registration gone; user data retained'
}
$key = Install
# Reinstall exercises the stock old-version update/uninstall path.
$key = Install 'reinstall'
Log 'REINSTALL PASS'
# A copy of an old uninstaller at a different directory must not redirect
# removal to the registered installation. This copied binary is test-only.
$staleDir = Join-Path $root 'Stale Copy'
New-Item -ItemType Directory -Path $staleDir | Out-Null
$staleExe = Join-Path $staleDir 'Uninstall One More Move.exe'
Copy-Item -LiteralPath $uninstaller -Destination $staleExe
$exit = Invoke-Uninstall $staleExe $staleDir 'stale uninstaller'
if ($exit -eq 0 -or !(Test-Path $exe) -or (Entries $hklm).Count -ne 1 -or (Get-FileHash $asar -Algorithm SHA256).Hash -ne $expected) { throw 'Stale copy redirected or falsely reported success' }
Log 'STALE UNINSTALLER PASS: different target refused'
# Simulate lost install-location metadata, not a real user's registry.
Remove-ItemProperty -LiteralPath $key -Name InstallLocation
try {
  $exit = Invoke-Uninstall $uninstaller $dest 'missing registration'
  if (!(Test-Path $exe) -or !(Test-Path $asar) -or (Entries $hklm).Count -ne 1) { throw 'Unregistered uninstall mutated the installed copy' }
  if ($exit -eq 0) { throw 'Unregistered uninstall reported success' }
  Log 'MISSING REGISTRATION PASS: nonzero exit; payload and uninstall registration retained'
} finally {
  New-ItemProperty -LiteralPath $key -Name InstallLocation -Value $dest -PropertyType String -Force | Out-Null
}
Uninstall
if (Test-Path $key) { throw 'Internal installation registration still present' }
# Simulated orphan: an unregistered old directory with actual game payload.
New-Item -ItemType Directory -Path $dest | Out-Null
Copy-Item -Path 'dist/desktop/win-unpacked/*' -Destination $dest -Recurse -Force
$key = Install 'orphan repair'
Log 'ORPHAN REPAIR PASS: registered matching installed payload'
# Also exercise the ordinary installed uninstaller bootstrap, not just the
# copied NSIS worker. Verify its actual effects after the launcher exits.
$exit = Invoke-Bounded $uninstaller '/S /allusers' 'ordinary uninstall launcher'
if ($exit -ne 0) { throw "Ordinary uninstall launcher exit $exit" }
$deadline = (Get-Date).AddSeconds(90)
while ((Test-Path $dest) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
if (Test-Path $dest) { throw 'Ordinary uninstaller did not remove payload' }
if ((Entries $hklm).Count -ne 0 -or (Entries $hkcu).Count -ne 0) { throw 'Ordinary uninstall left registration' }
Assert-Data
Log 'ORDINARY UNINSTALL PASS'
if (Test-Path $key) { throw 'Internal installation registration still present after repair' }
# Conflicting registration from a legacy per-user installer must be refused.
# Use only the product-specific GUID discovered from the disposable test install.
$userKey = $key.Replace('HKLM:', 'HKCU:')
if (Test-Path $userKey) { throw 'Unexpected legacy key' }
New-Item -Path $userKey -Force | Out-Null
New-ItemProperty -LiteralPath $userKey -Name InstallLocation -Value (Join-Path $root 'Legacy Per User') -PropertyType String | Out-Null
try {
  $exit = Invoke-Bounded $installer "/S /allusers /D=$dest" 'conflicting legacy scope'
  if ($exit -eq 0 -or (Test-Path $dest) -or (Entries $hklm).Count -ne 0) { throw 'Conflicting scope was not refused' }
  Log 'LEGACY SCOPE PASS: refused without installing'
} finally {
  Remove-Item -LiteralPath $userKey
}
Assert-Data
Log 'LIFECYCLE PASS: install, reinstall, stale-uninstaller refusal, lost-registration guard, orphan repair, legacy scope refusal, uninstall and data preservation'
