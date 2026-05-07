$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $root = 'C:\Users\User\Apps\Aglit AI Prod\resources'
  [ordered]@{
    ResourcesChildren = @(Get-ChildItem -LiteralPath $root -Force -ErrorAction SilentlyContinue | Select-Object Name, PSIsContainer)
    UnpackedChildren = @(Get-ChildItem -LiteralPath (Join-Path $root 'app.asar.unpacked') -Force -ErrorAction SilentlyContinue | Select-Object Name, PSIsContainer)
    DistElectronRuntimeChildren = @(Get-ChildItem -LiteralPath (Join-Path $root 'app.asar.unpacked\dist-electron\runtime') -Force -ErrorAction SilentlyContinue | Select-Object Name, PSIsContainer)
    ResourceNodeModulesExists = Test-Path -LiteralPath (Join-Path $root 'node_modules')
    UnpackedNodeModulesExists = Test-Path -LiteralPath (Join-Path $root 'app.asar.unpacked\node_modules')
    AppRootNodeModulesExists = Test-Path -LiteralPath 'C:\Users\User\Apps\Aglit AI Prod\node_modules'
  } | ConvertTo-Json -Depth 6
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}
throw $lastError
