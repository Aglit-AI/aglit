$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WindowInventoryNative {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
'@
  Add-Type -TypeDefinition $source -ErrorAction SilentlyContinue | Out-Null

  $windows = New-Object System.Collections.Generic.List[object]
  $callback = [WindowInventoryNative+EnumWindowsProc]{
    param([IntPtr]$hWnd, [IntPtr]$lParam)
    if (-not [WindowInventoryNative]::IsWindowVisible($hWnd)) { return $true }
    $titleBuffer = New-Object System.Text.StringBuilder 512
    $classBuffer = New-Object System.Text.StringBuilder 256
    [void][WindowInventoryNative]::GetWindowText($hWnd, $titleBuffer, $titleBuffer.Capacity)
    [void][WindowInventoryNative]::GetClassName($hWnd, $classBuffer, $classBuffer.Capacity)
    $title = $titleBuffer.ToString()
    $className = $classBuffer.ToString()
    if ([string]::IsNullOrWhiteSpace($title) -and [string]::IsNullOrWhiteSpace($className)) {
      return $true
    }
    $pid = 0
    [void][WindowInventoryNative]::GetWindowThreadProcessId($hWnd, [ref]$pid)
    $process = if ($pid) { Get-Process -Id $pid -ErrorAction SilentlyContinue } else { $null }
    $windows.Add([ordered]@{
      handle = ('0x{0:x}' -f $hWnd.ToInt64())
      pid = $pid
      processName = if ($process) { $process.ProcessName } else { $null }
      title = $title
      className = $className
    })
    return $true
  }
  [void][WindowInventoryNative]::EnumWindows($callback, [IntPtr]::Zero)

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    windows = @(
      $windows |
        Where-Object {
          $_.title -match 'Application Error|Notepad|PowerShell|cmd.exe|Aglit|Chrome' -or
          $_.processName -match 'WerFault|notepad|powershell|cmd|chrome|Aglit'
        } |
        Select-Object -First 80
    )
  } | ConvertTo-Json -Depth 5
}
