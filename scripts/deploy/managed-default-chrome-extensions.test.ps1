$ErrorActionPreference = 'Stop'

# Execute the actual guest policy function with an in-memory registry. Never
# evaluate the installer entry point or access a real registry/Chrome profile.
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
  (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$function = $ast.Find({ param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
  $node.Name -eq 'Install-ManagedChromeFileUrlPolicy'
}, $true)
if ($null -eq $function) { throw 'Guest policy function missing' }
Invoke-Expression $function.Extent.Text

function Invoke-GuestCommandWithRetry { param($VmName, $Credential, $ScriptBlock, $MaxAttempts) & $ScriptBlock }
function Test-Path { param($LiteralPath, $PathType) return $false }
function Join-Path { param($Path, $ChildPath) return "$Path\$ChildPath" }
function New-Item { param($Path, [switch]$Force) }
function Get-ItemProperty {
  param($Path, $Name)
  if ($Path.EndsWith('ExtensionInstallForcelist')) { return [pscustomobject]$script:forceList }
  return [pscustomobject]@{ ExtensionSettings = $script:settings }
}
function Set-ItemProperty {
  param($Path, $Name, $Type, $Value)
  if ($Path.EndsWith('ExtensionInstallForcelist')) {
    $script:forceList[$Name] = $Value
    $script:installWrites++
  } else { $script:settings = $Value }
}
function Assert-True { param($Condition, $Message) if (-not $Condition) { throw $Message } }
$store = 'https://clients2.google.com/service/update2/crx'
$nopecha = 'dknlfmjaanfblgfdfebhijalfmhmjjjo'
$aglit = 'bbobmchijgohbkajmidhccpdgmdfinno'

foreach ($seed in @(
  @{},
  @{ '1' = "unrelated;$store"; '5' = "$aglit;$store" },
  @{ '2' = "$nopecha;$store"; '6' = "$aglit;$store" }
)) {
  $script:forceList = @{} + $seed
  $script:settings = '{"unrelated":{"installation_mode":"blocked"}}'
  $script:installWrites = 0
  Install-ManagedChromeFileUrlPolicy -VmName 'fixture'
  foreach ($entry in $seed.GetEnumerator()) {
    Assert-True ($script:forceList[$entry.Key] -eq $entry.Value) 'Existing installation policy overwritten'
  }
  Assert-True (@($script:forceList.Values | Where-Object { $_.Split(';')[0] -eq $nopecha }).Count -eq 1) 'NopeCHA must be installed exactly once'
  Assert-True (@($script:forceList.Values | Where-Object { $_.Split(';')[0] -eq $aglit }).Count -eq 1) 'Aglit must be installed exactly once'
  $fixtureSettings = $script:settings | ConvertFrom-Json
  Assert-True ($null -eq $fixtureSettings.PSObject.Properties[$nopecha]) 'NopeCHA received Aglit file URL permission'
  Assert-True ($fixtureSettings.unrelated.installation_mode -eq 'blocked') 'Unrelated security policy changed'
  Assert-True ($fixtureSettings.$aglit.file_url_navigation_allowed -eq $true) 'Existing Aglit permission lost'
  $firstWrites = $script:installWrites
  $firstSettings = $script:settings | ConvertFrom-Json -AsHashtable
  Install-ManagedChromeFileUrlPolicy -VmName 'fixture'
  Assert-True ($script:installWrites -eq $firstWrites) 'Repeated provisioning wrote duplicate install entries'
  $nextSettings = $script:settings | ConvertFrom-Json -AsHashtable
  Assert-True ($nextSettings.Count -eq $firstSettings.Count) 'Repeated provisioning added settings'
  foreach ($id in $firstSettings.Keys) {
    Assert-True ($nextSettings[$id].Count -eq $firstSettings[$id].Count) 'Repeated provisioning changed setting fields'
    foreach ($field in $firstSettings[$id].Keys) {
      Assert-True ($nextSettings[$id][$field] -eq $firstSettings[$id][$field]) 'Repeated provisioning changed settings'
    }
  }
}
Write-Output 'PASS: three registry fixtures, preserved entries/security, Store identity, and idempotent reprovisioning'
