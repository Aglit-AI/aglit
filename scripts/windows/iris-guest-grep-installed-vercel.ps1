$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential('User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $root = 'C:\Users\User\Apps\Aglit AI Prod'
  $paths = @(
    (Join-Path $root 'resources\action-tools\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\action-tools\app-tools\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\action-tools\device-tools\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\app.asar.unpacked\dist-electron\desktop-app\electron\main.js'),
    (Join-Path $root 'resources\app.asar.unpacked\dist\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\app.asar.unpacked\dist\src\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\app.asar.unpacked\node_modules\@aglit-ai\default-workspace\dist\tools\custom_web_vercel\actions\generated\impl.js'),
    (Join-Path $root 'resources\app.asar.unpacked\node_modules\@aglit-ai\default-workspace\dist\src\tools\custom_web_vercel\actions\generated\impl.js')
  )

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    checks = @(
      foreach ($path in $paths) {
        $exists = Test-Path -LiteralPath $path
        $text = if ($exists) { [System.IO.File]::ReadAllText($path) } else { '' }
        [ordered]@{
          path = $path
          exists = $exists
          length = if ($exists) { (Get-Item -LiteralPath $path).Length } else { 0 }
          hasPublicVerification = $text.Contains('publicVerification')
          hasDeploymentPublicVerificationFailed = $text.Contains('deployment_public_verification_failed')
          hasVerifyPublicDeploymentUrl = $text.Contains('verifyPublicDeploymentUrl')
        }
      }
    )
  } | ConvertTo-Json -Depth 5
}
