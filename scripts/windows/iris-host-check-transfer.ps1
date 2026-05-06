if (Test-Path 'C:\Users\aglit\win-unpacked-stage') {
  [ordered]@{
    Exists = $true
    TopLevelCount = (Get-ChildItem -Force 'C:\Users\aglit\win-unpacked-stage' | Measure-Object).Count
    RecursiveCount = (Get-ChildItem -Force 'C:\Users\aglit\win-unpacked-stage' -Recurse -ErrorAction SilentlyContinue | Measure-Object).Count
  } | ConvertTo-Json
} else {
  [ordered]@{
    Exists = $false
  } | ConvertTo-Json
}
