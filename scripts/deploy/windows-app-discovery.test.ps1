$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$assignment = $ast.Find({param($node) $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$appCandidates'}, $true)
if (-not $assignment) { throw 'Actual installer discovery expression missing' }
$usersRoot = Join-Path $env:TEMP ('aglit-app-discovery-' + [guid]::NewGuid().ToString('N'))
try {
  $canonical = Join-Path $usersRoot 'User/Apps/Aglit AI Prod/Aglit AI.exe'
  $legacy = Join-Path $usersRoot 'aglit/Apps/Aglit AI/Aglit AI.exe'
  $retired = Join-Path $usersRoot 'User/Apps/Aglit AI Prod/.aglit-deploys/generations/retired/Aglit AI.exe'
  foreach ($path in @($canonical, $legacy, $retired)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
    [IO.File]::WriteAllText($path, 'fixture')
  }
  (Get-Item $retired).LastWriteTimeUtc = [DateTime]::UtcNow.AddDays(1)
  $canonical = (Get-Item $canonical).FullName
  $legacy = (Get-Item $legacy).FullName
  $retired = (Get-Item $retired).FullName
  $candidates = @(& ([scriptblock]::Create($assignment.Right.Extent.Text)))
  if ($candidates.Count -ne 2 -or $candidates.FullName -notcontains $canonical -or $candidates.FullName -notcontains $legacy -or $candidates.FullName -contains $retired) {
    throw 'Installer discovery selected a retired generation or missed an installed app'
  }
  Write-Output 'PASS actual app discovery selects canonical/legacy installs and excludes nested generations'
} finally { if (Test-Path $usersRoot) { Remove-Item -LiteralPath $usersRoot -Recurse -Force } }
