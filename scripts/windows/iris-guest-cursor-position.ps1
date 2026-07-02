$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $source = @'
using System;
using System.Runtime.InteropServices;

public static class CursorNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT lpPoint);
}
'@
  Add-Type -TypeDefinition $source -ErrorAction SilentlyContinue | Out-Null
  $point = New-Object CursorNative+POINT
  $ok = [CursorNative]::GetCursorPos([ref]$point)
  [ordered]@{
    ok = $ok
    x = $point.X
    y = $point.Y
  } | ConvertTo-Json -Compress
}
