$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $candidates = Get-ChildItem -Path 'C:\Users' -Directory -ErrorAction SilentlyContinue |
    ForEach-Object {
      $exe = Join-Path $_.FullName 'Apps\Aglit AI Prod\Aglit AI.exe'
      if (Test-Path -LiteralPath $exe) {
        $appRoot = Split-Path -Parent $exe
        $asar = Join-Path $appRoot 'resources\app.asar'
        $main = Join-Path $appRoot 'resources\app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
        [ordered]@{
          UserProfile = $_.FullName
          Exe = $exe
          ExeMtime = (Get-Item -LiteralPath $exe).LastWriteTime
          AppAsarExists = (Test-Path -LiteralPath $asar)
          AppAsarSize = if (Test-Path -LiteralPath $asar) { (Get-Item -LiteralPath $asar).Length } else { $null }
          DistElectronMainExists = (Test-Path -LiteralPath $main)
        }
      }
    }
  $candidates | ConvertTo-Json -Depth 4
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
