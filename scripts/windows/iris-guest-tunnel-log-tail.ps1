$ErrorActionPreference = 'Stop'

$paths = @(
  'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
  'C:\Users\User\AppData\Roaming\Aglit AI\logs\api.log',
  'C:\Users\User\AppData\Roaming\Aglit AI\remote-access\logs\remote-access.log'
)

foreach ($path in $paths) {
  if (-not (Test-Path -LiteralPath $path)) {
    continue
  }
  Write-Output "--- $path"
  Select-String `
    -LiteralPath $path `
    -Pattern 'cloudflared|quick.?tunnel|tunnel|registration|remote access|public alias|49118|502|530|error|failed' `
    -CaseSensitive:$false |
    Select-Object -Last 160 |
    ForEach-Object { $_.Line }
}
