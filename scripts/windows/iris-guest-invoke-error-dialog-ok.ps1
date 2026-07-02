$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  Add-Type -AssemblyName UIAutomationClient

  $windowCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Window
  )
  $buttonCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )

  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $windows = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Children,
    $windowCondition
  )

  $targetWindow = $null
  for ($index = 0; $index -lt $windows.Count; $index++) {
    $window = $windows.Item($index)
    $name = ''
    try { $name = [string]$window.Current.Name } catch {}
    if ($name -match 'chrome\.exe - Application Error') {
      $targetWindow = $window
      break
    }
  }

  if (-not $targetWindow) {
    [ordered]@{
      ok = $false
      reason = 'dialog_not_found'
    } | ConvertTo-Json -Compress
    return
  }

  $buttons = $targetWindow.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    $buttonCondition
  )
  $buttonSummaries = @()
  $okButton = $null
  for ($index = 0; $index -lt $buttons.Count; $index++) {
    $button = $buttons.Item($index)
    $name = ''
    try { $name = [string]$button.Current.Name } catch {}
    $buttonSummaries += $name
    if ($name -eq 'OK') {
      $okButton = $button
      break
    }
  }

  if (-not $okButton) {
    [ordered]@{
      ok = $false
      reason = 'ok_button_not_found'
      buttons = $buttonSummaries
    } | ConvertTo-Json -Compress
    return
  }

  try {
    $pattern = $okButton.GetCurrentPattern(
      [System.Windows.Automation.InvokePatternIdentifiers]::Pattern
    )
    $pattern.Invoke()
    Start-Sleep -Milliseconds 500
    [ordered]@{
      ok = $true
      action = 'invoked_ok'
      buttons = $buttonSummaries
    } | ConvertTo-Json -Compress
  } catch {
    [ordered]@{
      ok = $false
      reason = 'invoke_failed'
      error = $_.Exception.Message
      buttons = $buttonSummaries
    } | ConvertTo-Json -Compress
  }
}
