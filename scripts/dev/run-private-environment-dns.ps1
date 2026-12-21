# Fixed private DNS scheduled-task launcher for the original Windows controller.
# Deployment and verification: docs/development/private-environment-dns.md
$ErrorActionPreference='Stop'
$taskDnsRoot='C:/Users/shiki/.aglit-ai/development/private-dns'
if((Get-CimInstance Win32_ComputerSystemProduct).UUID -cne '89A8789A-A446-7914-AD3D-D843AE4E4089'){throw 'Original DNS controller required'}
if($env:COMPUTERNAME -cne 'DESKTOP-M7SSBMQ' -or $env:USERNAME -ine 'shiki'){throw 'Original DNS account required'}
$taskTail=(& 'C:/Program Files/Tailscale/tailscale.exe' status --json --peers=false | ConvertFrom-Json)
if($taskTail.Self.NodeID -ne 4162605987231746 -or !$taskTail.MagicDNSSuffix -or $taskTail.Self.DNSName -cne ('eglit.'+$taskTail.MagicDNSSuffix.TrimEnd('.')+'.') -or @($taskTail.TailscaleIPs).Count -lt 1){throw 'Original Tailscale DNS binding required'}
if((Get-FileHash -Algorithm SHA256 -LiteralPath "$taskDnsRoot/bin/coredns.exe").Hash -cne '8B544EB7DF51FC8342FB15C2671647A76235191C51DE783DC1464F3911E1FE75'){throw 'Reviewed CoreDNS binary required'}
$env:GOMAXPROCS='1'
$taskDnsProcess=Start-Process -FilePath "$taskDnsRoot/bin/coredns.exe" -ArgumentList @('-conf',"$taskDnsRoot/Corefile") -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput "$taskDnsRoot/service.log" -RedirectStandardError "$taskDnsRoot/service-error.log"
exit $taskDnsProcess.ExitCode
