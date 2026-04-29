[CmdletBinding()]
param(
  [string]$ComputerName = 'localhost',
  [int]$WinrmPort = 55985,
  [string]$AdminUser = 'WindowsDeveloper',
  [string]$AdminPassword = 'Passw0rd!',
  [string]$TargetUser = 'Aglit VM',
  [string]$TargetPassword = 'REDACTED_GUEST_PASSWORD'
)

$ErrorActionPreference = 'Stop'

function New-Credential([string]$User, [string]$Password) {
  $secure = ConvertTo-SecureString $Password -AsPlainText -Force
  return [System.Management.Automation.PSCredential]::new($User, $secure)
}

$adminCred = New-Credential -User $AdminUser -Password $AdminPassword

Invoke-Command -ComputerName $ComputerName -Port $WinrmPort -Authentication Negotiate -Credential $adminCred -ScriptBlock {
  param($TargetUser, $TargetPassword)

  $securePass = ConvertTo-SecureString $TargetPassword -AsPlainText -Force
  $existing = Get-LocalUser -Name $TargetUser -ErrorAction SilentlyContinue

  if ($null -eq $existing) {
    New-LocalUser -Name $TargetUser -Password $securePass -PasswordNeverExpires -AccountNeverExpires | Out-Null
  } else {
    $existing | Set-LocalUser -Password $securePass
  }

  Add-LocalGroupMember -Group 'Administrators' -Member $TargetUser -ErrorAction SilentlyContinue
  Add-LocalGroupMember -Group 'Remote Desktop Users' -Member $TargetUser -ErrorAction SilentlyContinue
  Write-Host "Configured VM login user '$TargetUser'."
} -ArgumentList $TargetUser, $TargetPassword
