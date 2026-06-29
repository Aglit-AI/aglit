param(
  [string[]]$ExtensionIds = @(
    'bbobmchijgohbkajmidhccpdgmdfinno',
    'eachkimkigjndnpfnaonddkfhpmahpkf',
    'iofbnhmcehcinljmjnjgmneadmpjchag'
  )
)

$ErrorActionPreference = 'Stop'

function Add-DiscoveredAglitExtensionIds {
  param([System.Collections.Generic.HashSet[string]]$Ids)

  $roots = @(
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'),
    (Join-Path $env:LOCALAPPDATA 'Chromium\User Data')
  )

  foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) {
      continue
    }
    Get-ChildItem -LiteralPath $root -Recurse -Filter Preferences -File -ErrorAction SilentlyContinue | ForEach-Object {
      try {
        $prefs = Get-Content -LiteralPath $_.FullName -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $settings = $prefs.extensions.settings
        if ($null -eq $settings) {
          return
        }
        $settings.PSObject.Properties | ForEach-Object {
          $extensionId = $_.Name
          $record = $_.Value
          $manifestName = [string]$record.manifest.name
          $extensionPath = [string]$record.path
          if ($manifestName -in @('Aglit AI', 'Aglit AI (Dev)') -or $extensionPath.Contains('chrome-extension')) {
            [void]$Ids.Add($extensionId)
          }
        }
      } catch {
        return
      }
    }
  }
}

$ids = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
foreach ($id in $ExtensionIds) {
  if (-not [string]::IsNullOrWhiteSpace($id)) {
    [void]$ids.Add($id.Trim())
  }
}
Add-DiscoveredAglitExtensionIds -Ids $ids

if ($ids.Count -eq 0) {
  throw 'No Aglit Chrome extension ids resolved for policy install.'
}

$policyPath = 'HKLM:\Software\Policies\Google\Chrome'
New-Item -Path $policyPath -Force | Out-Null

$settings = @{}
$existing = $null
try {
  $existingValue = (Get-ItemProperty -Path $policyPath -Name ExtensionSettings -ErrorAction Stop).ExtensionSettings
  if (-not [string]::IsNullOrWhiteSpace($existingValue)) {
    $existing = $existingValue | ConvertFrom-Json -ErrorAction Stop
  }
} catch {
  $existing = $null
}

if ($null -ne $existing) {
  foreach ($property in $existing.PSObject.Properties) {
    $settings[$property.Name] = $property.Value
  }
}

foreach ($id in $ids) {
  $record = @{}
  if ($settings.ContainsKey($id) -and $null -ne $settings[$id]) {
    foreach ($property in $settings[$id].PSObject.Properties) {
      $record[$property.Name] = $property.Value
    }
  }
  $record['file_url_navigation_allowed'] = $true
  $settings[$id] = $record
}

$json = $settings | ConvertTo-Json -Depth 20 -Compress
Set-ItemProperty -Path $policyPath -Name ExtensionSettings -Type String -Value $json

Write-Output ("Installed Chrome file URL policy for extension ids: {0}" -f (($ids.GetEnumerator() | Sort-Object) -join ', '))
