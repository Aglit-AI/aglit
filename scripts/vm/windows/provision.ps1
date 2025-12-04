[CmdletBinding()]
param(
  [string]$SharePath = '\\10.0.2.4\qemu',
  [string]$MountDrive = 'Z',
  [string]$RepoRelativePath = '.',
  [string]$WorkingDir = 'C:\workspace\aglit-ai',
  [switch]$InstallPrereqs,
  [switch]$InstallBuildTools,
  [switch]$SyncRepo,
  [switch]$RunExamplePhrases,
  [string]$ExamplePhraseTest = 'tests/integration/software-engineer-phrases-real.test.ts',
  [int]$ServerPort = 49117,
  [switch]$RunInstallerSmoke,
  [string]$InstallerSharePath,
  [string]$InstallerCopyPath = 'C:\Users\WindowsDeveloper\Downloads\aglit-ai-installer.exe',
  [string]$InstallerArguments = '/S',
  [string]$InstalledAppPath = 'C:\Users\WindowsDeveloper\AppData\Local\Programs\Aglit AI\Aglit AI.exe',
  [string]$SmokeArguments = '--version',
  [string]$ShareUsername,
  [string]$SharePassword
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Info($message) {
  Write-Host "[$(Get-Date -Format HH:mm:ss)] $message"
}

function Ensure-Directory($path) {
  if (-not (Test-Path -LiteralPath $path)) {
    Write-Info "Creating directory $path"
    New-Item -Path $path -ItemType Directory | Out-Null
  }
}

function Invoke-WingetInstall {
  param(
    [Parameter(Mandatory = $true)][string]$Id,
    [string]$OverrideArgs,
    [switch]$Force
  )

  $isInstalled = $false
  try {
    $installed = winget list --id $Id --exact 2>$null
    if ($LASTEXITCODE -eq 0 -and $installed) {
      $isInstalled = $true
    }
  } catch {
    $isInstalled = $false
  }

  if ($isInstalled -and -not $Force) {
    Write-Info "Winget package $Id already installed"
    return
  }

  $args = @(
    'install'
    '--id', $Id
    '--exact'
    '--accept-package-agreements'
    '--accept-source-agreements'
    '--source', 'winget'
    '--silent'
  )
  if ($OverrideArgs) {
    $args += @('--override', $OverrideArgs)
  }

  Write-Info "Installing $Id via winget"
  winget @args
}

function Install-Prereqs {
  Write-Info 'Installing Git'
  Invoke-WingetInstall -Id 'Git.Git'

  Write-Info 'Installing Node.js LTS'
  Invoke-WingetInstall -Id 'OpenJS.NodeJS.LTS'
  $nodeDir = Join-Path $env:ProgramFiles 'nodejs'
  if (Test-Path $nodeDir -and ($env:Path -notmatch [regex]::Escape($nodeDir))) {
    $env:Path = "$env:Path;$nodeDir"
  }

  Write-Info 'Installing Python 3.12'
  Invoke-WingetInstall -Id 'Python.Python.3.12'

  if ($InstallBuildTools) {
    $vsArgs = '--quiet --wait --norestart --nocache --installPath C:\BuildTools --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
    Write-Info 'Installing Visual Studio Build Tools (VCTools workload)'
    Invoke-WingetInstall -Id 'Microsoft.VisualStudio.2022.BuildTools' -OverrideArgs $vsArgs -Force
  }

  Write-Info 'Enabling Corepack + pnpm'
  if (Get-Command corepack -ErrorAction SilentlyContinue) {
    corepack enable *> $null
    corepack prepare pnpm@10.18.1 --activate *> $null
  } else {
    npm install -g pnpm@10.18.1
  }
}

function Mount-Share {
  if (-not $SharePath) {
    throw 'SharePath is required to mount the repo.'
  }

  $driveName = $MountDrive.TrimEnd(':')
  if (Get-PSDrive -Name $driveName -ErrorAction SilentlyContinue) {
    Write-Info "Drive $driveName already mapped."
  } else {
    Write-Info "Mounting $SharePath to drive $driveName"
    New-PSDrive -Name $driveName -PSProvider FileSystem -Root $SharePath -Persist | Out-Null
  }
  return "$driveName`:"
}

function Sync-Repository {
  $driveLetter = Mount-Share
  $sourcePath = Join-Path $driveLetter $RepoRelativePath

  if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "Source path $sourcePath not found on shared drive."
  }

  Ensure-Directory $WorkingDir

  Write-Info "Syncing repo from $sourcePath to $WorkingDir"
  $robocopyArgs = @(
    $sourcePath
    $WorkingDir
    '/MIR'
    '/XD', 'node_modules', '.git', 'dist', 'artifacts', 'release'
    '/XF', 'package-lock.json'
  )
  robocopy @robocopyArgs | Out-Null

  Push-Location $WorkingDir
  try {
    Write-Info 'Installing dependencies with pnpm'
    pnpm install --frozen-lockfile=false
  } finally {
    Pop-Location
  }
}

function Run-ExamplePhraseTests {
  $connection = Test-NetConnection -ComputerName 'localhost' -Port $ServerPort -WarningAction SilentlyContinue
  if (-not $connection.TcpTestSucceeded) {
    throw "Nothing is listening on http://localhost:$ServerPort. Start the Aglit backend before running the smoke test."
  }

  Push-Location $WorkingDir
  try {
    $env:BASE_URL = "http://localhost:$ServerPort"
    Write-Info "Running example phrase smoke test against $env:BASE_URL"
    pnpm exec jest $ExamplePhraseTest --runInBand
  } finally {
    Pop-Location
  }
}

function Get-ShareRoot {
  param([string]$path)
  if (-not $path -or -not $path.StartsWith('\\')) {
    return $null
  }
  $trimmed = $path.TrimStart('\')
  $parts = $trimmed -split '\\'
  if ($parts.Length -lt 2) {
    return $null
  }
  return "\\$($parts[0])\$($parts[1])"
}

function Ensure-ShareConnection {
  param(
    [string]$sharePath,
    [string]$username,
    [string]$password
  )

  if (-not $sharePath) {
    return
  }

  $shareRoot = Get-ShareRoot -path $sharePath
  if (-not $shareRoot -or -not $username) {
    return
  }

  $passArg = if ($password) { "`"$password`"" } else { '""' }
  $command = "net use `"$shareRoot`" $passArg /USER:$username"
  Write-Info "Connecting to SMB share $shareRoot as $username"
  $process = Start-Process -FilePath cmd.exe -ArgumentList '/c', $command -NoNewWindow -Wait -PassThru
  if ($process.ExitCode -ne 0) {
    throw "Failed to mount SMB share $shareRoot (exit code $($process.ExitCode))."
  }
}

function Run-InstallerSmokeTest {
  param(
    [string]$InstallerSharePath,
    [string]$InstallerCopyPath,
    [string]$InstallerArguments,
    [string]$InstalledAppPath,
    [string]$SmokeArguments,
    [string]$ShareUsername,
    [string]$SharePassword
  )

  if (-not $InstallerSharePath) {
    throw 'RunInstallerSmoke requires InstallerSharePath.'
  }

  Ensure-Directory (Split-Path -Parent $InstallerCopyPath)
  Ensure-ShareConnection -sharePath $InstallerSharePath -username $ShareUsername -password $SharePassword

  Write-Info "Copying installer from $InstallerSharePath to $InstallerCopyPath"
  Copy-Item -Path $InstallerSharePath -Destination $InstallerCopyPath -Force

  Write-Info "Running installer..."
  $installer = Start-Process -FilePath $InstallerCopyPath -ArgumentList $InstallerArguments -Wait -PassThru
  if ($installer.ExitCode -ne 0) {
    throw "Installer exited with code $($installer.ExitCode)."
  }

  if (-not (Test-Path -LiteralPath $InstalledAppPath)) {
    throw "Could not find installed application at $InstalledAppPath"
  }

  Write-Info "Running smoke command: $InstalledAppPath $SmokeArguments"
  $smoke = Start-Process -FilePath $InstalledAppPath -ArgumentList $SmokeArguments -Wait -PassThru
  if ($smoke.ExitCode -ne 0) {
    throw "Smoke test exited with code $($smoke.ExitCode)."
  }
}

if ($InstallPrereqs) {
  Install-Prereqs
}

if ($SyncRepo) {
  Sync-Repository
}

if ($RunExamplePhrases) {
  Run-ExamplePhraseTests
}

if ($RunInstallerSmoke) {
  Run-InstallerSmokeTest -InstallerSharePath $InstallerSharePath -InstallerCopyPath $InstallerCopyPath -InstallerArguments $InstallerArguments -InstalledAppPath $InstalledAppPath -SmokeArguments $SmokeArguments -ShareUsername $ShareUsername -SharePassword $SharePassword
}

Write-Info 'Provisioning complete.'
