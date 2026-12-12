import { execFile } from 'child_process';
import { promisify } from 'util';
import { IDesktopAutomation, KeyModifierState } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  RunningApplicationInfo,
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
} from '../../types';
import { enumerateWindows } from '../../../../../core/window';
import {
  buildWindowsAppEnumerationFilter,
  extractJsonValue,
} from '../../../../../core/window/window-utils';
import { PersistentPowerShellInputBridge } from './PersistentPowerShellInputBridge';
import { dispatchWinWebRtcInput, readWinWebRtcCursorShape, type WindowsCursorShape } from '../../../../../core/desktop/windows-webrtc-input-worker';

const execFileAsync = promisify(execFile);
const DEFAULT_POWERSHELL_TIMEOUT_MS = 20000;
const POWERSHELL_TIMEOUT_MS = (() => {
  const raw = process.env.AGLIT_POWERSHELL_TIMEOUT_MS;
  const parsed = raw ? Number(raw) : DEFAULT_POWERSHELL_TIMEOUT_MS;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.max(parsed, 5000);
  }
  return DEFAULT_POWERSHELL_TIMEOUT_MS;
})();
const POWERSHELL_EXECUTABLE = process.platform === 'win32' ? 'powershell.exe' : 'powershell';
type WindowsCursorSnapshot = {
  x: number;
  y: number;
  cursorShape: WindowsCursorShape;
  sampledAt: number;
};

const USER32_PRIMER = String.raw`
if (-not ([Type]::GetType('NativeAutomation.User32'))) {
  $user32Def = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace NativeAutomation {
  public static class User32 {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern bool GetCursorInfo(out CURSORINFO pci);

    [DllImport("user32.dll")]
    public static extern IntPtr LoadCursor(IntPtr hInstance, IntPtr lpCursorName);

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT Point);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);

    [DllImport("user32.dll")]
    public static extern IntPtr SetActiveWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr SetFocus(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out int lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
      public int X;
      public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct CURSORINFO {
      public int cbSize;
      public int flags;
      public IntPtr hCursor;
      public POINT ptScreenPos;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
      public uint type;
      public INPUTUNION data;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
      public int dx;
      public int dy;
      public uint mouseData;
      public uint dwFlags;
      public uint time;
      public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
      public ushort wVk;
      public ushort wScan;
      public uint dwFlags;
      public uint time;
      public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
      [FieldOffset(0)] public MOUSEINPUT mi;
      [FieldOffset(0)] public KEYBDINPUT ki;
    }

    public static void SendMouseInput(uint flags) {
      INPUT[] inputs = new INPUT[1];
      inputs[0].type = 0;
      inputs[0].data.mi.dx = 0;
      inputs[0].data.mi.dy = 0;
      inputs[0].data.mi.mouseData = 0;
      inputs[0].data.mi.dwFlags = flags;
      inputs[0].data.mi.time = 0;
      inputs[0].data.mi.dwExtraInfo = UIntPtr.Zero;
      uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != inputs.Length) {
        throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput failed");
      }
    }

    public static void SendUnicodeText(string text) {
      if (string.IsNullOrEmpty(text)) {
        return;
      }
      INPUT[] inputs = new INPUT[text.Length * 2];
      int index = 0;
      foreach (char ch in text) {
        inputs[index].type = 1;
        inputs[index].data.ki.wVk = 0;
        inputs[index].data.ki.wScan = ch;
        inputs[index].data.ki.dwFlags = 0x0004;
        inputs[index].data.ki.time = 0;
        inputs[index].data.ki.dwExtraInfo = UIntPtr.Zero;
        index++;
        inputs[index].type = 1;
        inputs[index].data.ki.wVk = 0;
        inputs[index].data.ki.wScan = ch;
        inputs[index].data.ki.dwFlags = 0x0006;
        inputs[index].data.ki.time = 0;
        inputs[index].data.ki.dwExtraInfo = UIntPtr.Zero;
        index++;
      }
      uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != inputs.Length) {
        throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput unicode failed");
      }
    }
  }
}
'@
  Add-Type -TypeDefinition $user32Def -ErrorAction SilentlyContinue | Out-Null
}

function Set-AglitForegroundWindowAtPoint {
  param([int]$x, [int]$y)
  $point = New-Object NativeAutomation.User32+POINT
  $point.X = $x
  $point.Y = $y
  $targetWindow = [NativeAutomation.User32]::WindowFromPoint($point)
  if ($targetWindow -eq [IntPtr]::Zero) {
    return
  }
  $rootWindow = [NativeAutomation.User32]::GetAncestor($targetWindow, [uint32]2)
  if ($rootWindow -eq [IntPtr]::Zero) {
    $rootWindow = $targetWindow
  }
  [NativeAutomation.User32]::BringWindowToTop($rootWindow) | Out-Null
  [NativeAutomation.User32]::SetForegroundWindow($rootWindow) | Out-Null
}

function Invoke-AglitMouseInput {
  param([uint32[]]$flags)
  foreach ($flag in $flags) {
    [NativeAutomation.User32]::SendMouseInput($flag)
  }
}
`;
const POWERSHELL_HELPERS = String.raw`
function Resolve-DesktopAutomationAlias {
  param([string]$value)
  if ([string]::IsNullOrWhiteSpace($value)) {
    return $null
  }

  $normalized = $value.Trim().ToLowerInvariant()
  if ($normalized -eq 'org.blenderfoundation.blender') {
    $programFiles = $env:ProgramFiles
    if (-not $programFiles) { $programFiles = 'C:\Program Files' }
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if (-not $programFilesX86) { $programFilesX86 = 'C:\Program Files (x86)' }
    $candidates = @()
    $roots = @(
      (Join-Path $programFiles 'Blender Foundation'),
      (Join-Path $programFilesX86 'Blender Foundation')
    )
    foreach ($root in $roots) {
      if (-not (Test-Path -LiteralPath $root)) { continue }
      try {
        $dirs = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
          Sort-Object Name -Descending
        foreach ($dir in $dirs) {
          $candidates += (Join-Path $dir.FullName 'blender.exe')
        }
      } catch { }
    }

    if ($env:USERPROFILE) {
      $candidates += (Join-Path $env:USERPROFILE 'scoop\apps\blender\current\blender.exe')
    }

    foreach ($candidate in $candidates) {
      if (Test-Path -LiteralPath $candidate) {
        return $candidate
      }
    }

    return 'blender.exe'
  }

  if ($normalized -eq 'org.kde.kdenlive') {
    return 'kdenlive.exe'
  }

  if ($normalized -eq 'gimp.gimp') {
    return 'gimp.exe'
  }

  if ($normalized -eq 'musescore.musescore' -or $normalized -eq 'org.musescore.musescore') {
    return 'musescore.exe'
  }

  return $null
}

function Get-DesktopAutomationTargetInfo {
  param([string]$value)
  if ([string]::IsNullOrWhiteSpace($value)) {
    return @{
      Original = ''
      Path = $null
      ProcessName = $null
    }
  }
  $alias = Resolve-DesktopAutomationAlias $value
  if ($alias) {
    $value = $alias
  }
  if (Test-Path -LiteralPath $value) {
    try {
      $resolved = (Resolve-Path -LiteralPath $value -ErrorAction Stop).Path
    } catch {
      $resolved = $value
    }
    return @{
      Original = $value
      Path = $resolved
      ProcessName = [System.IO.Path]::GetFileNameWithoutExtension($resolved)
    }
  }
  return @{
    Original = $value
    Path = $null
    ProcessName = [System.IO.Path]::GetFileNameWithoutExtension($value)
  }
}

function Get-DesktopProcessPath {
  param($process)
  if (-not $process) { return $null }
  try {
    if ($process.Path) { return $process.Path }
  } catch { }
  try {
    if ($process.MainModule -and $process.MainModule.FileName) {
      return $process.MainModule.FileName
    }
  } catch { }
  return $null
}

function Find-DesktopAutomationProcesses {
  param($targetInfo)
  $matches = @()
  foreach ($proc in Get-Process) {
    $procPath = Get-DesktopProcessPath $proc
    if ($targetInfo.Path -and $procPath -and $procPath -ieq $targetInfo.Path) {
      $matches += $proc
      continue
    }
    if ($targetInfo.ProcessName -and $proc.ProcessName -ieq $targetInfo.ProcessName) {
      $matches += $proc
    }
  }
  return $matches
}
`;
const POWERSHELL_PROCESS_HELPERS = String.raw`
function Get-DesktopProcessPath {
  param($process)
  if (-not $process) { return $null }
  try {
    if ($process.Path) { return $process.Path }
  } catch { }
  try {
    if ($process.MainModule -and $process.MainModule.FileName) {
      return $process.MainModule.FileName
    }
  } catch { }
  return $null
}
`;
const UI_AUTOMATION_HELPERS = String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName WindowsBase

$MenuItemCondition = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::MenuItem
);
$MenuBarCondition = New-Object System.Windows.Automation.OrCondition(
  (New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::MenuBar
  )),
  (New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Menu
  ))
);

function Get-AutomationElementFromHandle {
  param([IntPtr]$handle)
  if (-not $handle -or $handle -eq [IntPtr]::Zero) { return $null }
  try {
    return [System.Windows.Automation.AutomationElement]::FromHandle($handle)
  } catch {
    return $null
  }
}

function Find-MenuRoot {
  param($root)
  if (-not $root) { return $null }
  try {
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $MenuBarCondition)
  } catch {
    return $null
  }
}

function Get-MenuItemChildrenCollection {
  param($element)
  if (-not $element) { return $null }
  try {
    return $element.FindAll([System.Windows.Automation.TreeScope]::Children, $MenuItemCondition)
  } catch {
    return $null
  }
}

function Convert-AutomationCollectionToList {
  param($collection)
  $results = @()
  if (-not $collection) { return $results }
  for ($i = 0; $i -lt $collection.Count; $i++) {
    $results += $collection.Item($i)
  }
  return $results
}

function Expand-MenuItem {
  param($element)
  if (-not $element) { return $false }
  try {
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePatternIdentifiers]::Pattern)
    if ($pattern) {
      if ($pattern.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
        $pattern.Expand()
        Start-Sleep -Milliseconds 80
      }
      return $true
    }
  } catch { }
  return $false
}

function Invoke-MenuItem {
  param($element)
  if (-not $element) { return $false }
  try {
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePatternIdentifiers]::Pattern)
    if ($pattern) {
      $pattern.Invoke()
      return $true
    }
  } catch { }
  return $false
}

function Get-MenuItemName {
  param($element)
  if (-not $element) { return '' }
  try {
    $name = ($element.Current.Name | ForEach-Object { $_ }) -join ''
    if ($name) { return $name.Trim() }
  } catch { }
  return ''
}

function Get-MenuItemVisible {
  param($element)
  if (-not $element) { return $false }
  try {
    return -not $element.Current.IsOffscreen
  } catch {
    return $true
  }
}

function Find-MenuItemChild {
  param(
    $parent,
    [string]$name,
    [bool]$exactMatch,
    [bool]$includeHidden
  )
  if (-not $parent) { return $null }
  $children = Convert-AutomationCollectionToList (Get-MenuItemChildrenCollection $parent)
  if (-not $children -or $children.Count -eq 0) { return $null }
  $needle = if ($name) { $name.Trim() } else { '' }
  $needleLower = $needle.ToLowerInvariant()
  foreach ($child in $children) {
    if (-not $child) { continue }
    $childName = Get-MenuItemName $child
    if (-not $childName) { continue }
    if (-not $includeHidden -and -not (Get-MenuItemVisible $child)) {
      continue
    }
    if ($exactMatch) {
      if ($childName -eq $needle) {
        return $child
      }
    } else {
      if ($childName.ToLowerInvariant().Contains($needleLower)) {
        return $child
      }
    }
  }
  return $null
}

function Invoke-AutomationElementAtPoint {
  param([int]$x, [int]$y)
  $result = @{
    success = $false
    error = $null
    name = $null
    controlType = $null
  }
  try {
    $point = [System.Windows.Point]::new([double]$x, [double]$y)
    $element = [System.Windows.Automation.AutomationElement]::FromPoint($point)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    for ($depth = 0; $depth -lt 8 -and $element; $depth++) {
      try {
        $result.name = $element.Current.Name
        $result.controlType = $element.Current.ControlType.ProgrammaticName
      } catch { }
      try {
        $pattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePatternIdentifiers]::Pattern)
        if ($pattern) {
          $pattern.Invoke()
          $result.success = $true
          return $result
        }
      } catch { }
      try {
        $element = $walker.GetParent($element)
      } catch {
        $element = $null
      }
    }
    $result.error = 'No invokable automation element at point'
  } catch {
    $result.error = $_.Exception.Message
  }
  return $result
}

function Get-MenuStructureNodes {
  param(
    $parent,
    [int]$depth,
    [int]$maxDepth,
    $path,
    [bool]$includeDisabled,
    [bool]$includeHidden
  )
  $results = @()
  if (-not $parent) { return $results }
  $children = Convert-AutomationCollectionToList (Get-MenuItemChildrenCollection $parent)
  if (-not $children -or $children.Count -eq 0) { return $results }
  foreach ($child in $children) {
    if (-not $child) { continue }
    $title = Get-MenuItemName $child
    if (-not $title) {
      $title = '[untitled]'
    }
    $visible = Get-MenuItemVisible $child
    if (-not $includeHidden -and -not $visible) {
      continue
    }
    $enabled = $true
    try { $enabled = $child.Current.IsEnabled } catch { }
    if (-not $includeDisabled -and -not $enabled) {
      continue
    }
    $shortcut = ''
    try {
      if ($child.Current.AcceleratorKey) {
        $shortcut = $child.Current.AcceleratorKey
      } elseif ($child.Current.AccessKey) {
        $shortcut = $child.Current.AccessKey
      }
    } catch { }
    $currentPath = @()
    if ($path) { $currentPath += $path }
    $currentPath += $title
    $node = [PSCustomObject]@{
      title = $title
      enabled = $enabled
      visible = $visible
      shortcut = $shortcut
      path = $currentPath
      metadata = @{
        accelerator = (try { $child.Current.AcceleratorKey } catch { $null })
        accessKey = (try { $child.Current.AccessKey } catch { $null })
        automationId = (try { $child.Current.AutomationId } catch { $null })
        controlType = (try { $child.Current.ControlType.ProgrammaticName } catch { $null })
      }
      children = @()
    }
    if ($depth -lt $maxDepth) {
      Expand-MenuItem $child | Out-Null
      $node.children = Get-MenuStructureNodes $child ($depth + 1) $maxDepth $currentPath $includeDisabled $includeHidden
    }
    $results += $node
  }
  return $results
}
`;

/**
 * Windows-specific desktop automation implementation
 * Uses RobotJS for cross-platform native automation
 *
 * Note: RobotJS requires node-gyp and build tools
 * Install: npm install --save-optional @hurdlegroup/robotjs
 *
 * Alternative: Could use AutoHotkey via child_process
 */
export class WindowsDesktopAutomation implements IDesktopAutomation {
  private robot: any = null;
  private robotAvailable: boolean | null = null;
  private nativeInputAvailable: boolean | null = null;
  private cursorShapeRequest?: Promise<WindowsCursorShape>;
  private cursorShapeRetryAt = 0;
  private cursorSnapshotCache: WindowsCursorSnapshot | null = null;
  private cursorSnapshotPromise: Promise<WindowsCursorSnapshot> | null = null;
  private readonly persistentInputBridge = new PersistentPowerShellInputBridge(
    POWERSHELL_EXECUTABLE,
    `${USER32_PRIMER}\n${POWERSHELL_HELPERS}\nAdd-Type -AssemblyName System.Windows.Forms`,
    5000
  );

  private shouldSkipRobot(): boolean {
    return (
      process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_SUPERVISED_GENERATION === '1' ||
      process.env.AGLIT_DISABLE_ROBOTJS === '1'
    );
  }

  /**
   * Lazy-load RobotJS only on Windows
   * This prevents loading native modules on other platforms
   */
  private async getRobot(): Promise<any> {
    if (this.robot !== null) {
      return this.robot;
    }

    if (this.robotAvailable === false) {
      throw new Error(
        'RobotJS is not available. Install with: npm install --save-optional @hurdlegroup/robotjs'
      );
    }

    if (this.shouldSkipRobot()) {
      this.robotAvailable = false;
      throw new Error('RobotJS is disabled for this managed Windows runtime');
    }

    try {
      // Dynamic import to avoid loading on other platforms
      this.robot = require('@hurdlegroup/robotjs');
      this.robotAvailable = true;
      return this.robot;
    } catch (error) {
      this.robotAvailable = false;
      console.error('❌ [WindowsAutomation] Failed to load RobotJS:', error);
      throw new Error(
        'RobotJS is not installed or failed to load. ' +
          'Install with: npm install --save-optional @hurdlegroup/robotjs\n' +
          'See: https://github.com/hurdlegroup/robotjs#building'
      );
    }
  }

  private async tryGetRobot(): Promise<any | null> {
    if (this.shouldSkipRobot()) {
      return null;
    }
    try {
      return await this.getRobot();
    } catch (error) {
      console.warn('⚠️ [WindowsAutomation] Falling back to PowerShell input automation:', error);
      return null;
    }
  }

  private mapClickType(clickType: ClickType): 'left' | 'right' | 'double' {
    if (clickType === 'double') {
      return 'double';
    }
    if (clickType === 'right') {
      return 'right';
    }
    return 'left';
  }

  private async dispatchNativeInput(
    command: Parameters<typeof dispatchWinWebRtcInput>[0],
    options?: { waitForResponse?: boolean }
  ): Promise<void> {
    await dispatchWinWebRtcInput(command, undefined, options);
    this.nativeInputAvailable = true;
  }

  private async tryDispatchNativeInput(
    command: Parameters<typeof dispatchWinWebRtcInput>[0],
    options?: { waitForResponse?: boolean }
  ): Promise<boolean> {
    if (this.nativeInputAvailable === false) {
      return false;
    }
    try {
      await this.dispatchNativeInput(command, options);
      return true;
    } catch (error) {
      this.nativeInputAvailable = false;
      console.warn(
        '⚠️ [WindowsAutomation] Native input helper failed; falling back to PowerShell:',
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  async click(x: number, y: number, clickType: ClickType, holdMs: number = 0): Promise<void> {
    const robot = await this.tryGetRobot();

    const roundedX = Math.round(x);
    const roundedY = Math.round(y);
    const clickButton = clickType === 'right' ? 'right' : 'left';
    const clickCount = clickType === 'double' ? 2 : 1;
    // SendInput does not need the human-sized delays used by RobotJS. Those
    // sleeps were on the critical path of every managed Windows click and made
    // a single click 100ms slower than the macOS native helper.
    const holdDuration = Math.max(8, Math.round(holdMs));

    console.log('[WindowsAutomation] click:start', {
      x: roundedX,
      y: roundedY,
      clickType,
      clickButton,
      clickCount,
      holdDuration,
    });

    if (
      await this.tryDispatchNativeInput({
        type: 'click',
        x: roundedX,
        y: roundedY,
        clickType: this.mapClickType(clickType),
        holdMs: holdDuration,
      })
    ) {
      return;
    }

    const powerShellClickSucceeded = await this.runPowerShellUser32Script(String.raw`
$x = [Int32]${roundedX}
$y = [Int32]${roundedY}
$buttonDown = [uint32]${clickButton === 'right' ? 0x0008 : 0x0002}
$buttonUp = [uint32]${clickButton === 'right' ? 0x0010 : 0x0004}
[NativeAutomation.User32]::SetCursorPos($x, $y) | Out-Null
Set-AglitForegroundWindowAtPoint -x $x -y $y
for ($i = 0; $i -lt ${clickCount}; $i++) {
  Invoke-AglitMouseInput -flags @($buttonDown)
  Start-Sleep -Milliseconds ${holdDuration}
  Invoke-AglitMouseInput -flags @($buttonUp)
  if ($i -lt ${clickCount - 1}) { Start-Sleep -Milliseconds 70 }
}
`);
    if (powerShellClickSucceeded) {
      return;
    }
    if (!robot) {
      throw new Error('Windows PowerShell mouse_event automation failed during click');
    }

    // Move mouse to position first.
    robot.moveMouse(roundedX, roundedY);

    // Small delay to ensure mouse movement completes
    await new Promise(resolve => setTimeout(resolve, 20));

    for (let index = 0; index < clickCount; index += 1) {
      robot.mouseToggle('down', clickButton);
      await new Promise(resolve => setTimeout(resolve, holdDuration));
      robot.mouseToggle('up', clickButton);
      if (index < clickCount - 1) {
        await new Promise(resolve => setTimeout(resolve, 70));
      }
    }

    console.log('[WindowsAutomation] click:done', {
      x: roundedX,
      y: roundedY,
      clickType,
      clickButton,
      clickCount,
    });
  }

  async keyEvent(
    key: string,
    direction: 'down' | 'up',
    modifiers?: KeyModifierState
  ): Promise<void> {
    const robot = await this.tryGetRobot();
    const normalizedKey = this.normalizeRobotKey(key);
    const normalizedModifiers = this.normalizeRobotModifiers(modifiers);
    if (
      await this.tryDispatchNativeInput({
        type: 'key',
        key: normalizedKey,
        keyEvent: direction,
        modifiers: {
          shift: modifiers?.shift,
          control: modifiers?.control,
          option: modifiers?.option,
          command: modifiers?.command,
        },
      })
    ) {
      return;
    }
    if (!robot) {
      if (direction === 'up') {
        return;
      }
      const sendKeys = this.toPowerShellSendKeys(normalizedKey, normalizedModifiers);
      await this.requirePowerShellSuccess(this.runPowerShellSendKeys(sendKeys), 'keyEvent');
      return;
    }
    if (normalizedModifiers.length > 0) {
      robot.keyToggle(normalizedKey, direction, normalizedModifiers);
      return;
    }
    robot.keyToggle(normalizedKey, direction);
  }

  async type(text: string, delay: number = 0): Promise<void> {
    const robot = await this.tryGetRobot();

    if (delay <= 0 && (await this.tryDispatchNativeInput({ type: 'type', text }))) {
      return;
    }

    if (!robot) {
      if (delay > 0) {
        for (const char of text) {
          await this.requirePowerShellSuccess(this.runPowerShellUnicodeText(char), 'type');
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        return;
      }
      await this.requirePowerShellSuccess(this.runPowerShellUnicodeText(text), 'type');
      return;
    }

    if (delay > 0) {
      // Type character by character with delay
      for (const char of text) {
        robot.typeString(char);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } else {
      // Type all at once
      robot.typeString(text);
    }
  }

  async moveCursor(x: number, y: number): Promise<void> {
    if (
      await this.tryDispatchNativeInput(
        { type: 'move', x: Math.round(x), y: Math.round(y) },
        { waitForResponse: false }
      )
    ) {
      return;
    }
    const robot = await this.tryGetRobot();
    if (!robot) {
      // Cursor moves are the hot path. Do not wait for PowerShell acks or they
      // serialize behind every remote pointer sample and make Windows feel stuck.
      this.persistentInputBridge.enqueueCoalesced(String.raw`
[NativeAutomation.User32]::SetCursorPos([Int32]${Math.round(x)}, [Int32]${Math.round(y)}) | Out-Null
`);
      return;
    }
    robot.moveMouse(x, y);
  }

  async mouseDown(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    const robot = await this.tryGetRobot();
    const roundedX = Math.round(x);
    const roundedY = Math.round(y);
    const clickButton = clickType === 'right' ? 'right' : 'left';
    if (
      await this.tryDispatchNativeInput({
        type: 'mouseDown',
        x: roundedX,
        y: roundedY,
        clickType: this.mapClickType(clickType),
      })
    ) {
      return;
    }
    const powerShellMouseDownSucceeded = await this.runPowerShellUser32Script(String.raw`
[NativeAutomation.User32]::SetCursorPos([Int32]${roundedX}, [Int32]${roundedY}) | Out-Null
Set-AglitForegroundWindowAtPoint -x ([Int32]${roundedX}) -y ([Int32]${roundedY})
Invoke-AglitMouseInput -flags @([uint32]${clickButton === 'right' ? 0x0008 : 0x0002})
`);
    if (powerShellMouseDownSucceeded) {
      return;
    }
    if (!robot) {
      throw new Error('Windows PowerShell mouse_event automation failed during mouseDown');
    }
    robot.moveMouse(roundedX, roundedY);
    robot.mouseToggle('down', clickButton);
  }

  async mouseDrag(x: number, y: number): Promise<void> {
    if (
      await this.tryDispatchNativeInput(
        { type: 'mouseDrag', x: Math.round(x), y: Math.round(y), clickType: 'left' },
        { waitForResponse: false }
      )
    ) {
      return;
    }
    await this.moveCursor(x, y);
  }

  async mouseUp(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    const robot = await this.tryGetRobot();
    const roundedX = Math.round(x);
    const roundedY = Math.round(y);
    const clickButton = clickType === 'right' ? 'right' : 'left';
    if (
      await this.tryDispatchNativeInput({
        type: 'mouseUp',
        x: roundedX,
        y: roundedY,
        clickType: this.mapClickType(clickType),
      })
    ) {
      return;
    }
    const powerShellMouseUpSucceeded = await this.runPowerShellUser32Script(String.raw`
[NativeAutomation.User32]::SetCursorPos([Int32]${roundedX}, [Int32]${roundedY}) | Out-Null
Set-AglitForegroundWindowAtPoint -x ([Int32]${roundedX}) -y ([Int32]${roundedY})
Invoke-AglitMouseInput -flags @([uint32]${clickButton === 'right' ? 0x0010 : 0x0004})
`);
    if (powerShellMouseUpSucceeded) {
      return;
    }
    if (!robot) {
      throw new Error('Windows PowerShell mouse_event automation failed during mouseUp');
    }
    robot.moveMouse(roundedX, roundedY);
    robot.mouseToggle('up', clickButton);
  }

  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    const robot = await this.tryGetRobot();

    // RobotJS scrollMouse takes (x, y) where positive y is down
    const vertical = direction === 'up' || direction === 'down';
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const scrollAmount = Math.abs(amount) * sign;
    if (
      await this.tryDispatchNativeInput(
        {
          type: 'scroll',
          deltaX: vertical ? 0 : scrollAmount,
          deltaY: vertical ? scrollAmount : 0,
        },
        { waitForResponse: false }
      )
    ) {
      return;
    }

    if (!robot) {
      const wheelFlag = vertical ? 0x0800 : 0x01000;
      const wheelDelta = -scrollAmount * 120;
      await this.requirePowerShellSuccess(
        this.runPowerShellUser32Script(String.raw`
[NativeAutomation.User32]::mouse_event([uint32]${wheelFlag}, 0, 0, [Int32]${wheelDelta}, [UIntPtr]::Zero)
`),
        'scroll'
      );
      return;
    }

    if (vertical) {
      robot.scrollMouse(0, scrollAmount);
    } else {
      robot.scrollMouse(scrollAmount, 0);
    }
  }

  async touchpadExpand(): Promise<void> {
    throw new Error('Touchpad expand gesture is only available on macOS.');
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    const robot = await this.tryGetRobot();
    const startX = Math.round(fromX);
    const startY = Math.round(fromY);
    const endX = Math.round(toX);
    const endY = Math.round(toY);

    if (!robot) {
      const steps = 12;
      const moveStatements = Array.from({ length: steps }, (_, index) => {
        const progress = (index + 1) / steps;
        const x = Math.round(startX + (endX - startX) * progress);
        const y = Math.round(startY + (endY - startY) * progress);
        return `[NativeAutomation.User32]::SetCursorPos([Int32]${x}, [Int32]${y}) | Out-Null
Start-Sleep -Milliseconds 16`;
      }).join('\n');
      await this.requirePowerShellSuccess(
        this.runPowerShellUser32Script(String.raw`
$fromX = [Int32]${startX}
$fromY = [Int32]${startY}
[NativeAutomation.User32]::SetCursorPos($fromX, $fromY) | Out-Null
Start-Sleep -Milliseconds 20
[NativeAutomation.User32]::mouse_event([uint32]0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 50
${moveStatements}
Start-Sleep -Milliseconds 50
[NativeAutomation.User32]::mouse_event([uint32]0x0004, 0, 0, 0, [UIntPtr]::Zero)
`),
        'drag'
      );
      return;
    }

    robot.moveMouse(startX, startY);
    await new Promise(resolve => setTimeout(resolve, 10));

    robot.mouseToggle('down', 'left');
    await new Promise(resolve => setTimeout(resolve, 50));

    const steps = 12;
    for (let index = 1; index <= steps; index += 1) {
      const progress = index / steps;
      robot.moveMouse(
        Math.round(startX + (endX - startX) * progress),
        Math.round(startY + (endY - startY) * progress)
      );
      await new Promise(resolve => setTimeout(resolve, 16));
    }
    await new Promise(resolve => setTimeout(resolve, 50));

    robot.mouseToggle('up', 'left');
  }

  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    try {
      const filter = buildWindowsAppEnumerationFilter(appIdentifier);
      const enumerated = await enumerateWindows(filter);
      return enumerated.map((window, index) => {
        const rawId = typeof window.id === 'string' ? window.id : String(window.id ?? '');
        const numericIdMatch = rawId.match(/window:(\d+):/);
        const numericId = numericIdMatch ? Number(numericIdMatch[1]) : Number(rawId);
        const resolvedId = Number.isFinite(numericId) ? numericId : index;
        return {
          id: resolvedId,
          numericId: Number.isFinite(numericId) ? numericId : undefined,
          title: window.title || window.appName || window.ownerName || window.appId,
          appId: window.appId,
          ownerName: window.ownerName || window.appName,
          ownerPath: undefined,
          ownerProcessId: window.pid,
          bounds: window.bounds ?? { x: 0, y: 0, width: 0, height: 0 },
          isFrontmost: window.isFrontmost ?? index === 0,
          memoryUsage: undefined,
          platform: 'windows',
        };
      });
    } catch (error) {
      console.error('❌ [WindowsAutomation] Failed to list windows:', error);
      return [];
    }
  }

  async inspectWindowHandle(windowId: number): Promise<DesktopWindow | null> {
    if (!Number.isFinite(windowId) || windowId <= 0) {
      return null;
    }
    const hwnd = Math.trunc(windowId);
    const response = await this.runPowerShellJson<{
      ok?: boolean;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      pid?: number;
      visible?: boolean;
      appId?: string;
      ownerName?: string;
      title?: string;
      isFrontmost?: boolean;
    }>(
      String.raw`
$ProgressPreference = 'SilentlyContinue'
$handle = [IntPtr][Int64]${hwnd}
$rect = New-Object NativeAutomation.User32+RECT
$isWindow = $false
try {
  $isWindow = [NativeAutomation.User32]::IsWindow($handle)
} catch {
  $isWindow = $false
}
if ($handle -eq [IntPtr]::Zero -or -not $isWindow) {
  @{ ok = $false; reason = 'not-a-window' } | ConvertTo-Json -Compress
} elseif (-not [NativeAutomation.User32]::GetWindowRect($handle, [ref]$rect)) {
  @{ ok = $false; reason = 'no-rect' } | ConvertTo-Json -Compress
} else {
  $ownerPid = 0
  [NativeAutomation.User32]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null
  $owner = Get-Process -Id $ownerPid -ErrorAction Stop
  $title = New-Object System.Text.StringBuilder 1024
  [NativeAutomation.User32]::GetWindowText($handle, $title, $title.Capacity) | Out-Null
  @{
    ok = $true
    pid = $ownerPid
    appId = $owner.Path
    ownerName = $owner.ProcessName
    title = $title.ToString()
    isFrontmost = [NativeAutomation.User32]::GetForegroundWindow() -eq $handle
    x = $rect.Left
    y = $rect.Top
    width = [Math]::Abs($rect.Right - $rect.Left)
    height = [Math]::Abs($rect.Bottom - $rect.Top)
    visible = [NativeAutomation.User32]::IsWindowVisible($handle)
  } | ConvertTo-Json -Compress
}
`
    );
    if (!response?.ok || !response.appId || !response.pid) {
      return null;
    }
    const width = Number(response.width);
    const height = Number(response.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return null;
    }
    return {
      id: hwnd,
      numericId: hwnd,
      title: response.title ?? '',
      appId: response.appId,
      ownerName: response.ownerName ?? '',
      ownerProcessId: response.pid,
      bounds: {
        x: Number(response.x) || 0,
        y: Number(response.y) || 0,
        width: Math.max(1, width),
        height: Math.max(1, height),
      },
      isFrontmost: Boolean(response.isFrontmost),
      platform: 'windows',
    };
  }

  async focusWindow(
    handle: number,
    _appIdentifier: string,
    _processName?: string,
    processId?: number
  ): Promise<boolean> {
    if (process.platform !== 'win32' || !Number.isSafeInteger(handle) || handle <= 0) {
      return false;
    }

    // Inspect the exact HWND even when hidden. Never infer ownership from the
    // requested app, or substitute another window when the HWND was recycled.
    const target = await this.inspectWindowHandle(handle);
    const expectedIdentity = _appIdentifier.trim().replace(/\//g, '\\').toLowerCase();
    const actualIdentity = target?.appId?.replace(/\//g, '\\').toLowerCase();
    const identityMatches = expectedIdentity.includes('\\')
      ? actualIdentity === expectedIdentity
      : [actualIdentity?.split('\\').pop(), target?.ownerName?.toLowerCase()].includes(expectedIdentity);
    if (
      !target?.ownerProcessId ||
      !identityMatches ||
      (processId !== undefined && target.ownerProcessId !== processId)
    ) {
      return false;
    }

    // Keep bounded activation synchronization separate from the persistent
    // click/key worker. Do not replay an uncertain activation.
    return this.runPowerShell(this.buildUser32Script(String.raw`
$handle = [System.IntPtr]::new([Int64]${handle});
$targetPid = 0
if (-not [NativeAutomation.User32]::IsWindow($handle)) { exit 1 }
[NativeAutomation.User32]::GetWindowThreadProcessId($handle, [ref]$targetPid) | Out-Null
if ($targetPid -ne ${target.ownerProcessId}) { exit 1 }
# ShowWindow ignores its first state argument when this helper was started with
# windowsHide (STARTUPINFO SW_HIDE). Async honors the requested target state.
if ([NativeAutomation.User32]::IsIconic($handle)) {
  [NativeAutomation.User32]::ShowWindowAsync($handle, 9) | Out-Null
} else {
  [NativeAutomation.User32]::ShowWindowAsync($handle, 5) | Out-Null
}
for ($visibleAttempt = 0; $visibleAttempt -lt 20 -and -not [NativeAutomation.User32]::IsWindowVisible($handle); $visibleAttempt++) {
  Start-Sleep -Milliseconds 25
}
[NativeAutomation.User32]::BringWindowToTop($handle) | Out-Null
[NativeAutomation.User32]::SetForegroundWindow($handle) | Out-Null
# Cross-thread activation finishes when the original window processes its queue.
# WM_NULL waits for that completion without joining another process's input queue.
$activationResult = [System.IntPtr]::Zero
if ([NativeAutomation.User32]::SendMessageTimeout($handle, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero, 2, 5000, [ref]$activationResult) -eq [System.IntPtr]::Zero) { exit 1 }
$finalForeground = [NativeAutomation.User32]::GetForegroundWindow()
$finalPid = 0
[NativeAutomation.User32]::GetWindowThreadProcessId($handle, [ref]$finalPid) | Out-Null
if ($finalPid -ne ${target.ownerProcessId} -or $finalForeground -ne $handle -or -not [NativeAutomation.User32]::IsWindowVisible($handle)) {
  exit 1
}
`));
  }

  async setWindowBounds(
    windowId: number,
    appId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    if (process.platform !== 'win32') {
      return false;
    }

    const handle = await this.resolveWindowHandle(windowId, appId);
    if (handle === null) {
      console.warn('⚠️ [WindowsAutomation] No matching window handle found to update bounds');
      return false;
    }

    return this.runPowerShellUser32Script(String.raw`
$handle = [System.IntPtr]::new([Int64]${handle});
if ($handle -eq [System.IntPtr]::Zero) { exit 1 }
$result = [NativeAutomation.User32]::MoveWindow(
  $handle,
  [Int32]${bounds.x},
  [Int32]${bounds.y},
  [Int32]${bounds.width},
  [Int32]${bounds.height},
  $true
);
if (-not $result) { exit 1 }
`);
  }

  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    if (process.platform !== 'win32') {
      return false;
    }
    if (!request.menuPath || request.menuPath.length === 0) {
      throw new Error('Menu selection requires a non-empty menuPath on Windows');
    }

    const handle = await this.resolveWindowHandle(
      request.focusWindowId,
      request.appId ?? request.processName,
      request.processName
    );
    if (handle === null) {
      console.warn('⚠️ [WindowsAutomation] Unable to resolve window handle for menu selection');
      return false;
    }

    const menuPathJson = JSON.stringify(request.menuPath);
    const sanitizedPath = this.escapeForPowerShellLiteral(menuPathJson);
    const script = String.raw`
$Result = @{ success = $false; error = $null }
try {
  $handle = [IntPtr]${handle};
  if ($handle -eq [IntPtr]::Zero) { throw "Invalid window handle" }
  [NativeAutomation.User32]::SetForegroundWindow($handle) | Out-Null
  $root = Get-AutomationElementFromHandle $handle
  if (-not $root) { throw "Failed to resolve automation root" }
  $menuRoot = Find-MenuRoot $root
  if (-not $menuRoot) { throw "Menu bar not found" }
  $rawPath = ConvertFrom-Json '${sanitizedPath}';
  if (-not $rawPath) { throw "Menu path empty" }
  $segments = @()
  foreach ($item in $rawPath) {
    if (-not $item) { continue }
    $segments += [string]$item
  }
  if ($segments.Count -eq 0) { throw "Menu path empty" }
  $includeHidden = ${request.includeHidden ? '$true' : '$false'};
  $exactMatch = ${request.exactMatch === false ? '$false' : '$true'};
  $current = $menuRoot
  for ($i = 0; $i -lt $segments.Count; $i++) {
    $segment = $segments[$i];
    $match = Find-MenuItemChild $current $segment $exactMatch $includeHidden
    if (-not $match) {
      throw "Menu segment '$segment' not found"
    }
    $isLast = ($i -eq $segments.Count - 1)
    if (-not $isLast) {
      Expand-MenuItem $match | Out-Null
    }
    $current = $match
  }
  if (-not (Invoke-MenuItem $current)) {
    throw "Menu item does not support invoke"
  }
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;
    const response = await this.runUiAutomationJson<{ success: boolean; error?: string }>(
      script,
      8000
    );
    if (!response?.success) {
      if (response?.error) {
        console.warn('⚠️ [WindowsAutomation] Menu selection failed:', response.error);
      }
      return false;
    }
    return true;
  }

  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    if (process.platform !== 'win32') {
      return [];
    }

    const handle = await this.resolveWindowHandle(
      undefined,
      request.appId ?? request.processName,
      request.processName
    );
    if (handle === null) {
      console.warn('⚠️ [WindowsAutomation] Unable to resolve window handle for menu inspection');
      return [];
    }

    const maxDepth = Math.max(1, Math.min(request.maxDepth ?? 3, 6));
    const includeDisabled = request.includeDisabled ? '$true' : '$false';
    const includeHidden = request.includeHidden ? '$true' : '$false';
    const script = String.raw`
$Result = @{ success = $false; error = $null; items = @() }
try {
  $handle = [IntPtr]${handle};
  if ($handle -eq [IntPtr]::Zero) { throw "Invalid window handle" }
  [NativeAutomation.User32]::SetForegroundWindow($handle) | Out-Null
  $root = Get-AutomationElementFromHandle $handle
  if (-not $root) { throw "Failed to resolve automation root" }
  $menuRoot = Find-MenuRoot $root
  if (-not $menuRoot) { throw "Menu bar not found" }
  $Result.items = Get-MenuStructureNodes $menuRoot 0 ${maxDepth} @() ${includeDisabled} ${includeHidden}
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;
    type MenuStructureResult = { success: boolean; items?: MenuItemNode[]; error?: string };
    const response = await this.runUiAutomationJson<MenuStructureResult>(script, 8000);
    if (!response?.success) {
      if (response?.error) {
        console.warn('⚠️ [WindowsAutomation] Menu inspection failed:', response.error);
      }
      return [];
    }
    return response.items ?? [];
  }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse | null> {
    if (process.platform !== 'win32') {
      return null;
    }

    const appId = request.appId?.trim();
    if (!appId) {
      return {
        success: false,
        message: 'appId is required to inspect the accessibility tree.',
      };
    }

    const handle = await this.resolveWindowHandle(
      request.windowId,
      request.appId ?? request.processName,
      request.processName
    );
    if (handle === null) {
      return {
        success: false,
        appId,
        message: 'Unable to resolve window handle for accessibility inspection.',
      };
    }

    const maxDepth = Math.max(1, Math.min(request.maxDepth ?? 3, 6));
    const includeAttributes = request.includeAttributes !== false ? '$true' : '$false';
    const script = String.raw`
$Result = @{ success = $false; error = $null; tree = $null; windowId = $null }
try {
  $handle = [IntPtr]${handle};
  if ($handle -eq [IntPtr]::Zero) { throw "Invalid window handle" }
  $root = Get-AutomationElementFromHandle $handle
  if (-not $root) { throw "Failed to resolve automation root" }

  function Convert-Element {
    param($element, [int]$depth, [int]$maxDepth, [bool]$includeAttributes)
    if (-not $element) { return $null }
    $name = ''
    $automationId = ''
    $controlType = ''
    $helpText = ''
    $enabled = $null
    $bounding = $null
    $value = $null
    try { $name = $element.Current.Name } catch { }
    try { $automationId = $element.Current.AutomationId } catch { }
    try { $controlType = $element.Current.ControlType.ProgrammaticName } catch { }
    try { $helpText = $element.Current.HelpText } catch { }
    try { $enabled = $element.Current.IsEnabled } catch { }
    try {
      $rect = $element.Current.BoundingRectangle
      $bounding = @{
        x = [int]$rect.X
        y = [int]$rect.Y
        width = [int]$rect.Width
        height = [int]$rect.Height
      }
    } catch { }
    if ($includeAttributes) {
      try {
        $pattern = $element.GetCurrentPattern([System.Windows.Automation.ValuePatternIdentifiers]::Pattern)
        if ($pattern) { $value = $pattern.Current.Value }
      } catch { }
    }

    $node = [PSCustomObject]@{
      role = if ($controlType) { $controlType } else { $null }
      subrole = $null
      title = if ($name) { $name } else { $null }
      description = if ($includeAttributes -and $helpText) { $helpText } else { $null }
      help = if ($includeAttributes -and $helpText) { $helpText } else { $null }
      identifier = if ($includeAttributes -and $automationId) { $automationId } else { $null }
      value = if ($includeAttributes -and $value) { $value } else { $null }
      enabled = if ($enabled -ne $null) { [bool]$enabled } else { $null }
      frame = $bounding
      children = @()
    }

    if ($depth -lt $maxDepth) {
      try {
        $children = $element.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        for ($i = 0; $i -lt $children.Count; $i++) {
          $child = $children.Item($i)
          $childNode = Convert-Element $child ($depth + 1) $maxDepth $includeAttributes
          if ($childNode) { $node.children += $childNode }
        }
      } catch { }
    }

    return $node
  }

  $Result.tree = Convert-Element $root 0 ${maxDepth} ${includeAttributes}
  $Result.windowId = [Int64]$handle
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;

    const response = await this.runUiAutomationJson<AccessibilityTreeResponse>(script, 12000);
    if (!response?.success) {
      return {
        success: false,
        appId,
        windowId: handle ?? undefined,
        message: response?.error ?? 'Failed to inspect accessibility tree.',
        error: response?.error,
      };
    }
    return {
      success: true,
      appId,
      windowId: response.windowId ?? handle ?? undefined,
      tree: response.tree ?? null,
    };
  }

  async typeToProcess(
    pid: number,
    text: string,
    options?: { charDelayMs?: number; pressEnter?: boolean; windowNumber?: number }
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Windows background input not available on this platform.' };
    }

    const sanitizedText = this.escapeForPowerShellLiteral(text ?? '');
    const charDelay = Math.max(0, Math.min(options?.charDelayMs ?? 0, 200));
    const pressEnter = options?.pressEnter ? '$true' : '$false';
    const windowNumber = Number(options?.windowNumber);
    if (!Number.isSafeInteger(windowNumber) || windowNumber <= 0) {
      return {
        success: false,
        error: 'Windows background typing requires an exact window handle.',
      };
    }
    const script = String.raw`
$Result = @{ success = $false; error = $null }
try {
  Get-Process -Id ${pid} -ErrorAction Stop | Out-Null
  $handle = [IntPtr]${windowNumber}
  $ownerPid = 0
  [NativeAutomation.User32]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null
  if ($ownerPid -ne ${pid}) {
    throw "Window ${windowNumber} is not owned by PID ${pid}"
  }
  $WM_CHAR = 0x0102
  $WM_KEYDOWN = 0x0100
  $WM_KEYUP = 0x0101
  $VK_RETURN = 0x0D
  $chars = [char[]]'${sanitizedText}'
  foreach ($ch in $chars) {
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_CHAR, [IntPtr][int][char]$ch, [IntPtr]0)) {
      throw "Window ${windowNumber} rejected background text input"
    }
    if (${charDelay} -gt 0) { Start-Sleep -Milliseconds ${charDelay} }
  }
  if (${pressEnter}) {
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYDOWN, [IntPtr]$VK_RETURN, [IntPtr]0)) { throw "Window ${windowNumber} rejected Enter key down" }
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_CHAR, [IntPtr]$VK_RETURN, [IntPtr]0)) { throw "Window ${windowNumber} rejected Enter character" }
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYUP, [IntPtr]$VK_RETURN, [IntPtr]0)) { throw "Window ${windowNumber} rejected Enter key up" }
  }
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;

    const response = await this.runPowerShellJson<{ success: boolean; error?: string }>(
      script,
      8000
    );
    if (!response?.success) {
      return { success: false, error: response?.error ?? 'Failed to type in background process.' };
    }
    return { success: true };
  }

  async clickInProcess(
    pid: number,
    x: number,
    y: number,
    clickType: ClickType = 'left'
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Windows background input not available on this platform.' };
    }

    const safeX = Math.round(x);
    const safeY = Math.round(y);
    const button = clickType === 'right' ? 'right' : 'left';
    const isDouble = clickType === 'double';
    const script = String.raw`
$Result = @{ success = $false; error = $null }
try {
  $proc = Get-Process -Id ${pid} -ErrorAction Stop
  $handle = $proc.MainWindowHandle
  if ($handle -eq 0) { throw "No main window handle for PID ${pid}" }
  $WM_MOUSEMOVE = 0x0200
  $WM_LBUTTONDOWN = 0x0201
  $WM_LBUTTONUP = 0x0202
  $WM_RBUTTONDOWN = 0x0204
  $WM_RBUTTONUP = 0x0205
  $point = New-Object NativeAutomation.User32+POINT
  $point.X = ${safeX}
  $point.Y = ${safeY}
  [NativeAutomation.User32]::ScreenToClient([IntPtr]$handle, [ref]$point) | Out-Null
  $cx = [int]$point.X
  $cy = [int]$point.Y
  $lParam = ([int]$cy -shl 16) -bor ($cx -band 0xFFFF)
  $downMsg = if ('${button}' -eq 'right') { $WM_RBUTTONDOWN } else { $WM_LBUTTONDOWN }
  $upMsg = if ('${button}' -eq 'right') { $WM_RBUTTONUP } else { $WM_LBUTTONUP }
  [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $WM_MOUSEMOVE, [IntPtr]0, [IntPtr]$lParam) | Out-Null
  [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $downMsg, [IntPtr]0, [IntPtr]$lParam) | Out-Null
  [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $upMsg, [IntPtr]0, [IntPtr]$lParam) | Out-Null
  if (${isDouble ? '$true' : '$false'}) {
    Start-Sleep -Milliseconds 50
    [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $downMsg, [IntPtr]0, [IntPtr]$lParam) | Out-Null
    [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $upMsg, [IntPtr]0, [IntPtr]$lParam) | Out-Null
  }
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;

    const response = await this.runPowerShellJson<{ success: boolean; error?: string }>(
      script,
      8000
    );
    if (!response?.success) {
      return { success: false, error: response?.error ?? 'Failed to click in process.' };
    }
    return { success: true };
  }

  async scrollInProcess(
    pid: number,
    amount: number,
    direction: 'up' | 'down' | 'left' | 'right'
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Windows background input not available on this platform.' };
    }

    const safeAmount = Math.max(1, Math.min(Math.abs(Math.round(amount)), 100));
    const vertical = direction === 'up' || direction === 'down';
    const delta = (direction === 'up' || direction === 'left' ? 1 : -1) * safeAmount * 120;
    const script = String.raw`
$Result = @{ success = $false; error = $null }
try {
  $proc = Get-Process -Id ${pid} -ErrorAction Stop
  $handle = $proc.MainWindowHandle
  if ($handle -eq 0) { throw "No main window handle for PID ${pid}" }
  $WM_MOUSEWHEEL = 0x020A
  $WM_MOUSEHWHEEL = 0x020E
  $point = New-Object NativeAutomation.User32+POINT
  $point.X = 0
  $point.Y = 0
  $lParam = ([int]$point.Y -shl 16) -bor ($point.X -band 0xFFFF)
  $wParam = ([int]${delta} -shl 16) -bor 0
  $msg = if (${vertical ? '$true' : '$false'}) { $WM_MOUSEWHEEL } else { $WM_MOUSEHWHEEL }
  [NativeAutomation.User32]::PostMessage([IntPtr]$handle, $msg, [IntPtr]$wParam, [IntPtr]$lParam) | Out-Null
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;

    const response = await this.runPowerShellJson<{ success: boolean; error?: string }>(
      script,
      8000
    );
    if (!response?.success) {
      return { success: false, error: response?.error ?? 'Failed to scroll in process.' };
    }
    return { success: true };
  }

  async sendKeyToProcess(
    pid: number,
    keyCode: number,
    options?: {
      shift?: boolean;
      control?: boolean;
      option?: boolean;
      command?: boolean;
      windowNumber?: number;
    }
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Windows background input not available on this platform.' };
    }

    const vk = Math.max(0, Math.min(Number(keyCode) || 0, 255));
    const windowNumber = Number(options?.windowNumber);
    if (!Number.isSafeInteger(windowNumber) || windowNumber <= 0) {
      return {
        success: false,
        error: 'Windows background key input requires an exact window handle.',
      };
    }
    const script = String.raw`
$Result = @{ success = $false; error = $null }
try {
  Get-Process -Id ${pid} -ErrorAction Stop | Out-Null
  $handle = [IntPtr]${windowNumber}
  $ownerPid = 0
  [NativeAutomation.User32]::GetWindowThreadProcessId($handle, [ref]$ownerPid) | Out-Null
  if ($ownerPid -ne ${pid}) { throw "Window ${windowNumber} is not owned by PID ${pid}" }
  $WM_KEYDOWN = 0x0100
  $WM_KEYUP = 0x0101
  $modifiers = @()
  if (${options?.shift ? '$true' : '$false'}) { $modifiers += 0x10 }
  if (${options?.control ? '$true' : '$false'}) { $modifiers += 0x11 }
  if (${options?.option ? '$true' : '$false'}) { $modifiers += 0x12 }
  if (${options?.command ? '$true' : '$false'}) { $modifiers += 0x5B }
  foreach ($mod in $modifiers) {
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYDOWN, [IntPtr]$mod, [IntPtr]0)) { throw "Window ${windowNumber} rejected modifier key down" }
  }
  if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYDOWN, [IntPtr]${vk}, [IntPtr]0)) { throw "Window ${windowNumber} rejected key down" }
  if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYUP, [IntPtr]${vk}, [IntPtr]0)) { throw "Window ${windowNumber} rejected key up" }
  foreach ($mod in ($modifiers | Sort-Object -Descending)) {
    if (-not [NativeAutomation.User32]::PostMessage($handle, $WM_KEYUP, [IntPtr]$mod, [IntPtr]0)) { throw "Window ${windowNumber} rejected modifier key up" }
  }
  $Result.success = $true
} catch {
  $Result.error = $_.Exception.Message
}
$Result | ConvertTo-Json -Compress
`;

    const response = await this.runPowerShellJson<{ success: boolean; error?: string }>(
      script,
      8000
    );
    if (!response?.success) {
      return { success: false, error: response?.error ?? 'Failed to send key to process.' };
    }
    return { success: true };
  }

  async getPidByBundleId(appId: string): Promise<number | null> {
    if (process.platform !== 'win32') {
      return null;
    }

    const identifier = (appId || '').trim();
    if (!identifier) {
      return null;
    }

    const sanitized = this.escapeForPowerShellLiteral(identifier);
    const script = String.raw`
$Result = @{ pid = $null }
try {
  $targetInfo = Get-DesktopAutomationTargetInfo '${sanitized}'
  $matches = Find-DesktopAutomationProcesses $targetInfo
  if ($matches -and $matches.Length -gt 0) {
    $Result.pid = $matches[0].Id
  }
} catch { }
$Result | ConvertTo-Json -Compress
`;
    const response = await this.runPowerShellJson<{ pid?: number | null }>(script, 5000);
    const pid = response?.pid;
    return typeof pid === 'number' && Number.isFinite(pid) ? pid : null;
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    // Pointer dispatch calls this for every display-relative event. In the
    // native app, use the live topology instead of spawning PowerShell and
    // loading Windows.Forms on every hover, click and drag sample.
    try {
      const { screen } = require('electron') as typeof import('electron');
      if (screen) {
        const primaryId = screen.getPrimaryDisplay().id;
        const displays = screen.getAllDisplays().sort((left, right) => {
          if ((left.id === primaryId) !== (right.id === primaryId)) {
            return left.id === primaryId ? -1 : 1;
          }
          return String(left.id).localeCompare(String(right.id), undefined, { numeric: true });
        });
        if (displays.length > 0) {
          return displays.map((display, index) => {
            // Native Windows input uses physical pixels; Electron bounds are
            // DIP coordinates, including on mixed-DPI and negative-origin screens.
            const bounds = screen.dipToScreenRect(null, display.bounds);
            return {
              id: String(index + 1),
              resolution: `${bounds.width}x${bounds.height}`,
              primary: display.id === primaryId,
              bounds,
            };
          });
        }
      }
    } catch {
      // Non-Electron API processes retain the native PowerShell fallback.
    }
    try {
      const screenDisplays = await this.runPowerShellJsonWithoutUser32<
        Array<{
          id?: string;
          resolution?: string;
          primary?: boolean;
          bounds?: {
            x?: number;
            y?: number;
            width?: number;
            height?: number;
          };
        }>
      >(String.raw`
Add-Type -AssemblyName System.Windows.Forms
$screens = @([System.Windows.Forms.Screen]::AllScreens | Sort-Object @{Expression = { -not $_.Primary }}, DeviceName)
$result = New-Object System.Collections.Generic.List[object]
for ($index = 0; $index -lt $screens.Count; $index++) {
  $screen = $screens[$index]
  $bounds = $screen.Bounds
  $ordinal = $index + 1
  $result.Add([pscustomobject]@{
    id = [string]$ordinal
    resolution = ("{0}x{1}" -f [int]$bounds.Width, [int]$bounds.Height)
    primary = [bool]$screen.Primary
    bounds = [pscustomobject]@{
      x = [int]$bounds.X
      y = [int]$bounds.Y
      width = [int]$bounds.Width
      height = [int]$bounds.Height
    }
  }) | Out-Null
}
ConvertTo-Json -InputObject @($result.ToArray()) -Depth 5 -Compress
`);
      const normalizedDisplays = Array.isArray(screenDisplays)
        ? screenDisplays
            .map((display, index): DisplayInfo | null => {
              const bounds = display?.bounds;
              const width = Number(bounds?.width);
              const height = Number(bounds?.height);
              if (
                !Number.isFinite(width) ||
                width <= 0 ||
                !Number.isFinite(height) ||
                height <= 0
              ) {
                return null;
              }
              const x = Number(bounds?.x);
              const y = Number(bounds?.y);
              return {
                id:
                  typeof display.id === 'string' && display.id.trim().length > 0
                    ? display.id.trim()
                    : String(index + 1),
                resolution:
                  typeof display.resolution === 'string' && display.resolution.trim().length > 0
                    ? display.resolution.trim()
                    : `${Math.round(width)}x${Math.round(height)}`,
                primary: Boolean(display.primary),
                bounds: {
                  x: Number.isFinite(x) ? Math.round(x) : 0,
                  y: Number.isFinite(y) ? Math.round(y) : 0,
                  width: Math.round(width),
                  height: Math.round(height),
                },
              };
            })
            .filter((display): display is DisplayInfo => display !== null)
        : [];
      if (normalizedDisplays.length > 0) {
        return normalizedDisplays;
      }

      const robot = await this.getRobot();
      const screenSize = robot.getScreenSize();

      return [
        {
          id: '1',
          resolution: `${screenSize.width}x${screenSize.height}`,
          primary: true,
          bounds: {
            x: 0,
            y: 0,
            width: screenSize.width,
            height: screenSize.height,
          },
        },
      ];
    } catch (error) {
      console.error('❌ [WindowsAutomation] Failed to get display information:', error);
      // Return default display on error
      return [
        {
          id: '1',
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ];
    }
  }

  async getAvailabilityStatus(): Promise<{
    available: boolean;
    reason?:
      | 'permission_denied'
      | 'permission_unknown'
      | 'not_implemented'
      | 'platform_unsupported';
    message?: string;
  }> {
    if (process.platform !== 'win32') {
      return {
        available: false,
        reason: 'platform_unsupported',
        message: 'Windows desktop automation is only available on Windows.',
      };
    }

    const session = await this.runPowerShellJsonWithoutUser32<{
      sessionId?: number;
      userInteractive?: boolean;
      hasExplorerInSession?: boolean;
    }>(
      String.raw`
$process = Get-Process -Id $PID
$sessionId = [int]$process.SessionId
$explorerInSession = @(
  Get-Process -Name explorer -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $sessionId } |
    Select-Object -First 1
).Count -gt 0
[pscustomobject]@{
  sessionId = $sessionId
  userInteractive = [bool][Environment]::UserInteractive
  hasExplorerInSession = [bool]$explorerInSession
} | ConvertTo-Json -Compress
`,
      5000
    );
    const sessionId =
      typeof session?.sessionId === 'number' && Number.isFinite(session.sessionId)
        ? session.sessionId
        : null;
    if (sessionId !== null && sessionId <= 0) {
      return {
        available: false,
        reason: 'permission_denied',
        message:
          'Windows desktop automation is running outside the interactive desktop session. Launch Aglit AI from the logged-in Windows desktop, not PowerShell Direct, SSH, or session 0.',
      };
    }
    if (session?.hasExplorerInSession === false) {
      return {
        available: false,
        reason: 'permission_denied',
        message:
          'Windows desktop automation is not attached to a logged-in Explorer desktop session. Restart the managed app through the interactive Windows startup task after the runtime user is logged in.',
      };
    }

    return { available: true };
  }

  async getCursorPosition(): Promise<{ x: number; y: number }> {
    const robot = await this.tryGetRobot();
    if (robot) {
      const pos = robot.getMousePos();
      return { x: pos.x, y: pos.y };
    }

    const snapshot = await this.getWindowsCursorSnapshot();
    return { x: snapshot.x, y: snapshot.y };
  }

  async getCursorShape(): Promise<WindowsCursorShape> {
    // A connected viewer polls this independently of pointer input. Share a
    // single read and never launch PowerShell on every frame if the helper fails.
    if (this.cursorShapeRequest) return this.cursorShapeRequest;
    if (Date.now() < this.cursorShapeRetryAt) return this.cursorSnapshotCache?.cursorShape ?? 'default';
    this.cursorShapeRequest = readWinWebRtcCursorShape()
      .catch(async () => {
        this.cursorShapeRetryAt = Date.now() + 30_000;
        return (await this.getWindowsCursorSnapshot()).cursorShape;
      })
      .finally(() => { this.cursorShapeRequest = undefined; });
    return this.cursorShapeRequest;
  }

  async openApplication(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult | null> {
    if (process.platform !== 'win32') {
      return null;
    }

    const identifier = (options.appId ?? options.appName ?? '').trim();
    if (!identifier.length) {
      return {
        success: false,
        message: 'Application identifier (appId or appName) is required on Windows',
        error: 'missing_identifier',
      };
    }

    const waitForLaunch = options.waitForLaunch !== false;
    const activate = options.activate !== false;
    const launchTimeout = Math.max(1000, Math.min(options.timeoutMs ?? 10000, 60000));
    type LaunchResult = {
      pid?: number;
      processName?: string;
      appId?: string;
      alreadyRunning?: boolean;
      launchConfirmed?: boolean;
    };

    const sanitized = this.escapeForPowerShellLiteral(identifier);
    const script = String.raw`
$ErrorActionPreference = 'Stop';
$targetInfo = Get-DesktopAutomationTargetInfo '${sanitized}';
if (-not $targetInfo.Path -and -not $targetInfo.ProcessName) {
  throw "Unable to resolve application identifier: ${sanitized}"
}
$existing = Find-DesktopAutomationProcesses $targetInfo;
$process = $null;
$alreadyRunning = $false;
if ($existing -and $existing.Length -gt 0) {
  $process = $existing[0];
  $alreadyRunning = $true;
} else {
  $filePath = if ($targetInfo.Path) { $targetInfo.Path } else { $targetInfo.Original };
  $process = Start-Process -FilePath $filePath -PassThru -WindowStyle Normal;
}
$launchConfirmed = $false;
if ($process -ne $null -and ${waitForLaunch ? '$true' : '$false'}) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds(${launchTimeout});
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $process.Refresh();
      if ($process.MainWindowHandle -ne 0) {
        $launchConfirmed = $true;
        break;
      }
    } catch { }
    Start-Sleep -Milliseconds 200;
  }
}
if (${activate ? '$true' : '$false'} -and $process -ne $null) {
  try {
    $process.Refresh();
    $handle = $process.MainWindowHandle;
    if ($handle -and $handle -ne 0) {
      [NativeAutomation.User32]::ShowWindow([IntPtr]$handle, 9) | Out-Null;
      [NativeAutomation.User32]::SetForegroundWindow([IntPtr]$handle) | Out-Null;
    }
  } catch { }
}
$processPath = if ($process -ne $null) { Get-DesktopProcessPath $process } else { $null };
$result = [PSCustomObject]@{
  pid = if ($process -ne $null) { $process.Id } else { $null }
  processName = if ($process -ne $null -and $process.ProcessName) { $process.ProcessName } else { $targetInfo.ProcessName }
  appId = if ($processPath) { $processPath } elseif ($targetInfo.Path) { $targetInfo.Path } else { $targetInfo.Original }
  alreadyRunning = $alreadyRunning
  launchConfirmed = $launchConfirmed
}
$result | ConvertTo-Json -Compress
`;

    const response = await this.runPowerShellJson<LaunchResult>(script, launchTimeout + 4000);
    if (!response) {
      return {
        success: false,
        appId: identifier,
        appName: identifier,
        error: 'launch_failed',
        message: 'Windows automation could not confirm launch',
      };
    }

    return {
      success: true,
      appId: response.appId ?? identifier,
      appName: response.processName ?? identifier,
      message: response.alreadyRunning ? 'Application already running' : 'Application launched',
      alreadyRunning: response.alreadyRunning,
      launchConfirmed: response.launchConfirmed ?? false,
      frontmost: activate ? true : null,
    };
  }

  async closeApplication(appId: string, force?: boolean): Promise<void> {
    if (process.platform !== 'win32') {
      return;
    }

    const identifier = appId?.trim();
    if (!identifier) {
      throw new Error('Application identifier is required to close processes on Windows');
    }

    const sanitized = this.escapeForPowerShellLiteral(identifier);
    const script = String.raw`
$ErrorActionPreference = 'Stop';
$targetInfo = Get-DesktopAutomationTargetInfo '${sanitized}';
$processes = Find-DesktopAutomationProcesses $targetInfo;
$count = if ($processes) { $processes.Length } else { 0 };
if ($count -eq 0) { return }
$forceClose = ${force ? '$true' : '$false'};
foreach ($proc in $processes) {
  if ($forceClose) {
    try { $proc.Kill() } catch { }
    continue
  }
  $closed = $false;
  try {
    $closed = $proc.CloseMainWindow();
  } catch { }
  if (-not $closed) {
    try { $proc.Kill() } catch { }
  }
}
`;
    await this.runPowerShellUser32Script(script);
  }

  async openUrl(
    url: string,
    options?: { browserAppId?: string; background?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Not on Windows' };
    }
    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);

      if (options?.browserAppId) {
        // Launch specific browser executable with the URL
        const sanitizedBrowser = options.browserAppId.replace(/"/g, '');
        const sanitizedUrl = url.replace(/"/g, '%22');
        await execAsync(`start "" "${sanitizedBrowser}" "${sanitizedUrl}"`, { timeout: 10000 });
      } else {
        // Use 'start' with empty title to open URL in default browser
        const sanitizedUrl = url.replace(/"/g, '%22');
        await execAsync(`start "" "${sanitizedUrl}"`, { timeout: 10000 });
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || String(error) };
    }
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    if (process.platform !== 'win32') {
      return [];
    }

    type ProcessInfo = { name?: string; appId?: string; frontmost?: boolean; hidden?: boolean };
    const script = this.buildProcessScript(
      String.raw`
$ErrorActionPreference = 'Stop';
$result = @();
foreach ($proc in Get-Process) {
  try {
    $proc.Refresh();
  } catch { }
  if ($proc.MainWindowHandle -eq 0) { continue }
  $path = Get-DesktopProcessPath $proc;
  $result += [PSCustomObject]@{
    name = $proc.ProcessName
    appId = if ($path) { $path } else { $proc.ProcessName }
    frontmost = $false
    hidden = [string]::IsNullOrWhiteSpace($proc.MainWindowTitle)
  }
}
$result | ConvertTo-Json -Compress
`,
      false
    );

    const response = await this.runPowerShellJsonWithBuilder<ProcessInfo[]>(script);
    if (!response) {
      return [];
    }
    return response
      .filter(proc => !!proc.name)
      .map(proc => ({
        name: proc.name ?? 'unknown',
        appId: proc.appId,
        frontmost: proc.frontmost ?? false,
        hidden: proc.hidden ?? false,
      }));
  }

  async isAvailable(): Promise<boolean> {
    if (process.platform !== 'win32') {
      return false;
    }

    try {
      await this.getRobot();
      return true;
    } catch (error) {
      console.warn('⚠️ [WindowsAutomation] RobotJS not available:', (error as Error).message);
      return false;
    }
  }

  getAutomationMethod(): string {
    return this.nativeInputAvailable ? 'windows_input_helper' : 'win32';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    // Windows uses process names or executable paths
    return window.ownerName || window.ownerPath || '';
  }

  private buildUser32Script(body: string): string {
    return `${USER32_PRIMER}\n${POWERSHELL_HELPERS}\n${body}`;
  }

  private buildHelperScript(body: string): string {
    return `${POWERSHELL_HELPERS}\n${body}`;
  }

  private buildProcessScript(body: string, includeUser32: boolean): string {
    const script = `${POWERSHELL_PROCESS_HELPERS}\n${body}`;
    return includeUser32 ? `${USER32_PRIMER}\n${script}` : script;
  }

  private buildUiAutomationScript(body: string): string {
    return `${USER32_PRIMER}\n${POWERSHELL_HELPERS}\n${UI_AUTOMATION_HELPERS}\n${body}`;
  }

  private normalizeRobotKey(rawKey: string): string {
    const normalized = rawKey.trim().toLowerCase();
    const keyAliases: Record<string, string> = {
      esc: 'escape',
      escape: 'escape',
      return: 'enter',
      enter: 'enter',
      spacebar: 'space',
      space: 'space',
      leftarrow: 'left',
      rightarrow: 'right',
      uparrow: 'up',
      downarrow: 'down',
      pgup: 'pageup',
      pgdn: 'pagedown',
      option: 'alt',
      alt: 'alt',
      ctrl: 'control',
      control: 'control',
      cmd: 'command',
      command: 'command',
      meta: 'command',
    };

    if (keyAliases[normalized]) {
      return keyAliases[normalized];
    }
    if (/^[a-z0-9]$/.test(normalized)) {
      return normalized;
    }
    if (/^f([1-9]|1[0-2])$/.test(normalized)) {
      return normalized;
    }

    const supported = new Set([
      'tab',
      'backspace',
      'delete',
      'home',
      'end',
      'pageup',
      'pagedown',
      'up',
      'down',
      'left',
      'right',
      'shift',
      'control',
      'alt',
      'command',
    ]);
    if (supported.has(normalized)) {
      return normalized;
    }

    throw new Error(`Unsupported key "${rawKey}" for Windows desktop automation`);
  }

  private normalizeRobotModifiers(modifiers?: KeyModifierState): string[] {
    if (!modifiers) {
      return [];
    }
    const values: string[] = [];
    if (modifiers.shift) values.push('shift');
    if (modifiers.control) values.push('control');
    if (modifiers.option) values.push('alt');
    if (modifiers.command) values.push('command');
    return values;
  }

  private escapeForPowerShellLiteral(value: string): string {
    return value.replace(/'/g, "''");
  }

  private escapeForPowerShellSendKeys(value: string): string {
    return value
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[+^%~()[\]{}]/g, match => `{${match}}`)
      .replace(/\n/g, '{ENTER}');
  }

  private toPowerShellSendKeys(key: string, modifiers: string[]): string {
    const keyMap: Record<string, string> = {
      enter: '{ENTER}',
      return: '{ENTER}',
      escape: '{ESC}',
      esc: '{ESC}',
      backspace: '{BACKSPACE}',
      delete: '{DELETE}',
      tab: '{TAB}',
      space: ' ',
      up: '{UP}',
      down: '{DOWN}',
      left: '{LEFT}',
      right: '{RIGHT}',
      home: '{HOME}',
      end: '{END}',
      pageup: '{PGUP}',
      pagedown: '{PGDN}',
    };
    const base = keyMap[key] || this.escapeForPowerShellSendKeys(key);
    const prefix = modifiers
      .map(modifier => {
        if (modifier === 'shift') return '+';
        if (modifier === 'control') return '^';
        if (modifier === 'alt') return '%';
        return '';
      })
      .join('');
    return `${prefix}${base}`;
  }

  private runPowerShellSendKeys(sendKeys: string): Promise<boolean> {
    return this.runPersistentInputScript(
      String.raw`
[System.Windows.Forms.SendKeys]::SendWait('${this.escapeForPowerShellLiteral(sendKeys)}')
`,
      5000
    );
  }

  private runPowerShellUnicodeText(text: string): Promise<boolean> {
    return this.runPersistentInputScript(
      String.raw`
[NativeAutomation.User32]::SendUnicodeText('${this.escapeForPowerShellLiteral(text)}')
`,
      5000
    );
  }

  private async execPowerShell(script: string, timeoutMs: number = POWERSHELL_TIMEOUT_MS) {
    return await execFileAsync(
      POWERSHELL_EXECUTABLE,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      }
    );
  }

  private async runPowerShell(script: string, timeoutMs?: number): Promise<boolean> {
    try {
      await this.execPowerShell(script, timeoutMs);
      return true;
    } catch (error) {
      console.error('❌ [WindowsAutomation] PowerShell automation failed:', error);
      return false;
    }
  }

  private async requirePowerShellSuccess(result: Promise<boolean>, action: string): Promise<void> {
    if (!(await result)) {
      throw new Error(`Windows PowerShell input automation failed during ${action}`);
    }
  }

  private runPowerShellUser32Script(body: string, timeoutMs?: number): Promise<boolean> {
    return this.runPersistentInputScript(body, timeoutMs);
  }

  private async runPersistentInputScript(body: string, timeoutMs?: number): Promise<boolean> {
    const startedAt = Date.now();
    try {
      await this.persistentInputBridge.run(body, timeoutMs);
      console.log('[WindowsAutomation][InputPerf] Persistent input dispatched', {
        durationMs: Date.now() - startedAt,
      });
      return true;
    } catch (error) {
      // Do not replay an uncertain input action. A timed-out worker may have already
      // reached SendInput/SendWait, so an isolated retry can duplicate a click or text.
      // The bridge tears down the unhealthy worker and the next explicit user action
      // starts a fresh process.
      console.warn('[WindowsAutomation] Persistent PowerShell input failed:', error);
      console.log('[WindowsAutomation][InputPerf] Persistent input failed', {
        durationMs: Date.now() - startedAt,
      });
      return false;
    }
  }

  private async runPowerShellJsonWithBuilder<T>(
    script: string,
    timeoutMs?: number
  ): Promise<T | null> {
    try {
      const { stdout } = await this.execPowerShell(script, timeoutMs);
      const parsed = extractJsonValue(stdout);
      if (parsed === null || parsed === undefined) {
        return null;
      }
      return parsed as T;
    } catch (error) {
      // execFile errors include the full command and script, sometimes thousands of lines per minute.
      const { code, signal, killed } = (error ?? {}) as { code?: string | number; signal?: string; killed?: boolean };
      console.error('❌ [WindowsAutomation] PowerShell JSON automation failed', { code, signal, killed });
      return null;
    }
  }

  private runPowerShellJson<T>(body: string, timeoutMs?: number): Promise<T | null> {
    return this.runPowerShellJsonWithBuilder(this.buildUser32Script(body), timeoutMs);
  }

  private async getWindowsCursorSnapshot(): Promise<WindowsCursorSnapshot> {
    const now = Date.now();
    if (this.cursorSnapshotCache && now - this.cursorSnapshotCache.sampledAt < 50) {
      return this.cursorSnapshotCache;
    }
    if (this.cursorSnapshotPromise) {
      return this.cursorSnapshotPromise;
    }

    this.cursorSnapshotPromise = this.readWindowsCursorSnapshot().finally(() => {
      this.cursorSnapshotPromise = null;
    });
    return this.cursorSnapshotPromise;
  }

  private async readWindowsCursorSnapshot(): Promise<WindowsCursorSnapshot> {
    const response = await this.runPowerShellJson<{
      x?: number;
      y?: number;
      cursorShape?: WindowsCursorShape;
    }>(
      String.raw`
$point = New-Object NativeAutomation.User32+POINT
if (-not [NativeAutomation.User32]::GetCursorPos([ref]$point)) {
  throw "GetCursorPos failed"
}

$cursorInfo = New-Object NativeAutomation.User32+CURSORINFO
$cursorInfo.cbSize = [Runtime.InteropServices.Marshal]::SizeOf([type][NativeAutomation.User32+CURSORINFO])
$cursorShape = 'default'
if ([NativeAutomation.User32]::GetCursorInfo([ref]$cursorInfo) -and $cursorInfo.hCursor -ne [IntPtr]::Zero) {
  $shapeByResource = @{
    32512 = 'default'
    32513 = 'text'
    32514 = 'default'
    32515 = 'crosshair'
    32642 = 'nwse-resize'
    32643 = 'nesw-resize'
    32644 = 'ew-resize'
    32645 = 'ns-resize'
    32646 = 'move'
    32648 = 'not-allowed'
    32649 = 'pointer'
    32650 = 'default'
    32651 = 'pointer'
  }
  foreach ($entry in $shapeByResource.GetEnumerator()) {
    $handle = [NativeAutomation.User32]::LoadCursor([IntPtr]::Zero, [IntPtr]$entry.Key)
    if ($handle -eq $cursorInfo.hCursor) {
      $cursorShape = [string]$entry.Value
      break
    }
  }
}

[ordered]@{
  x = [int]$point.X
  y = [int]$point.Y
  cursorShape = $cursorShape
} | ConvertTo-Json -Compress
`,
      1000
    );

    const snapshot: WindowsCursorSnapshot = {
      x: typeof response?.x === 'number' ? response.x : 0,
      y: typeof response?.y === 'number' ? response.y : 0,
      cursorShape: response?.cursorShape ?? 'default',
      sampledAt: Date.now(),
    };
    this.cursorSnapshotCache = snapshot;
    return snapshot;
  }

  private runPowerShellJsonWithoutUser32<T>(body: string, timeoutMs?: number): Promise<T | null> {
    return this.runPowerShellJsonWithBuilder(this.buildHelperScript(body), timeoutMs);
  }

  private runUiAutomationJson<T>(body: string, timeoutMs?: number): Promise<T | null> {
    return this.runPowerShellJsonWithBuilder(this.buildUiAutomationScript(body), timeoutMs);
  }

  private async resolveWindowHandle(
    windowId?: number,
    appIdentifier?: string,
    processName?: string
  ): Promise<number | null> {
    if (typeof windowId === 'number' && Number.isFinite(windowId) && windowId > 0) {
      return windowId;
    }

    const identifier = (appIdentifier || processName || '').trim();
    if (!identifier.length) {
      return null;
    }

    try {
      const normalized = identifier.toLowerCase();
      const windows = await enumerateWindows({
        appId: identifier,
        appName: identifier,
      });

      for (const window of windows) {
        const bundleMatch = (window.appId || '').toLowerCase() === normalized;
        const nameMatch = (window.appName || '').toLowerCase() === normalized;
        if (bundleMatch || nameMatch) {
          const parsed = this.parseWindowId(window.id);
          if (parsed !== null) {
            return parsed;
          }
        }
      }
    } catch (error) {
      console.error('❌ [WindowsAutomation] Failed to resolve window handle:', error);
    }

    return null;
  }

  private parseWindowId(id: string | number | undefined): number | null {
    if (typeof id === 'number') {
      return Number.isFinite(id) ? id : null;
    }

    if (!id) {
      return null;
    }

    const numericIdMatch = id.match(/(\d+)/);
    if (!numericIdMatch) {
      return null;
    }

    const parsed = Number(numericIdMatch[1]);
    return Number.isNaN(parsed) ? null : parsed;
  }
}
