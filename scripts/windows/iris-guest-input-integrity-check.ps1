$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class IntegrityNative {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("advapi32.dll", SetLastError=true)]
  public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

  [DllImport("advapi32.dll", SetLastError=true)]
  public static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, int TokenInformationLength, out int ReturnLength);

  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr hObject);

  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool ConvertSidToStringSid(IntPtr Sid, out IntPtr StringSid);

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr LocalFree(IntPtr hMem);
}
'@
  Add-Type -TypeDefinition $source -ErrorAction SilentlyContinue | Out-Null

  function Get-IntegritySid {
    param([int]$TargetProcessId)
    $TOKEN_QUERY = 0x0008
    $TokenIntegrityLevel = 25
    $proc = Get-Process -Id $TargetProcessId -ErrorAction Stop
    $token = [IntPtr]::Zero
    if (-not [IntegrityNative]::OpenProcessToken($proc.Handle, $TOKEN_QUERY, [ref]$token)) {
      return "open-token-failed:$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    }
    try {
      $returnLength = 0
      [void][IntegrityNative]::GetTokenInformation($token, $TokenIntegrityLevel, [IntPtr]::Zero, 0, [ref]$returnLength)
      $buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal($returnLength)
      try {
        if (-not [IntegrityNative]::GetTokenInformation($token, $TokenIntegrityLevel, $buffer, $returnLength, [ref]$returnLength)) {
          return "get-token-failed:$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        $sidPtr = [Runtime.InteropServices.Marshal]::ReadIntPtr($buffer)
        $sidStringPtr = [IntPtr]::Zero
        if (-not [IntegrityNative]::ConvertSidToStringSid($sidPtr, [ref]$sidStringPtr)) {
          return "sid-convert-failed:$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        }
        try {
          return [Runtime.InteropServices.Marshal]::PtrToStringUni($sidStringPtr)
        } finally {
          [void][IntegrityNative]::LocalFree($sidStringPtr)
        }
      } finally {
        [Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
      }
    } finally {
      [void][IntegrityNative]::CloseHandle($token)
    }
  }

  $foregroundHandle = [IntegrityNative]::GetForegroundWindow()
  $foregroundPid = 0
  [void][IntegrityNative]::GetWindowThreadProcessId($foregroundHandle, [ref]$foregroundPid)

  $aglitProcesses = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue)
  $aglit = $aglitProcesses | Sort-Object Id | Select-Object -First 1
  $foreground = if ($foregroundPid) { Get-Process -Id $foregroundPid -ErrorAction SilentlyContinue } else { $null }

  [ordered]@{
    aglit = if ($aglit) {
      [ordered]@{
        pid = $aglit.Id
        sessionId = $aglit.SessionId
        path = $aglit.Path
        integritySid = Get-IntegritySid -TargetProcessId $aglit.Id
      }
    } else { $null }
    aglitProcesses = @(
      $aglitProcesses | Sort-Object Id | ForEach-Object {
        [ordered]@{
          pid = $_.Id
          sessionId = $_.SessionId
          path = $_.Path
          integritySid = Get-IntegritySid -TargetProcessId $_.Id
        }
      }
    )
    foreground = if ($foreground) {
      [ordered]@{
        pid = $foreground.Id
        name = $foreground.ProcessName
        sessionId = $foreground.SessionId
        path = $foreground.Path
        integritySid = Get-IntegritySid -TargetProcessId $foreground.Id
      }
    } else { $null }
  } | ConvertTo-Json -Depth 5
}
