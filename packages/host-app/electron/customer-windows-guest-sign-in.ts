/** Native main-only decision. Password bytes never cross renderer IPC. */
export type CustomerWindowsGuestSignInChoice={mode:'automatic'}|{mode:'password';password:Buffer};
export const customerWindowsGuestSignIn=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -ne $r.owner.guestSid -or !((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId){throw 'Original native Windows guest required'}
if($r.user -cnotin @('aglit','admin') -or [Security.Principal.WindowsIdentity]::GetCurrent().Name.Split('\')[-1] -cne $r.user){throw 'Original customer guest account required'}
if($r.mode -notin @('automatic','password')){throw 'Explicit guest sign-in choice required'}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AglitGuestLsa {
 [StructLayout(LayoutKind.Sequential)] struct Attributes {public uint Length;public IntPtr RootDirectory;public IntPtr ObjectName;public uint AttributesValue;public IntPtr SecurityDescriptor;public IntPtr SecurityQualityOfService;}
 [StructLayout(LayoutKind.Sequential)] struct Text {public ushort Length;public ushort MaximumLength;public IntPtr Buffer;}
 [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system,ref Attributes attributes,uint access,out IntPtr handle);
 [DllImport("advapi32.dll")] static extern uint LsaStorePrivateData(IntPtr handle,ref Text key,IntPtr value);
 [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr handle);
 [DllImport("advapi32.dll")] static extern uint LsaNtStatusToWinError(uint status);
 public static void SetPassword(string password) {
  Attributes attrs=new Attributes();attrs.Length=(uint)Marshal.SizeOf(typeof(Attributes));IntPtr handle=IntPtr.Zero;IntPtr keyBuffer=IntPtr.Zero;IntPtr valueBuffer=IntPtr.Zero;IntPtr valueStruct=IntPtr.Zero;
  try {uint status=LsaOpenPolicy(IntPtr.Zero,ref attrs,0x20,out handle);if(status!=0)throw new InvalidOperationException("Guest LSA access unavailable");
   keyBuffer=Marshal.StringToHGlobalUni("DefaultPassword");Text key=new Text();key.Length=30;key.MaximumLength=32;key.Buffer=keyBuffer;
   if(password!=null){valueBuffer=Marshal.StringToHGlobalUni(password);Text value=new Text();value.Length=checked((ushort)(password.Length*2));value.MaximumLength=checked((ushort)(value.Length+2));value.Buffer=valueBuffer;valueStruct=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Text)));Marshal.StructureToPtr(value,valueStruct,false);}
   status=LsaStorePrivateData(handle,ref key,valueStruct);if(status!=0&&!(password==null&&LsaNtStatusToWinError(status)==2))throw new InvalidOperationException("Guest LSA secret unavailable");
  } finally {if(valueBuffer!=IntPtr.Zero){for(int i=0;i<password.Length*2+2;i++)Marshal.WriteByte(valueBuffer,i,0);Marshal.FreeHGlobal(valueBuffer);}if(valueStruct!=IntPtr.Zero)Marshal.FreeHGlobal(valueStruct);if(keyBuffer!=IntPtr.Zero)Marshal.FreeHGlobal(keyBuffer);if(handle!=IntPtr.Zero)LsaClose(handle);}
 }
}
'@
$winlogon='HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if($r.mode -eq 'password'){
 if($r.changePassword){$account=[ADSI]('WinNT://'+$env:COMPUTERNAME+'/'+$r.user+',user');$account.ChangePassword([string]$r.oldPassword,[string]$r.newPassword)}
 Set-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '0'
 [AglitGuestLsa]::SetPassword($null)
}else{
 [AglitGuestLsa]::SetPassword([string]$r.password)
 Set-ItemProperty -LiteralPath $winlogon -Name DefaultUserName -Value ([string]$r.user)
 Set-ItemProperty -LiteralPath $winlogon -Name DefaultDomainName -Value $env:COMPUTERNAME
 Set-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '1'
}
Remove-ItemProperty -LiteralPath $winlogon -Name DefaultPassword -ErrorAction SilentlyContinue
Remove-ItemProperty -LiteralPath $winlogon -Name AutoLogonCount -ErrorAction SilentlyContinue
if(Get-ItemProperty -LiteralPath $winlogon -Name DefaultPassword -ErrorAction SilentlyContinue){throw 'Plaintext guest password prohibited'}
if((Get-ItemPropertyValue -LiteralPath $winlogon -Name AutoAdminLogon) -ne $(if($r.mode -eq 'automatic'){'1'}else{'0'})){throw 'Guest sign-in configuration unavailable'}
[Console]::Write('configured')
`;
