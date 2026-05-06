$desktopAppRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai\packages\desktop-app'

Get-ChildItem -Force $desktopAppRoot |
  Where-Object { $_.Name -like 'python-standalone*' } |
  Select-Object Name, FullName, Mode, Attributes, LinkType, Target |
  Format-List
