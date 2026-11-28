/** Private main-process transport only. This is never an IPC/tool code input.
 * Fixed programs and their private records enter one owned guest process through
 * stdin; the Windows command line contains only this bounded trampoline. */
export const customerWindowsGuestProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$raw=[Console]::In.ReadToEnd()
if($raw.Length -gt 8MB){throw 'Bounded private guest record required'}
$packet=$raw|ConvertFrom-Json
if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'code,data,scope' -or $packet.code -isnot [string] -or $packet.data -isnot [string] -or $packet.code.Length -gt 349528 -or $packet.data.Length -gt 5592408 -or $packet.code -cnotmatch '^[A-Za-z0-9+/]+={0,2}$' -or $packet.data -cnotmatch '^[A-Za-z0-9+/]+={0,2}$'){throw 'Closed private guest record required'}
if((@($packet.scope.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'guestHardwareId,guestSid' -or $packet.scope.guestHardwareId -isnot [string] -or $packet.scope.guestHardwareId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or ($null -ne $packet.scope.guestSid -and ($packet.scope.guestSid -isnot [string] -or $packet.scope.guestSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$'))){throw 'Closed original guest scope required'}
$__aglitHardware=[string]$packet.scope.guestHardwareId
$__aglitSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$__aglitProcess=$PID
function AssertOriginalGuest {
 if($PID -ne $__aglitProcess -or !((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $__aglitHardware -or [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $__aglitSid -or $__aglitSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or ($null -ne $packet.scope.guestSid -and $packet.scope.guestSid -cne $__aglitSid)){throw 'Original guest process custody changed'}
}
AssertOriginalGuest
$__aglitCode=$null;$__aglitData=$null;$__aglitReader=$null
try {
 $__aglitCode=[Convert]::FromBase64String($packet.code);$__aglitData=[Convert]::FromBase64String($packet.data)
 if($__aglitCode.Length -lt 2 -or $__aglitCode.Length -gt 262144 -or $__aglitCode.Length%2 -ne 0 -or $__aglitData.Length -lt 2 -or $__aglitData.Length -gt 4MB){throw 'Actual bounded guest program required'}
 $__aglitReader=[IO.StringReader]::new([Text.UTF8Encoding]::new($false,$true).GetString($__aglitData))
 [Console]::SetIn($__aglitReader)
 AssertOriginalGuest
 & ([ScriptBlock]::Create([Text.UnicodeEncoding]::new($false,$false,$true).GetString($__aglitCode)))
 AssertOriginalGuest
} finally {
 if($__aglitReader){$__aglitReader.Dispose()}
 if($__aglitCode){[Array]::Clear($__aglitCode,0,$__aglitCode.Length)}
 if($__aglitData){[Array]::Clear($__aglitData,0,$__aglitData.Length)}
}
`;
