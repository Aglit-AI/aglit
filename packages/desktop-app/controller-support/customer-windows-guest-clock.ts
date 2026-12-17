// OpenVMM offers no Hyper-V time-sync integration, and a guest restored from a
// saved state resumes with the clock it was saved at. Windows' default limit
// refuses any correction over 15 hours, so a guest left suspended for a day
// stays in the past: TLS, sign-in and project confirmation then fail. Applied
// at every guest start: no correction limit, a 15-minute poll and a forced
// resync now. Reports what it did; it never throws for a missing network.
export const customerWindowsGuestClockPolicy=String.raw`
$ErrorActionPreference='Stop'
$null=[Console]::In.ReadToEnd()
$identity=[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if(!$identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){[pscustomobject]@{state='unelevated'}|ConvertTo-Json -Compress;exit 0}
$system=Join-Path $env:SystemRoot 'System32'
$reg=Join-Path $system 'reg.exe';$sc=Join-Path $system 'sc.exe';$w32tm=Join-Path $system 'w32tm.exe'
$config='HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config'
$client='HKLM\SYSTEM\CurrentControlSet\Services\W32Time\TimeProviders\NtpClient'
function Native([string]$label,[string]$exe,[string[]]$arguments){
 $output=& $exe @arguments 2>&1|Out-String
 if($LASTEXITCODE -ne 0){throw ($label+' failed ('+$LASTEXITCODE+'): '+$output.Trim())}
}
Native 'MaxPosPhaseCorrection' $reg @('add',$config,'/v','MaxPosPhaseCorrection','/t','REG_DWORD','/d','0xFFFFFFFF','/f')
Native 'MaxNegPhaseCorrection' $reg @('add',$config,'/v','MaxNegPhaseCorrection','/t','REG_DWORD','/d','0xFFFFFFFF','/f')
Native 'SpecialPollInterval' $reg @('add',$client,'/v','SpecialPollInterval','/t','REG_DWORD','/d','900','/f')
Native 'W32Time start type' $sc @('config','W32Time','start=','auto')
if((Get-Service W32Time).Status -ne 'Running'){Start-Service W32Time}
Native 'W32Time peers' $w32tm @('/config','/manualpeerlist:time.windows.com,0x9','/syncfromflags:manual','/update')
$before=[DateTime]::UtcNow
$resync=& $w32tm '/resync' '/force' 2>&1|Out-String
$resynced=$LASTEXITCODE -eq 0
[pscustomobject]@{state='configured';resynced=$resynced;stepSeconds=[int]([DateTime]::UtcNow-$before).TotalSeconds;detail=$(if($resynced){''}else{$resync.Trim().Substring(0,[Math]::Min(300,$resync.Trim().Length))})}|ConvertTo-Json -Compress
`;
