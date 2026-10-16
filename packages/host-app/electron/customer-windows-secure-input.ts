import path from 'node:path';
import {spawn} from 'node:child_process';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
const prompt=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $r.sid){throw 'Original native Windows user required'}
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class AglitGuestPasswordPrompt {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct Info {public int cbSize;public IntPtr hwndParent;public string message;public string caption;public IntPtr banner;}
 [DllImport("credui.dll",CharSet=CharSet.Unicode,EntryPoint="CredUIPromptForCredentialsW")] public static extern int Prompt(ref Info info,string target,IntPtr reserved,int error,StringBuilder user,int maxUser,StringBuilder password,int maxPassword,ref bool save,int flags);
}
'@
$info=New-Object AglitGuestPasswordPrompt+Info
$info.cbSize=[Runtime.InteropServices.Marshal]::SizeOf([type][AglitGuestPasswordPrompt+Info])
$info.hwndParent=[IntPtr]::new([int64]::Parse($r.parentHandle))
$info.message='Create a password for your mini computer. Use this password when you open it.'
$info.caption='Your mini computer password'
$user=[Text.StringBuilder]::new(512);[void]$user.Append('aglit')
$password=[Text.StringBuilder]::new(256);$save=$false
# Generic application credential, no save/cache, fixed username.
$result=[AglitGuestPasswordPrompt]::Prompt([ref]$info,('Aglit Mini Computer '+$r.vmId),[IntPtr]::Zero,0,$user,512,$password,256,[ref]$save,0x40000 -bor 0x80 -bor 0x2 -bor 0x8 -bor 0x100000)
if($result -eq 1223){[Console]::Write('cancelled');exit 0}
if($result -ne 0 -or $user.ToString() -ne 'aglit'){throw 'Native password choice unavailable'}
$value=$password.ToString()
if($value.Length -lt 12 -or $value.Length -gt 128 -or $value -match '[\x00-\x1f\x7f]'){throw 'Use a password of 12 to 128 characters'}
$bytes=[Text.Encoding]::UTF8.GetBytes($value)
try{[Console]::Write([Convert]::ToBase64String($bytes))}finally{[Array]::Clear($bytes,0,$bytes.Length);$password.Clear()|Out-Null}
`;
/** Native main only. Capture stdout privately; never send the result to renderer/HTTP/logs. */
export async function requestCustomerWindowsGuestPassword(deps:{vmId:string;parentWindowHandle:Buffer;signal:AbortSignal;assertLive():Promise<void>}):Promise<Buffer>{
 if(process.platform!=='win32'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deps.vmId)||![4,8].includes(deps.parentWindowHandle.length))throw new Error('Native Windows password choice required');
 await deps.assertLive();const original=await readCustomerWindowsNativeFacts();const root=process.env.SystemRoot;if(!root||!/^[A-Za-z]:\\[^\r\n]+$/.test(root))throw new Error('Native Windows system required');
 const parentHandle=deps.parentWindowHandle.length===8?deps.parentWindowHandle.readBigUInt64LE().toString():String(deps.parentWindowHandle.readUInt32LE());
 const bytes=await new Promise<Buffer>((resolve,reject)=>{
  const child=spawn(path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(prompt,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','ignore'],signal:deps.signal});
  const chunks:Buffer[]=[];let length=0;let failed=false;const timer=setTimeout(()=>{failed=true;child.kill();},10*60*1000);
  child.stdout.on('data',chunk=>{length+=chunk.length;if(length>2048){chunk.fill(0);failed=true;child.kill();}else chunks.push(chunk);});child.on('error',()=>{failed=true;});child.stdin.on('error',()=>{failed=true;});
  child.once('close',code=>{clearTimeout(timer);const output=Buffer.concat(chunks);for(const chunk of chunks)chunk.fill(0);if(failed||code!==0||deps.signal.aborted){output.fill(0);reject(new Error('Native password choice cancelled'));}else resolve(output);});
  child.stdin.end(JSON.stringify({vmId:deps.vmId,sid:original.sid,parentHandle}));
 });
 try{await deps.assertLive();const current=await readCustomerWindowsNativeFacts();if(current.sid!==original.sid||current.hostBinding!==original.hostBinding||bytes.toString('utf8')==='cancelled')throw new Error('Native password choice cancelled');const text=bytes.toString('utf8');if(! /^[A-Za-z0-9+/]+={0,2}$/.test(text))throw new Error('Native password unavailable');const password=Buffer.from(text,'base64');const value=password.toString('utf8');if(value.length<12||value.length>128||/[\x00-\x1f\x7f]/.test(value)||!Buffer.from(value).equals(password)){password.fill(0);throw new Error('Native password unavailable');}return password;}finally{bytes.fill(0);}
}
