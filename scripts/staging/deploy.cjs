#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const {privateJson,ORIGIN}=require('./runtime.cjs');
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
function target(){
 const value=privateJson(path.join(os.homedir(),'.aglit-ai/staging/target.json'));
 if(value.version!==1||!/^\/[a-zA-Z0-9_./ -]+$/.test(value.nodeBinary)||value.nodeBinary.split('/').includes('..'))throw Error('Explicit staging target and Node binary required');
 if(value.mode==='local'){
  const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
  if(value.hardwareUuid!==uuid)throw Error('Local staging target is not the verified original physical host');
 }else if(value.mode!=='ssh'||!/^[-a-zA-Z0-9_.]+@[-a-zA-Z0-9_.]+$/.test(value.sshTarget))throw Error('Existing authorized staging SSH target required');
 return value;
}
function command(executable,args){const result=spawnSync(executable,args,{stdio:'inherit',timeout:180000});if(result.status!==0)throw Error('Staging '+executable+' failed ('+(result.error?.code||result.signal||'exit '+result.status)+'); candidate state remains available for inspection');}
function onTarget(selected,script){
 command(selected.mode==='local'?'/bin/sh':'ssh',selected.mode==='local'?['-c',script]:['-o','BatchMode=yes',selected.sshTarget,script]);
}
async function deploy(){
 const selected=target();
 // Confirm the target is already provisioned before spending resources on a build.
 onTarget(selected,'test -f "$HOME/.aglit-ai/staging/host.json" && test -f "$HOME/.aglit-ai/staging/serverconfig.json" && test -f "$HOME/.aglit-ai/staging/auth.env"');
 const artifact=await require('./prepare.cjs').prepare();
 const source=JSON.parse(fs.readFileSync(path.join(artifact,'manifest.json'),'utf8'));
 const owner=require('node:crypto').randomUUID();
 const reserve=`const fs=require('fs'),path=require('path'),os=require('os');const s=path.join(os.homedir(),'.aglit-ai/staging');fs.mkdirSync(path.join(s,'transfer.lock'),{mode:0o700});fs.writeFileSync(path.join(s,'transfer.lock/source'),${JSON.stringify(source.sourceSha)},{mode:0o600});fs.writeFileSync(path.join(s,'transfer.lock/owner'),${JSON.stringify(owner)},{mode:0o600});const p=path.join(s,'incoming');fs.mkdirSync(p,{recursive:true,mode:0o700});const a=path.join(p,'artifact');if(fs.existsSync(a)){if(fs.realpathSync(a)!==a)throw Error('Original incoming staging directory required');fs.rmSync(a,{recursive:true});}`;
 onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(reserve));
 const archive=path.join(artifact,'../transfer.tar.gz');
 let installStarted=false;
 try{
  if(selected.mode==='local')fs.cpSync(artifact,path.join(os.homedir(),'.aglit-ai/staging/incoming/artifact'),{recursive:true});
  else{
   // One archive avoids an SSH round trip for every renderer asset.
   command('/usr/bin/tar',['-czf',archive,'-C',path.dirname(artifact),path.basename(artifact)]);
   command('scp',['-q',archive,selected.sshTarget+':.aglit-ai/staging/incoming/transfer.tar.gz']);
   onTarget(selected,'/usr/bin/tar -xzf "$HOME/.aglit-ai/staging/incoming/transfer.tar.gz" -C "$HOME/.aglit-ai/staging/incoming" && /bin/rm "$HOME/.aglit-ai/staging/incoming/transfer.tar.gz"');
  }
  installStarted=true;
  onTarget(selected,quote(selected.nodeBinary)+' "$HOME/.aglit-ai/staging/incoming/artifact/install.cjs"');
 }catch(error){
  // A failed copy has never admitted an installer. Release only our exact lock.
  // An uncertain installer keeps its lock and candidate for original-host recovery.
  if(!installStarted){
   const release=`const fs=require('fs'),path=require('path'),os=require('os');const p=path.join(os.homedir(),'.aglit-ai/staging/transfer.lock');if(fs.realpathSync(p)!==p||fs.readFileSync(path.join(p,'source'),'utf8')!==${JSON.stringify(source.sourceSha)}||fs.readFileSync(path.join(p,'owner'),'utf8')!==${JSON.stringify(owner)})throw Error('Staging transfer owner changed');fs.unlinkSync(path.join(p,'owner'));fs.unlinkSync(path.join(p,'source'));fs.rmdirSync(p);`;
   try{onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(release));}catch(recovery){error.message+='; transfer cleanup requires inspection: '+recovery.message;}
  }
  throw error;
 }finally{if(fs.existsSync(archive))fs.unlinkSync(archive);}
 console.log('Staging deployment submitted for '+source.sourceSha+' at '+ORIGIN+'; acceptance must complete before production');
}
module.exports={target,quote,onTarget};if(require.main===module)deploy().catch(e=>{console.error(e.message);process.exitCode=1;});
