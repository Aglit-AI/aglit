$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Resolve-ProfileRoot([string]$UserName) {
    $exact = Join-Path 'C:\Users' $UserName
    if (Test-Path -LiteralPath $exact) { return $exact }
    Get-ChildItem -Path 'C:\Users' -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ieq $UserName -or $_.Name -like "$UserName.*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }

  $runtimeUser = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').DefaultUserName
  $runtimeProfileRoot = Resolve-ProfileRoot $runtimeUser
  $mainJs = if ($runtimeProfileRoot) {
    Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\desktop-app\api\src\routers\remote-access-two-factor-middleware.js'
  } else {
    $null
  }

  $snippet = @()
  if ($mainJs -and (Test-Path -LiteralPath $mainJs)) {
    $content = Get-Content -LiteralPath $mainJs
    $match = Select-String -Path $mainJs -Pattern 'Cookie-authenticated safe reads should not require per-request signing'
    if ($match) {
      $line = $match.LineNumber
      $start = [Math]::Max(0, $line - 4)
      $end = [Math]::Min($content.Length - 1, $line + 8)
      $snippet = $content[$start..$end]
    } else {
      $match2 = Select-String -Path $mainJs -Pattern 'signing_key_missing'
      if ($match2) {
        $line = $match2[0].LineNumber
        $start = [Math]::Max(0, $line - 8)
        $end = [Math]::Min($content.Length - 1, $line + 12)
        $snippet = $content[$start..$end]
      }
    }
  }

  [ordered]@{
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    MiddlewarePath = $mainJs
    MiddlewareExists = if ($mainJs) { Test-Path -LiteralPath $mainJs } else { $false }
    Snippet = @($snippet)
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
