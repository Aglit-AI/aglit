# Fixed public-only probe. Its caller supervises this exact native process and
# terminates it on deadline; no guest credential, stdin or profile is consumed.
param(
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$VmId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9-]{36}$')][string]$ExpectedHostUuid,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$ExpectedRuntimeSid
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$failureStage='runtime-user'
try{
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $ExpectedRuntimeSid){throw 'Original scope required'}
 $failureStage='physical-host';if(([string](Get-CimInstance Win32_ComputerSystemProduct).UUID).ToLowerInvariant() -cne $ExpectedHostUuid.ToLowerInvariant()){throw 'Original scope required'}
 $failureStage='sealed-registry'
 $st=Get-Item -LiteralPath $RegistryPath -Force
 if(![IO.Path]::IsPathRooted($RegistryPath) -or [IO.Path]::GetFullPath($RegistryPath) -ine $RegistryPath -or $st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt 4194304 -or (Get-FileHash -LiteralPath $RegistryPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $RegistrySha256){throw 'Reviewed public registry required'}
 $registry=(Get-Content -LiteralPath $RegistryPath -Raw)|ConvertFrom-Json
 $failureStage='registered-device';$devices=@($registry|Where-Object {$_.deviceId -ceq $DeviceId})
 if($devices.Count -ne 1 -or $devices[0].platform -cne 'win' -or $devices[0].runtimeTarget -cne 'vm' -or $devices[0].rolloutEnabled -ne $true){throw 'Original device required'}
 $failureStage='existing-vm';$vm=Get-VM -Id ([guid]$VmId);if($vm.Name -cne $devices[0].vmName -or $vm.State -ne 'Running'){throw 'Original running VM required'}
 $failureStage='registered-host-address';$dns=if($devices[0].rolloutHostDns){[string]$devices[0].rolloutHostDns}else{[string]$devices[0].dns}
 $local=@(Get-NetIPAddress|ForEach-Object {$_.IPAddress})
 if(!@([Net.Dns]::GetHostAddresses($dns)|Where-Object {$local -contains $_.IPAddressToString}).Count){throw 'Original registered host required'}
 [pscustomobject]@{kind='aglit-managed-windows-scope-proof-v1';deviceId=$DeviceId;vmId=$VmId;hostUuid=$ExpectedHostUuid.ToLowerInvariant();runtimeSid=$ExpectedRuntimeSid;scopeConfirmed=$true}|ConvertTo-Json -Compress
}catch{[pscustomobject]@{kind='aglit-managed-windows-scope-proof-v1';scopeConfirmed=$false;failureStage=$failureStage}|ConvertTo-Json -Compress;exit 2}
