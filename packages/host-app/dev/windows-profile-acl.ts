// Unpackaged development only; production retains its existing native policy.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {windowsProfileAcl as original} from '../electron/customer-windows-profile-acl';
import {ensureCustomerWindowsPrivateDirectory,runCustomerWindowsVerification} from '../electron/customer-windows-private-custody';
import {customerWindowsPowerShellEnvironment} from '../electron/customer-windows-native';
import source from './windows-profile-acl.cs';
let helper:{file:string;sha256:string}|undefined;
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export async function configureDevelopmentWindowsAcl(profile:string){
 if(process.platform!=='win32'||process.env.NODE_ENV!=='development'||helper||!original(profile,false))throw Error('Original private development profile required');
 console.log('Host development: native ACL source admitted');
 const root=path.win32.join(profile,'development-native-acl-v1');await ensureCustomerWindowsPrivateDirectory(root);
 const folder=path.win32.join(root,randomUUID());await ensureCustomerWindowsPrivateDirectory(folder,true);
 console.log('Host development: native ACL directory ready');
 const input=path.win32.join(folder,'ProfileAcl.cs'),output=path.win32.join(folder,'ProfileAcl.exe');
 await fs.promises.writeFile(input,source,{flag:'wx'});
 const result=await runCustomerWindowsVerification(String.raw`$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'output,source' -or [IO.Path]::GetDirectoryName($r.source) -ine [IO.Path]::GetDirectoryName($r.output) -or $r.source.Contains('"') -or $r.output.Contains('"')){throw 'Closed native development compilation required'}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$start.Arguments='/nologo /target:winexe /optimize+ /out:"'+$r.output+'" "'+$r.source+'"'
$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
$p=[Diagnostics.Process]::new();$p.StartInfo=$start
try{if(!$p.Start()){throw 'Native development compiler unavailable'};$out=$p.StandardOutput.ReadToEndAsync();$err=$p.StandardError.ReadToEndAsync();if(!$p.WaitForExit(8000)){$p.Kill();throw 'Native compilation expired'};if($p.ExitCode -ne 0){throw 'Native compilation failed'};[Console]::Write('compiled')}finally{$p.Dispose()}
`,{source:input,output});
 console.log('Host development: native ACL compiled');
 if(result!=='compiled'||await fs.promises.readFile(input,'utf8')!==source)throw Error('Fixed development verifier source required');
 const st=await fs.promises.lstat(output);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1024||st.size>65536)throw Error('Native development verifier required');
 helper=Object.freeze({file:output,sha256:hash(await fs.promises.readFile(output))});
 if(!windowsProfileAcl(profile,false))throw Error('Live native development profile verification failed');
}
/** Every invocation reads the live owner/DACL; only executable bytes are pinned. */
export function windowsProfileAcl(profile:string,created:boolean):boolean{
 if(!helper||created)return original(profile,created);
 try{
  const st=fs.lstatSync(helper.file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(helper.file).toLowerCase()!==helper.file.toLowerCase()||hash(fs.readFileSync(helper.file))!==helper.sha256)return false;
  return execFileSync(helper.file,[profile],{encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['ignore','pipe','ignore']}).trim()==='private';
 }catch{return false;}
}
