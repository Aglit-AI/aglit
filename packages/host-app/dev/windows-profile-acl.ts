// Development only. Reuse signed Windows PowerShell, checking the live owner/DACL
// on every query. Generated unsigned executables may be blocked by Application Control.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {app} from 'electron';
import {windowsProfileAcl as original} from '../../desktop-app/electron/customer-windows-profile-acl';
export {prepareWindowsProfileAclBinding} from '../../desktop-app/electron/customer-windows-profile-acl';
import {ensureCustomerWindowsPrivateDirectory} from '../../desktop-app/electron/customer-windows-private-custody';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../../desktop-app/electron/customer-windows-native';
import source from './windows-profile-acl.ps1';
let helper:{pipe:number;child:ChildProcess;root:string}|undefined;
const close=()=>{const held=helper;helper=undefined;if(held){try{fs.closeSync(held.pipe);}catch{}held.child.kill();}};
export async function configureDevelopmentWindowsAcl(profile:string){
 if(process.platform!=='win32'||process.env.NODE_ENV!=='development'||helper||!original(profile,false))throw Error('Original private development profile required');
 const directory=path.win32.join(profile,'development-acl-session-'+randomUUID());
 await ensureCustomerWindowsPrivateDirectory(directory,true);
 const file=path.win32.join(directory,'verify.ps1');await fs.promises.writeFile(file,'\ufeff'+source,{flag:'wx'});
 const pipe='aglit-development-acl-'+randomUUID();
 const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',file],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']});
 child.stderr!.resume();child.stdin!.on('error',()=>{});
 try{
  await new Promise<void>((resolve,reject)=>{
   let output='';const timer=setTimeout(()=>reject(Error('Native development verifier unavailable')),10000);
   child.stdout!.on('data',value=>{output+=value.toString();if(output==='ready\r\n'||output==='ready\n'){clearTimeout(timer);resolve();}else if(output.length>32){clearTimeout(timer);reject(Error('Closed development verifier required'));}});
   child.once('error',()=>{clearTimeout(timer);reject(Error('Native development verifier unavailable'));});
   child.once('exit',()=>{clearTimeout(timer);reject(Error('Native development verifier unavailable'));});
   child.stdin!.write(JSON.stringify({pipe,root:profile})+'\n');
  });
  helper={pipe:fs.openSync("\\\\.\\pipe\\"+pipe,'r+'),child,root:profile};
  if(!windowsProfileAcl(profile,false))throw Error('Live native development profile verification failed');
  app.once('will-quit',close);
 }catch(error){close();child.kill();throw error;}
}
export function windowsProfileAcl(profile:string,created:boolean):boolean{
 if(!helper||created)return original(profile,created);
 try{
  if(helper.child.exitCode!==null||!(profile.toLowerCase()===helper.root.toLowerCase()||profile.toLowerCase().startsWith(helper.root.toLowerCase()+"\\")))return false;
  const bytes=Buffer.from(JSON.stringify({path:profile})+'\n');let written=0;
  while(written<bytes.length)written+=fs.writeSync(helper.pipe,bytes,written,bytes.length-written,null);
  const result=Buffer.alloc(3);let read=0;
  while(read<2){const n=fs.readSync(helper.pipe,result,read,1,null);if(!n)return false;read+=n;if(result[read-1]===10)break;}
  // StreamWriter uses the native CRLF newline. Consume its final LF too.
  if(read===2&&result[1]===13){if(fs.readSync(helper.pipe,result,2,1,null)!==1||result[2]!==10)return false;}
  return result[0]===49&&(result[1]===10||result[1]===13&&result[2]===10);
 }catch{return false;}
}
