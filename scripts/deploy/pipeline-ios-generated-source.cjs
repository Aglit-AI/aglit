'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
// CocoaPods and compiled-resource preparation rewrite only these tracked inputs.
const generated=['packages/mobile-app/ios/AglitAI.xcodeproj/project.pbxproj','packages/mobile-app/ios/AglitAI/Info.plist'];
function preserveGeneratedSource({root,source,runId,native,files,generatedNames=generated}){
 const selected=generatedNames;
 const lane=process.env.AGLIT_PIPELINE_BUILD_LANE;
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:2000000}).trim();
 const regular=file=>{const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Generated source custody changed');return s;};
 const custody=()=>{
  if(!path.isAbsolute(lane||'')||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,root,source)||fs.realpathSync(root)!==root||(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||process.env.AGLIT_PIPELINE_BUILD_JOB_ID)!==runId||git(['rev-parse','HEAD'])!==source)throw Error('Generated source is outside the current Pipeline lane');
  const file=path.join(lane,'.build-lock/owner.json');const stat=regular(file);if(stat.mode&0o077)throw Error('Pipeline build lock is not private');
  const owner=JSON.parse(fs.readFileSync(file,'utf8'));
  if(owner.jobId!==runId||owner.source!==source||!Number.isSafeInteger(owner.pid))throw Error('Another release owns this Pipeline lane');
  let pid=process.pid;
  for(let i=0;i<64&&pid>1&&pid!==owner.pid;i++)pid=Number(process.platform==='win32'?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-CimInstance Win32_Process -Filter \"ProcessId=${pid}\").ParentProcessId`],{encoding:'utf8',timeout:5000}).trim():execFileSync('/bin/ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8',timeout:5000}).trim());
  if(pid!==owner.pid)throw Error('Current compiler is not a child of the Pipeline owner');
  git(['diff','--cached','--quiet']);
 };
 custody();
 const originals=new Map(selected.map(name=>{const file=path.join(root,name),stat=regular(file),bytes=fs.readFileSync(file);if(digest(bytes)!==files[name])throw Error('Original generated source differs from recipe');return [name,{bytes,mode:stat.mode&0o777}];}));
 return ()=>{
  custody();
  const changed=git(['diff','--name-only','HEAD']).split('\n').filter(Boolean);
  if(changed.some(name=>!selected.includes(name)))throw Error('Unrelated source edits preserved; Pipeline lane was not reset');
  if(!changed.length)return;
  const checkpoint=path.join(native,'generated-source-checkpoint');fs.mkdirSync(checkpoint,{mode:0o700});
  const snapshots=new Map(changed.map(name=>{
   const file=path.join(root,name);let stat,bytes;
   try{stat=regular(file);bytes=fs.readFileSync(file);}catch(error){if(error.code!=='ENOENT')throw error;return [name,{stat:null,bytes:null}];}
   const target=path.join(checkpoint,name);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.writeFileSync(target,bytes,{flag:'wx',mode:0o600});return [name,{stat,bytes}];
  }));
  fs.writeFileSync(path.join(checkpoint,'receipt.json'),JSON.stringify({source,runId,files:Object.fromEntries(changed.map(name=>[name,{originalSha256:digest(originals.get(name).bytes),generatedSha256:snapshots.get(name).bytes===null?null:digest(snapshots.get(name).bytes)}]))})+'\n',{flag:'wx',mode:0o600});
  for(const name of changed){
   custody();const file=path.join(root,name),before=snapshots.get(name);
   if(before.stat){
    const now=regular(file);
    if(now.ino!==before.stat.ino||now.mtimeMs!==before.stat.mtimeMs||now.ctimeMs!==before.stat.ctimeMs||!fs.readFileSync(file).equals(before.bytes))throw Error('Generated source changed after checkpoint; preserved');
   }else{
    try{fs.lstatSync(file);throw Error('Generated source reappeared after checkpoint; preserved');}catch(error){if(error.code!=='ENOENT')throw error;}
   }
   // Replace only the checkpointed generated inputs with their frozen bytes.
   const temp=file+'.pipeline-'+runId;fs.writeFileSync(temp,originals.get(name).bytes,{flag:'wx',mode:originals.get(name).mode});fs.renameSync(temp,file);
  }
  git(['diff','--quiet','HEAD']);
  console.log('Checkpointed generated build metadata; frozen Pipeline source restored and caches retained');
 };
}
module.exports={preserveGeneratedSource};
