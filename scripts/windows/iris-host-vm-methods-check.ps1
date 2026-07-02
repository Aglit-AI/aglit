param(
  [string]$VmName = 'Aglit-Windows-VM'
)

$ErrorActionPreference = 'Stop'

$vm = Get-VM -Name $VmName -ErrorAction Stop
[ordered]@{
  name = $vm.Name
  state = [string]$vm.State
  methods = @(
    $vm | Get-Member -MemberType Method |
      Select-Object -ExpandProperty Name |
      Sort-Object
  )
} | ConvertTo-Json -Compress -Depth 4
