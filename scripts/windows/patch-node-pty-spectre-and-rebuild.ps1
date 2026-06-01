$ErrorActionPreference = 'Stop'

$root = 'C:\Users\shiki\Projects\aglit-ai'
Set-Location $root

pnpm.cmd config set inject-workspace-packages true --location project

$nodePtyRoot = Join-Path $root 'node_modules\.pnpm\node-pty@1.1.0\node_modules\node-pty'
$paths = @()
if (Test-Path -LiteralPath $nodePtyRoot) {
  $paths += Get-ChildItem -Path $nodePtyRoot -Recurse -Include *.gyp,*.gypi,*.vcxproj -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty FullName
}

$storePath = (pnpm.cmd store path).Trim()
if ($storePath -and (Test-Path -LiteralPath $storePath)) {
  $storeBindings = Get-ChildItem -Path $storePath -Recurse -Filter binding.gyp -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -like '*node-pty*' } |
    Select-Object -ExpandProperty FullName
  $paths += $storeBindings
}

foreach ($path in ($paths | Select-Object -Unique)) {
  if (-not (Test-Path -LiteralPath $path)) {
    continue
  }

  $raw = [System.IO.File]::ReadAllText($path)
  $raw = $raw.Replace("'SpectreMitigation': 'Spectre'", "'SpectreMitigation': 'false'")
  $raw = $raw.Replace('"SpectreMitigation": "Spectre"', '"SpectreMitigation": "false"')
  $raw = $raw.Replace('<SpectreMitigation>Spectre</SpectreMitigation>', '<SpectreMitigation>false</SpectreMitigation>')
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  [System.IO.File]::WriteAllText($path, $raw, $utf8NoBom)
}

Select-String -Path (Join-Path $nodePtyRoot '**\*.gyp') -Pattern 'SpectreMitigation'
Remove-Item -LiteralPath (Join-Path $nodePtyRoot 'build') -Recurse -Force -ErrorAction SilentlyContinue

pnpm.cmd --filter @aglit-ai/desktop-app exec electron-rebuild -f -w node-pty -w @hurdlegroup/robotjs -w better-sqlite3
