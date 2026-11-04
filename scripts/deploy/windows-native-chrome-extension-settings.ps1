param([Parameter(Mandatory=$true)][System.Collections.IDictionary]$Settings)
# One public Aglit extension now carries browser control, scripts and passkeys.
$id = 'bbobmchijgohbkajmidhccpdgmdfinno'
$record = @{}
if ($Settings.ContainsKey($id) -and $null -ne $Settings[$id]) {
  if ($Settings[$id] -is [System.Collections.IDictionary]) {
    foreach ($key in $Settings[$id].Keys) { $record[$key] = $Settings[$id][$key] }
  } else {
    foreach ($property in $Settings[$id].PSObject.Properties) { $record[$property.Name] = $property.Value }
  }
}
if ($record['installation_mode'] -in @('blocked','removed')) { throw 'Explicit Aglit extension restriction preserved' }
$record['file_url_navigation_allowed'] = $true
$record['installation_mode'] = 'force_installed'
$record['update_url'] = 'https://clients2.google.com/service/update2/crx'
$Settings[$id] = $record
return $Settings
