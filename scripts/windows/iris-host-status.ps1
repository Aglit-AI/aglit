$vm = Get-VM -Name 'Aglit-Windows-VM' -ErrorAction Stop | Select-Object Name, State, Status
$services = Get-Service Tailscale, sshd -ErrorAction Stop | Select-Object Name, Status

[ordered]@{
  Hostname = $env:COMPUTERNAME
  Vm = $vm
  Services = @($services)
} | ConvertTo-Json -Depth 4
