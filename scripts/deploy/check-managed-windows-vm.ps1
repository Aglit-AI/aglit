param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD'
)

$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  $GuestUser,
  (ConvertTo-SecureString $GuestPassword -AsPlainText -Force)
)

$result = Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
  $app = Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
    Select-Object ProcessName, Id, Path
  $cloudflared = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
    Select-Object ProcessName, Id, Path
  $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -ge 49117 -and $_.LocalPort -le 49121 } |
    Select-Object LocalAddress, LocalPort, OwningProcess

  $health = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $auth = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49118/remote-access/api/chats/auth?workspaceId=probe&deviceId=probe-device&mode=chat' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    if ($_.Exception.Response) {
      $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
      $reader.ReadToEnd()
    } else {
      "ERR: $($_.Exception.Message)"
    }
  }

  [ordered]@{
    app = $app
    cloudflared = $cloudflared
    ports = $ports
    health = $health
    auth = $auth
  }
}

$result | ConvertTo-Json -Depth 6
