# Run on a fresh Windows x64 runner, from electron/, after npm run make.
[CmdletBinding()]
param([string]$InstallerPath = 'out/make/squirrel.windows/x64/DeskPet-Electron-Setup.exe')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$installer = Get-Item -LiteralPath $InstallerPath
$packageHash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
$installRoot = Join-Path $env:LOCALAPPDATA 'deskpet_electron'
if (Test-Path -LiteralPath $installRoot) {
    throw "A clean Squirrel installation requires an unused directory: $installRoot"
}

# Wait for Setup itself. A first-run GUI it starts can outlive the installer.
$setup = Start-Process -FilePath $installer.FullName -ArgumentList '-s' -PassThru
if (-not $setup.WaitForExit(300000)) {
    throw 'Squirrel Setup did not exit within five minutes.'
}
if ($setup.ExitCode -ne 0) {
    throw "Squirrel Setup exited with code $($setup.ExitCode)."
}
if (-not (Test-Path -LiteralPath (Join-Path $installRoot 'Update.exe') -PathType Leaf)) {
    throw "Squirrel did not install its updater in $installRoot."
}
$versions = @(Get-ChildItem -LiteralPath $installRoot -Directory -Filter 'app-*')
if ($versions.Count -ne 1) { throw "Expected one Squirrel application version, found $($versions.Count)." }
$binary = Get-Item -LiteralPath (Join-Path $versions[0].FullName 'deskpet-electron.exe')
$asar = Get-Item -LiteralPath (Join-Path $versions[0].FullName 'resources/app.asar')
# Silent Setup can still start the installed app. Close only that instance
# before Playwright starts a fresh isolated profile under the installed binary.
Get-Process -Name 'deskpet-electron' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $binary.FullName } |
    Stop-Process -Force -ErrorAction SilentlyContinue
$env:DESKPET_INSTALLED_EXE = $binary.FullName
& node ./node_modules/@playwright/test/cli.js test tests/e2e/installed-release.spec.ts --workers=1 --retries=0 --forbid-only
if ($LASTEXITCODE -ne 0) { throw "Installed application checks failed with exit code $LASTEXITCODE." }
if ((Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -ne $packageHash) {
    throw 'The installer changed during verification.'
}
$receipt = [ordered]@{
    platform = 'windows-x64'
    installer = [IO.Path]::GetRelativePath((Get-Location).Path, $installer.FullName).Replace('\', '/')
    sha256 = $packageHash
    packageVersion = $versions[0].Name.Substring(4)
    installedExe = $binary.FullName
    executableSha256 = (Get-FileHash -LiteralPath $binary.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    asarSha256 = (Get-FileHash -LiteralPath $asar.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    installMethod = 'Squirrel Setup -s'
}
$receiptDir = New-Item -Path 'out/release-verification' -ItemType Directory -Force
$receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $receiptDir.FullName 'windows-install.json') -Encoding utf8NoBOM
$receipt | ConvertTo-Json
