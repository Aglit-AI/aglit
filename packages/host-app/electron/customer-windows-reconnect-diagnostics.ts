import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ensureCustomerWindowsPrivateDirectory,runCustomerWindowsVerification} from '../../desktop-app/electron/customer-windows-private-custody';

const writeReceipt=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
$bytes=[Convert]::FromBase64String($r.bytes);if($bytes.Length -gt 4096){throw 'Bounded reconnect diagnostic required'}
$stream=[IO.FileStream]::new($r.file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
[Console]::Write('saved')
`;

/** Persist only fixed classifications, never raw exceptions, stderr or grants. */
export async function recordCustomerWindowsReconnectFailure(root:string,phase:string,error:unknown){
 try{
  const phases=['enrollment','transport','relay','identity','proxy','startup','cleanup-producers','cleanup-preflight','cleanup-vm','cleanup-computers','cleanup-relays','cleanup-server','cleanup-custody'];if(!phases.includes(phase))return;
  const e=error as {name?:unknown;code?:unknown;message?:unknown;stderr?:unknown;exitCode?:unknown};
  const text=typeof e?.message==='string'?e.message:'';
  const native=/Owned guest program failed ([A-Za-z][A-Za-z0-9]{0,80}Exception):([0-9]{1,6}):guard(-?[0-9]{1,5})/.exec(typeof e?.stderr==='string'?e.stderr:'');
  const guard=/(?:Guest UI initialization failed |Native UI stream failed )([A-Za-z][A-Za-z0-9]{0,80}):([0-9]{1,6}):guard(-?[0-9]{1,5})(?::resource([0-9]{1,3}))?/.exec(text);
  let sourceCommit:string|null=null;
  try{const entry=JSON.parse(fs.readFileSync(path.join(process.resourcesPath,'customer-host-entry.json'),'utf8'));if(/^[a-f0-9]{40}$/.test(entry.sourceCommit))sourceCommit=entry.sourceCommit;}catch{}
  const record={kind:'aglit-windows-reconnect-failure-v1',phase,pid:process.pid,observedAt:new Date().toISOString(),sourceCommit,
   errorClass:['Error','TypeError','SyntaxError','ReferenceError','AbortError','AggregateError'].includes(String(e?.name))?e.name:'unknown',
   code:['ENOENT','EPERM','EACCES','EPIPE','ETIMEDOUT','ABORT_ERR'].includes(String(e?.code))?e.code:null,
   category:text==='Suspend is unavailable for this mini computer. Stop it before closing Aglit.'?'suspend-unavailable':text==='Original mini computer custody requires recovery'?'custody-recovery-required':'unclassified',
   timeout:/timed out|timeout/i.test(text),exitCode:typeof e?.exitCode==='number'&&Number.isInteger(e.exitCode)&&e.exitCode>=0&&e.exitCode<=255?e.exitCode:null,
   nativeClass:native?.[1]??guard?.[1]??null,line:native?Number(native[2]):guard?Number(guard[2]):null,
   guard:native?Number(native[3]):guard?Number(guard[3]):null,resource:guard?.[4]?Number(guard[4]):null};
  await ensureCustomerWindowsPrivateDirectory(root);
  const bytes=Buffer.from(JSON.stringify(record));if(bytes.length>4096)return;
  await runCustomerWindowsVerification(writeReceipt,{file:path.join(root,'reconnect-failure-'+randomUUID()+'.json'),bytes:bytes.toString('base64')});
 }catch{/* Preserve the original failure and its owned cleanup. */}
}
