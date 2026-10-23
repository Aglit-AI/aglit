param([Parameter(Mandatory=$true)][System.Collections.IDictionary]$Settings)
$codexId = 'hehggadaopoacecdllhhajmbjkdcmajg'
$codexRecord = @{}
if ($settings.ContainsKey($codexId) -and $null -ne $settings[$codexId]) {
  if ($settings[$codexId] -is [System.Collections.IDictionary]) {
    foreach ($key in $settings[$codexId].Keys) { $codexRecord[$key] = $settings[$codexId][$key] }
  } else {
    foreach ($property in $settings[$codexId].PSObject.Properties) { $codexRecord[$property.Name] = $property.Value }
  }
}
$codexRecord['file_url_navigation_allowed'] = $true
$codexRecord['installation_mode'] = 'force_installed'
$codexRecord['update_url'] = 'https://clients2.google.com/service/update2/crx'
$settings[$codexId] = $codexRecord

return $Settings
