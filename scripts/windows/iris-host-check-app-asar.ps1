if (Test-Path 'C:\Users\aglit\app.asar.new') {
  Get-Item 'C:\Users\aglit\app.asar.new' | Select-Object FullName, Length, LastWriteTime | ConvertTo-Json
} else {
  [ordered]@{
    Exists = $false
  } | ConvertTo-Json
}
