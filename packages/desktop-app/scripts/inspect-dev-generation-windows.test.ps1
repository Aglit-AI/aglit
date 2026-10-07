$ErrorActionPreference = 'Stop'
$inspector = Join-Path $PSScriptRoot 'inspect-dev-generation-windows.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('aglit-retention-native-' + [guid]::NewGuid().ToString())
$candidate = Join-Path $root '00000000-0000-0000-0000-000000000001'
$runtime = Join-Path $candidate 'runtime'
$locked = Join-Path $runtime 'fixture.txt'
$child = $null
$handle = $null
$view = [IntPtr]::Zero
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RetentionMappedFixture {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateFile(string name, uint access, uint sharing, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateFileMapping(IntPtr file, IntPtr security, uint protection, uint high, uint low, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr MapViewOfFile(IntPtr mapping, uint access, uint high, uint low, UIntPtr bytes);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")]
  public static extern bool UnmapViewOfFile(IntPtr view);
  public static IntPtr MapWithoutFileHandle(string name) {
    var file = CreateFile(name, 0xC0000000, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (file == new IntPtr(-1)) throw new Exception("Mapped fixture file failed.");
    var mapping = CreateFileMapping(file, IntPtr.Zero, 4, 0, 0, null);
    CloseHandle(file);
    if (mapping == IntPtr.Zero) throw new Exception("Mapped fixture section failed.");
    var view = MapViewOfFile(mapping, 2, 0, 0, UIntPtr.Zero);
    CloseHandle(mapping);
    if (view == IntPtr.Zero) throw new Exception("Mapped fixture view failed.");
    return view;
  }
}
'@
function Inspect-Candidate {
  # Expected native refusals produce stderr on Windows PowerShell 5. Capture it
  # as evidence and inspect the exit code instead of aborting the fixture.
  $ErrorActionPreference = 'Continue'
  $result = & powershell.exe -NoLogo -NoProfile -NonInteractive -File $inspector -Action validate -Candidate $candidate 2>&1
  return [pscustomobject]@{code=$LASTEXITCODE;output=($result | Out-String)}
}
function Assert-Preserved {
  param([string]$Name)
  $result = Inspect-Candidate
  if ($result.code -eq 0 -or -not (Test-Path -LiteralPath $locked)) { throw "$Name did not preserve the candidate." }
  Write-Output "$Name PASS"
}
try {
  New-Item -ItemType Directory -Path $runtime -Force | Out-Null
  [IO.File]::WriteAllText($locked, 'fixture')
  $result = Inspect-Candidate
  if ($result.code -ne 0 -or ($result.output | ConvertFrom-Json).complete -ne $true) { throw 'Unlocked fixture validation failed.' }
  Write-Output 'unlocked-validation PASS'
  $handle = [IO.File]::Open($locked, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  Assert-Preserved 'locked-file'
  $handle.Dispose(); $handle = $null
  $view = [RetentionMappedFixture]::MapWithoutFileHandle($locked)
  Assert-Preserved 'mapped-file-without-original-handle'
  [RetentionMappedFixture]::UnmapViewOfFile($view) | Out-Null
  $view = [IntPtr]::Zero
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $copy = Join-Path $runtime 'node.exe'
  Copy-Item -LiteralPath $node -Destination $copy
  $child = Start-Process -FilePath $copy -ArgumentList @('-e', 'setInterval(()=>{},1000)') -PassThru -WindowStyle Hidden
  Start-Sleep -Milliseconds 300
  $child.Refresh()
  if ($child.HasExited) { throw 'Copied runtime fixture did not start.' }
  Assert-Preserved 'mapped-runtime'
  $child.Refresh()
  if (-not $child.HasExited) { $child.Kill() }
  $child.WaitForExit(); $child = $null
  $result = Inspect-Candidate
  if ($result.code -ne 0) { throw 'Released runtime fixture stayed blocked.' }
  Write-Output 'released-runtime PASS'
  $child = Start-Process -FilePath $env:ComSpec -WorkingDirectory $runtime -ArgumentList @('/d', '/c', 'ping -n 30 127.0.0.1 >nul') -PassThru -WindowStyle Hidden
  Start-Sleep -Milliseconds 300
  Assert-Preserved 'exact-directory-cwd'
  # Stop this exact owned cmd and its ping child, never unrelated shells.
  $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($child.Id)" -ErrorAction Stop)
  foreach ($owned in $children) { Stop-Process -Id $owned.ProcessId -ErrorAction Stop }
  Stop-Process -Id $child.Id -ErrorAction Stop
  $child.WaitForExit(); $child = $null
  $link = Join-Path $runtime 'junction'
  New-Item -ItemType Junction -Path $link -Target $root | Out-Null
  Assert-Preserved 'unexpected-junction'
  [IO.Directory]::Delete($link, $false)
  New-Item -ItemType Directory -Path (Join-Path $runtime 'sessions') | Out-Null
  Assert-Preserved 'runtime-data'
  Write-Output 'WINDOWS_RETENTION_NATIVE_PASS'
} finally {
  if ($handle) { $handle.Dispose() }
  if ($view -ne [IntPtr]::Zero) { [RetentionMappedFixture]::UnmapViewOfFile($view) | Out-Null }
  if ($child) {
    $child.Refresh()
    if (-not $child.HasExited) {
      foreach ($owned in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($child.Id)" -ErrorAction Stop)) {
        Stop-Process -Id $owned.ProcessId -ErrorAction Stop
      }
      $child.Kill()
    }
    $child.WaitForExit()
  }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
