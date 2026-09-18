param(
  [Parameter(Mandatory=$true)][string]$ExtensionPath,
  [Parameter(Mandatory=$true)][string]$ProfileDirectory,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
# The native folder dialog does not expose its path and submit controls through UIA.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ManagedExtensionFolderPicker {
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr parameter, string text);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr parameter, IntPtr data);
}
'@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$all = [System.Windows.Automation.Condition]::TrueCondition
$deadline = (Get-Date).AddSeconds(35)

function Find-Control($window, [string]$name, $type) {
  $conditions = [System.Windows.Automation.Condition[]]@(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type))
  )
  $window.FindFirst($descendants, (New-Object System.Windows.Automation.AndCondition(,$conditions)))
}
function Invoke-Control($control) {
  if ($null -eq $control) { throw 'Required Chrome installation control is unavailable' }
  $pattern = $null
  if ($control.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
  } elseif ($control.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
    $pattern.Toggle()
  } else {
    throw ('Chrome control has no supported activation pattern: ' + $control.Current.Name)
  }
}
function Chrome-Windows {
  $ids = @(Get-Process chrome -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
  @($root.FindAll($children, $all) | Where-Object { $ids -contains $_.Current.ProcessId })
}

if (-not (Test-Path -LiteralPath (Join-Path $ExtensionPath 'manifest.json'))) { throw 'Prepared extension is missing' }
if ($ProfileDirectory -notmatch '^(Default|Profile \d+)$') { throw 'Verified Chrome profile is required' }
$chrome = @(
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chrome -or -not (Get-Process chrome -ErrorAction SilentlyContinue)) { throw 'Existing Chrome process is required' }
$before = @(Chrome-Windows | ForEach-Object { $_.Current.NativeWindowHandle })
$owned = $null
try {
  Start-Process -FilePath $chrome -ArgumentList ('--profile-directory="' + $ProfileDirectory + '" --new-window chrome://extensions/') | Out-Null
  do {
    $windows = @(Chrome-Windows | Where-Object { $before -notcontains $_.Current.NativeWindowHandle })
    if ($windows.Count -gt 1) { throw 'Chrome installation window ownership is ambiguous' }
    if ($windows.Count -eq 1) { $owned = $windows[0]; break }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  if (-not $owned) { throw 'Owned Chrome installation window did not appear' }
  # Chrome can ignore an internal URL forwarded by its external process launcher.
  # Navigate only the newly owned window through its native address control.
  $address = Find-Control $owned 'Address and search bar' ([System.Windows.Automation.ControlType]::Edit)
  if (-not $address) { throw 'Owned Chrome address control is unavailable' }
  $address.SetFocus()
  $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('chrome://extensions/')
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  $load = $null
  $enabledDeveloperMode = $false
  do {
    $load = Find-Control $owned 'Load unpacked' ([System.Windows.Automation.ControlType]::Button)
    if ($load -and -not $load.Current.IsOffscreen -and $load.Current.IsEnabled) { break }
    $developer = Find-Control $owned 'Developer mode' ([System.Windows.Automation.ControlType]::Button)
    if ($developer -and -not $enabledDeveloperMode) {
      if (-not $developer.Current.IsEnabled) { throw 'Chrome policy prevents enabling Developer mode' }
      $togglePattern = $null
      $legacyPattern = $null
      if ($developer.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$togglePattern)) {
        $isOn = $togglePattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On
      } elseif ($developer.TryGetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern, [ref]$legacyPattern)) {
        # STATE_SYSTEM_PRESSED / STATE_SYSTEM_CHECKED expose the toggle state.
        $isOn = ($legacyPattern.Current.State -band 24) -ne 0
      } else {
        throw 'Chrome Developer mode state is unavailable; refusing to toggle blindly'
      }
      if (-not $isOn) { Invoke-Control $developer }
      $enabledDeveloperMode = $true
    }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  if (-not $load -or $load.Current.IsOffscreen -or -not $load.Current.IsEnabled) { throw 'Chrome Developer mode did not expose Load unpacked' }
  Invoke-Control $load
  $picker = $null
  do {
    $picker = $owned.FindFirst($descendants, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')))
    if ($picker) { break }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  if (-not $picker) { throw 'Chrome folder picker did not appear' }
  if ($picker.Current.ClassName -ne '#32770') { throw 'Unexpected Chrome folder picker class' }
  $dialog = [IntPtr]$picker.Current.NativeWindowHandle
  $field = [ManagedExtensionFolderPicker]::GetDlgItem($dialog, 1152)
  $select = [ManagedExtensionFolderPicker]::GetDlgItem($dialog, 1)
  if ($field -eq [IntPtr]::Zero -or $select -eq [IntPtr]::Zero) { throw 'Chrome folder picker controls are unavailable' }
  # WM_SETTEXT and BM_CLICK target only this owned native dialog.
  [ManagedExtensionFolderPicker]::SendMessage($field, 0x000C, [IntPtr]::Zero, $ExtensionPath) | Out-Null
  if (-not [ManagedExtensionFolderPicker]::PostMessage($select, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
    throw 'Chrome folder selection could not be submitted'
  }
  do {
    Start-Sleep -Milliseconds 250
    $remaining = $owned.FindFirst($descendants, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NativeWindowHandleProperty, $dialog.ToInt32())))
    if (-not $remaining) { break }
  } while ((Get-Date) -lt $deadline)
  if ($remaining) { throw 'Chrome did not accept the prepared extension directory' }
  $address.SetFocus()
  $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('chrome://extensions/?id=' + $ExtensionId)
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  $scripts = $null
  do {
    $scripts = @($owned.FindAll($descendants, $all) | Where-Object {
      $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
      $_.Current.Name.StartsWith('Allow User Scripts ')
    }) | Select-Object -First 1
    if ($scripts) { break }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  if (-not $scripts) { throw 'Managed extension scripting permission control is unavailable' }
  $toggle = $scripts.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::Off) { $toggle.Toggle() }
  do {
    if ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { break }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  if ($toggle.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) {
    throw 'Managed extension scripting permission was not enabled'
  }
  Write-Output 'Managed Chrome installation submitted; live native verification is required.'
} finally {
  if ($owned) {
    $owned.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
  }
}
