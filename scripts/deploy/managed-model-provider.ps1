function Assert-ManagedModelProviderPreset {
  param([string]$DeviceId, [psobject]$Preset)
  if ($DeviceId -cnotmatch '^[a-f0-9]{16}$' -or
      (@($Preset.PSObject.Properties.Name | Sort-Object) -join ',') -cne 'chatEndpointId,chatModel,chatProvider,customEndpoints' -or
      $Preset.chatProvider -cne 'aglit' -or $Preset.chatModel -cne 'default' -or $Preset.chatEndpointId -cne 'aglit-model-proxy' -or
      @($Preset.customEndpoints).Count -ne 1 -or $Preset.customEndpoints[0].id -cne 'aglit-model-proxy' -or
      $Preset.customEndpoints[0].endpointUrl -cne 'https://models.aglit.ai' -or @($Preset.customEndpoints[0].headers).Count -ne 0 -or
      (@($Preset.customEndpoints[0].capabilities) -join ',') -cne 'chat') {
    throw 'Reviewed public model endpoint configuration required.'
  }
}

function Add-ManagedModelProviderSettings {
  param([hashtable]$Settings, [string]$DeviceId, [psobject]$Preset)
  Assert-ManagedModelProviderPreset -DeviceId $DeviceId -Preset $Preset
  if ($Settings.ContainsKey('settings') -and $Settings.settings -isnot [pscustomobject]) {
    throw 'Unsupported settings preserved.'
  }
  if (-not $Settings.ContainsKey('settings')) { $Settings.settings = [pscustomobject]@{} }
  if ('remoteAccessDeviceId' -in $Settings.settings.PSObject.Properties.Name -and $Settings.settings.remoteAccessDeviceId -cne $DeviceId) {
    throw 'Different device profile preserved.'
  }
  if ($Settings.settings.providerSettings -and $Settings.settings.providerSettings -isnot [pscustomobject]) {
    throw 'Unsupported provider settings preserved.'
  }
  $provider = @{}
  if ($Settings.settings.providerSettings) {
    foreach ($property in $Settings.settings.providerSettings.PSObject.Properties) { $provider[$property.Name] = $property.Value }
  }
  if ($provider.ContainsKey('customEndpoints') -and $provider.customEndpoints -isnot [array]) {
    throw 'Unsupported endpoint registry preserved.'
  }
  $endpoints = @($provider.customEndpoints | Where-Object { $null -ne $_ })
  $existing = @($endpoints | Where-Object { $_.id -ceq $Preset.chatEndpointId })
  if ($existing.Count -gt 1 -or ($existing.Count -eq 1 -and
      ($existing[0].endpointUrl -cne $Preset.customEndpoints[0].endpointUrl -or @($existing[0].headers).Count -ne 0))) {
    throw 'Conflicting endpoint preserved.'
  }
  $model = if ($provider.chatProvider -ceq 'aglit' -and -not [string]::IsNullOrWhiteSpace($provider.chatModel)) { $provider.chatModel } else { $Preset.chatModel }
  $provider.chatProvider = $Preset.chatProvider
  $provider.chatModel = $model
  $provider.chatEndpointId = $Preset.chatEndpointId
  $provider.customEndpoints = @(if ($existing.Count) { $endpoints } else { @($endpoints) + @($Preset.customEndpoints[0]) })
  $Settings.settings | Add-Member -NotePropertyName remoteAccessDeviceId -NotePropertyValue $DeviceId -Force
  $Settings.settings | Add-Member -NotePropertyName providerSettings -NotePropertyValue ([pscustomobject]$provider) -Force
}

function Set-ManagedModelProviderProfile {
  param([string]$ProfilePath, [string]$DeviceId, [psobject]$Preset, [string]$DeviceName = '')
  Assert-ManagedModelProviderPreset -DeviceId $DeviceId -Preset $Preset
  if (-not [IO.Path]::IsPathRooted($ProfilePath) -or -not (Test-Path -LiteralPath (Split-Path -Parent $ProfilePath) -PathType Container)) {
    throw 'Original runtime account profile required.'
  }
  if (Test-Path -LiteralPath $ProfilePath) {
    $item = Get-Item -LiteralPath $ProfilePath -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Original runtime profile required.' }
  }
  $file = Join-Path $ProfilePath 'system-settings.json'
  $settings = @{}; $original = $null
  if (Test-Path -LiteralPath $file) {
    $item = Get-Item -LiteralPath $file -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 1048576) { throw 'Bounded original settings file required.' }
    $original = [IO.File]::ReadAllText($file)
    $value = $original | ConvertFrom-Json
    if ($value -isnot [pscustomobject]) { throw 'Unsupported settings preserved.' }
    foreach ($property in $value.PSObject.Properties) { $settings[$property.Name] = $property.Value }
  }
  Add-ManagedModelProviderSettings -Settings $settings -DeviceId $DeviceId -Preset $Preset
  if ($DeviceName) { $settings.settings | Add-Member -NotePropertyName remoteAccessDeviceName -NotePropertyValue $DeviceName -Force }
  New-Item -ItemType Directory -Path $ProfilePath -Force | Out-Null
  if (($null -eq $original -and (Test-Path -LiteralPath $file)) -or
      ($null -ne $original -and [IO.File]::ReadAllText($file) -cne $original)) { throw 'Concurrent settings update preserved.' }
  # Preserve the original Windows file ACL; do not replace it with a new file.
  [IO.File]::WriteAllText($file, ($settings | ConvertTo-Json -Depth 32), (New-Object Text.UTF8Encoding($false)))
}
