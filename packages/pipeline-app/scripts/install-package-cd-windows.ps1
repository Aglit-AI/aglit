
$ErrorActionPreference = 'Stop'
$request = [Environment]::GetEnvironmentVariable('AGLIT_PACKAGE_CD_INSTALL_REQUEST', 'Process')
if ([string]::IsNullOrEmpty($request) -or $request.Length -gt 32760) { throw 'Bounded Package CD installer request required.' }
$data = $request | ConvertFrom-Json
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$consoleUser = (Get-CimInstance Win32_ComputerSystem).UserName
if ($identity.IsSystem -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    -not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0 -or
    -not $consoleUser -or $identity.Name -ne $consoleUser) {
  throw 'Install Package CD from the original signed-in Windows user in a non-elevated interactive terminal.'
}
if ($data.interval -lt 60) { throw 'Windows Scheduled Tasks require intervalSeconds of at least 60.' }
$taskName = 'Aglit-Package-CD'
if (Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $taskName) {
  throw 'Package CD is already installed; keep its source path or remove the stopped task before replacing its definition.'
}
# Reject junctions/symlinks and foreign-owned state before creating or changing it.
$ancestor = [IO.DirectoryInfo]::new($data.state)
while ($null -ne $ancestor) {
  if ($ancestor.Exists -and ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'State paths must not contain reparse points.' }
  $ancestor = $ancestor.Parent
}
if (Test-Path -LiteralPath $data.state) {
  if (-not (Test-Path -LiteralPath $data.state -PathType Container) -or
      (Get-Acl -LiteralPath $data.state).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Package CD state must be a directory owned by the current user.'
  }
}
$log = Join-Path $data.state 'runner.log'
if (Test-Path -LiteralPath $log) {
  $item = Get-Item -LiteralPath $log -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-Acl -LiteralPath $log).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Runner log must be a regular file owned by the current user.'
  }
}
# Persist DACL changes only. Set-Acl can request SACL privileges for a protected
# DACL; the original nonadmin owner must not need audit or owner privileges.
function SetPrivateDacl($item, $access, $inheritance) {
  $item.Refresh()
  if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Package CD paths must remain owned by the original user.'
  }
  $item.SetAccessControl($access)
  $item.Refresh()
  $actual = $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access)
  $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value -or
      -not $actual.AreAccessRulesProtected -or $rules.Count -ne 2 -or
      @($rules | Where-Object { $_.IdentityReference.Value -eq $identity.User.Value }).Count -ne 1 -or
      @($rules | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-18' }).Count -ne 1 -or
      @($rules | Where-Object {
        $_.IsInherited -or $_.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        $_.InheritanceFlags -ne $inheritance -or
        $_.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None
      }).Count -ne 0) {
    throw 'Package CD private DACL or owner changed.'
  }
}
[IO.Directory]::CreateDirectory($data.state) | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-18'), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
SetPrivateDacl ([IO.DirectoryInfo]::new($data.state)) $acl ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit)
if (-not (Test-Path -LiteralPath $log)) { [IO.File]::WriteAllText($log, '') }
$logAcl = New-Object Security.AccessControl.FileSecurity
$logAcl.SetAccessRuleProtection($true, $false)
$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'Allow'))
$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-18'), 'FullControl', 'Allow'))
SetPrivateDacl ([IO.FileInfo]::new($log)) $logAcl ([Security.AccessControl.InheritanceFlags]::None)
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powershell -WorkingDirectory $data.cwd -Argument ('-NoLogo -NoProfile -NonInteractive -EncodedCommand ' + $data.encodedRunner)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval ([TimeSpan]::FromSeconds($data.interval))
# Task Scheduler defaults to BelowNormal; native packaging requires Normal.
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 4
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger -Settings $settings -Principal $taskPrincipal | Out-Null
Write-Output ('Installed ' + $taskName + ': poll every ' + $data.interval + 's while this user is signed in. Status: ' + $data.state)
