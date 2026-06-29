$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NativeSmokeUser32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@

function Get-NativeSmokeRect {
  param([IntPtr]$Handle)
  $rect = New-Object NativeSmokeUser32+RECT
  [NativeSmokeUser32]::GetWindowRect($Handle, [ref]$rect) | Out-Null
  [pscustomobject]@{
    left = $rect.Left
    top = $rect.Top
    right = $rect.Right
    bottom = $rect.Bottom
    width = $rect.Right - $rect.Left
    height = $rect.Bottom - $rect.Top
  }
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "Aglit Windows Native Input Smoke"
$form.StartPosition = "Manual"
$form.Location = New-Object System.Drawing.Point(120, 120)
$form.Size = New-Object System.Drawing.Size(480, 320)

$textBox = New-Object System.Windows.Forms.TextBox
$textBox.Multiline = $true
$textBox.ScrollBars = "Vertical"
$textBox.Dock = "Fill"
$form.Controls.Add($textBox)

try {
  $form.Show()
  $form.Activate()
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 300

  $handle = $form.Handle
  if ($handle -eq [IntPtr]::Zero) {
    throw "Smoke form did not create a native window handle"
  }

  [NativeSmokeUser32]::ShowWindow($handle, 9) | Out-Null
  [NativeSmokeUser32]::SetForegroundWindow($handle) | Out-Null
  Start-Sleep -Milliseconds 300

  $before = Get-NativeSmokeRect -Handle $handle
  $startX = [int]($before.left + [Math]::Min(180, [Math]::Max(40, $before.width / 3)))
  $startY = [int]($before.top + 15)
  $endX = $startX + 80
  $endY = $startY + 40

  [NativeSmokeUser32]::SetCursorPos($startX, $startY) | Out-Null
  Start-Sleep -Milliseconds 50
  [NativeSmokeUser32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 50
  [NativeSmokeUser32]::SetCursorPos($endX, $endY) | Out-Null
  Start-Sleep -Milliseconds 100
  [NativeSmokeUser32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 500
  [System.Windows.Forms.Application]::DoEvents()

  $afterDrag = Get-NativeSmokeRect -Handle $handle
  [NativeSmokeUser32]::SetForegroundWindow($handle) | Out-Null
  $textBox.Focus() | Out-Null
  $sendKeysError = $null
  try {
    [System.Windows.Forms.SendKeys]::SendWait("windows automation smoke")
    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  } catch {
    $sendKeysError = $_.Exception.Message
  }
  [NativeSmokeUser32]::mouse_event(0x0800, 0, 0, -240, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.Application]::DoEvents()

  $moved = ([Math]::Abs($afterDrag.left - $before.left) -ge 20) -or
    ([Math]::Abs($afterDrag.top - $before.top) -ge 20)

  [pscustomobject]@{
    ok = $moved
    hwnd = $handle.ToInt64()
    before = $before
    afterDrag = $afterDrag
    dragDelta = @{
      x = $afterDrag.left - $before.left
      y = $afterDrag.top - $before.top
    }
    typedText = $textBox.Text
    sendKeysOk = [string]::IsNullOrWhiteSpace($sendKeysError)
    sendKeysError = $sendKeysError
    exercised = @(
      "SetCursorPos",
      "mouse_event down/move/up",
      "SendKeys type",
      "SendKeys Enter",
      "mouse_event wheel"
    )
  } | ConvertTo-Json -Depth 6 -Compress
} finally {
  $form.Close()
  $form.Dispose()
}
