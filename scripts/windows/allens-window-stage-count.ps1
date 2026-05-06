$stageRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai\release-iris-openai\win-unpacked-stage'

if (Test-Path $stageRoot) {
  [ordered]@{
    Exists = $true
    TopLevelCount = (Get-ChildItem -Force $stageRoot | Measure-Object).Count
    RecursiveCount = (Get-ChildItem -Force $stageRoot -Recurse -ErrorAction SilentlyContinue | Measure-Object).Count
  } | ConvertTo-Json
} else {
  [ordered]@{
    Exists = $false
  } | ConvertTo-Json
}
