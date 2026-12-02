# Real NSIS lifecycle qualification. ONLY on a disposable hosted Windows CI runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable GitHub-hosted Windows runner required' }
$root = Join-Path $env:RUNNER_TEMP 'OMM Lifecycle QA'
$dest = Join-Path $root 'One More Move'
$artifact = (Get-ChildItem dist/desktop -Filter '*.exe' -File)
if (@($artifact).Count -ne 1) { throw 'Expected exactly one installer' }
$installer = $artifact.FullName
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
function Install {
  $p = Start-Process -FilePath $installer -ArgumentList "/S /allusers /D=$dest" -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "Install exit $($p.ExitCode)" }
  if (!(Test-Path $exe) -or !(Test-Path $uninstaller) -or !(Test-Path $asar)) { throw 'Missing installed payload' }
  if ((Get-FileHash $asar -Algorithm SHA256).Hash -ne $expected) { throw 'Installed ASAR differs from qualified source' }
  $machine = @(Entries $hklm)
  if ($machine.Count -ne 1 -or (Entries $hkcu).Count -ne 0) { throw 'Expected one machine registration and zero user registrations' }
  if ($machine[0].DisplayVersion -ne '2.0.1' -or $machine[0].UninstallString -ne ('"' + $uninstaller + '" /allusers')) { throw 'Incorrect version or uninstall target' }
  $key = 'HKLM:\Software\' + $machine[0].PSChildName
  if ((Get-ItemProperty -LiteralPath $key -Name InstallLocation).InstallLocation -ne $dest) { throw 'Incorrect registered installation directory' }
  Assert-Data
  Write-Host "INSTALL PASS: $dest; ASAR $expected; one machine registration"
  return $key
}
function Uninstall {
  $p = Start-Process -FilePath $uninstaller -ArgumentList '/S /allusers' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "Uninstall exit $($p.ExitCode)" }
  if (Test-Path $dest) { throw 'Uninstaller left the installation directory behind' }
  if ((Entries $hklm).Count -ne 0 -or (Entries $hkcu).Count -ne 0) { throw 'Uninstaller left registration behind' }
  Assert-Data
  Write-Host 'UNINSTALL PASS: files and registration gone; user data retained'
}
$key = Install
# Reinstall exercises the stock old-version update/uninstall path.
$key = Install
Write-Host 'REINSTALL PASS'
# A copy of an old uninstaller at a different directory must not redirect
# removal to the registered installation. This copied binary is test-only.
$staleDir = Join-Path $root 'Stale Copy'
New-Item -ItemType Directory -Path $staleDir | Out-Null
$staleExe = Join-Path $staleDir 'Uninstall One More Move.exe'
Copy-Item -LiteralPath $uninstaller -Destination $staleExe
$p = Start-Process -FilePath $staleExe -ArgumentList '/S /allusers' -Wait -PassThru
if ($p.ExitCode -eq 0 -or !(Test-Path $exe) -or (Entries $hklm).Count -ne 1 -or (Get-FileHash $asar -Algorithm SHA256).Hash -ne $expected) { throw 'Stale copy redirected or falsely reported success' }
Write-Host 'STALE UNINSTALLER PASS: different target refused'
# Simulate lost install-location metadata, not a real user's registry.
Remove-ItemProperty -LiteralPath $key -Name InstallLocation
try {
  $p = Start-Process -FilePath $uninstaller -ArgumentList '/S /allusers' -Wait -PassThru
  if (!(Test-Path $exe) -or !(Test-Path $asar) -or (Entries $hklm).Count -ne 1) { throw 'Unregistered uninstall mutated the installed copy' }
  if ($p.ExitCode -eq 0) { throw 'Unregistered uninstall reported success' }
  Write-Host 'MISSING REGISTRATION PASS: nonzero exit; payload and uninstall registration retained'
} finally {
  New-ItemProperty -LiteralPath $key -Name InstallLocation -Value $dest -PropertyType String -Force | Out-Null
}
Uninstall
if (Test-Path $key) { throw 'Internal installation registration still present' }
# Simulated orphan: an unregistered old directory with actual game payload.
New-Item -ItemType Directory -Path $dest | Out-Null
Copy-Item -Path 'dist/desktop/win-unpacked/*' -Destination $dest -Recurse -Force
$key = Install
Write-Host 'ORPHAN REPAIR PASS: registered matching installed payload'
Uninstall
if (Test-Path $key) { throw 'Internal installation registration still present after repair' }
# Conflicting registration from a legacy per-user installer must be refused.
# Use only the product-specific GUID discovered from the disposable test install.
$userKey = $key.Replace('HKLM:', 'HKCU:')
if (Test-Path $userKey) { throw 'Unexpected legacy key' }
New-Item -Path $userKey -Force | Out-Null
New-ItemProperty -LiteralPath $userKey -Name InstallLocation -Value (Join-Path $root 'Legacy Per User') -PropertyType String | Out-Null
try {
  $p = Start-Process -FilePath $installer -ArgumentList "/S /allusers /D=$dest" -Wait -PassThru
  if ($p.ExitCode -eq 0 -or (Test-Path $dest) -or (Entries $hklm).Count -ne 0) { throw 'Conflicting scope was not refused' }
  Write-Host 'LEGACY SCOPE PASS: refused without installing'
} finally {
  Remove-Item -LiteralPath $userKey
}
Assert-Data
Write-Host 'LIFECYCLE PASS: install, reinstall, stale-uninstaller refusal, lost-registration guard, orphan repair, legacy scope refusal, uninstall and data preservation'
