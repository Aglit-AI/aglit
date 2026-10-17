'use strict';
// Retain failed web compilation bytes; this is never an admission or publication receipt.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const workers={'public-api':'public-api-worker',notification:'notification-capability-worker',subdomain:'subdomain-proxy-worker','third-party-api':'third-party-api-worker'};
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===names.slice().sort().join(',');
function regular(file,limit=268435456){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||s.size>limit||fs.realpathSync(file)!==file)throw Error('Retained web file custody mismatch');return s;}
function directory(file,privateOnly=false){const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||privateOnly&&(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Retained web directory custody mismatch');}
function sourceBinding(root,output,jobId,sha){
 directory(root);directory(output,true);const jobRoot=path.dirname(output);directory(jobRoot,true);
 if(path.basename(output)!=='outputs'||path.basename(jobRoot)!==jobId||!/^[A-Za-z0-9._-]{1,128}$/.test(jobId)||!/^[a-f0-9]{40}$/.test(sha))throw Error('Retained web job binding mismatch');
 const file=path.join(jobRoot,'source-provenance.json');regular(file,32768);const p=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!keys(p,['version','jobId','sourceRoot','sourceCommit','sourceTree'])||p.version!==1||p.jobId!==jobId||p.sourceRoot!==root||p.sourceCommit!==sha||!/^[a-f0-9]{40}$/.test(p.sourceTree))throw Error('Retained web source provenance mismatch');
 return p;
}
function bundleFiles(root){
 const bundle=path.join(root,'packages/public-api/dist/bundle');directory(bundle);
 const files=[];let total=0;
 for(const worker of fs.readdirSync(bundle).sort()){
  if(!workers[worker])throw Error('Unknown retained Worker output');directory(path.join(bundle,worker));
  for(const name of fs.readdirSync(path.join(bundle,worker)).sort()){
   if(!['README.md',workers[worker]+'.js',workers[worker]+'.js.map'].includes(name))throw Error('Unknown retained Worker artifact');
   const file=path.join(bundle,worker,name),stat=regular(file);total+=stat.size;
   if(files.length>=64||total>268435456)throw Error('Retained Worker output exceeds bound');
   const bytes=fs.readFileSync(file);const after=regular(file);
   if(after.ino!==stat.ino||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)throw Error('Worker output changed during retention');
   files.push({file:worker+'/'+name,size:bytes.length,sha256:digest(bytes),bytes});
  }
 }
 return files;
}
function retainFailedWebPreparation({root,output,jobId,sha,recovery=false}){
 const lane=require('./pipeline-lane-layout.cjs').sourceLaneRoot(root,sha);if(!lane)throw Error('Unbound retained web source lane');const ownerPath=path.join(lane,'.build-lock/owner.json');regular(ownerPath,32768);
 const ownerBytes=fs.readFileSync(ownerPath),owner=JSON.parse(ownerBytes);
 if(!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,root,sha)||owner.source!==sha||!Number.isSafeInteger(owner.pid)||owner.jobId!==jobId&&!(recovery&&owner.kind==='human-authorized-retention-recovery'&&owner.targetJobId===jobId))throw Error('Another operation owns the web source');
 let pid=process.pid;for(let i=0;i<64&&pid>1&&pid!==owner.pid;i++)pid=Number(execFileSync('/bin/ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8',timeout:5000}).trim());
 if(pid!==owner.pid)throw Error('Retainer is not a child of the source owner');
 const p=sourceBinding(root,output,jobId,sha);
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Failed web source changed');
 const files=bundleFiles(root),target=path.join(output,'failed-web-preparation');
 if(fs.existsSync(target))throw Error('Failed web preparation already retained; never replace it');
 fs.mkdirSync(target,{mode:0o700});
 for(const artifact of files){const file=path.join(target,'bundles',artifact.file);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,artifact.bytes,{flag:'wx',mode:0o600});}
 const current=bundleFiles(root);if(current.length!==files.length||current.some(a=>!files.some(b=>a.file===b.file&&a.sha256===b.sha256))||!fs.readFileSync(ownerPath).equals(ownerBytes)||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Source or output owner changed during retention');
 const manifest={version:1,kind:'retained-failed-web-preparation',jobId,source:sha,sourceTree:p.sourceTree,publicationState:'unknown',retainedAt:Date.now(),artifacts:files.map(({bytes,...entry})=>entry)};
 fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify(manifest)+'\n',{flag:'wx',mode:0o600});
 return {artifactCount:files.length,totalBytes:files.reduce((n,f)=>n+f.size,0)};
}
function readRetainedWebArtifacts({root,output,jobId,sha,gitRoot}){
 const p=sourceBinding(root,output,jobId,sha),target=path.join(output,'failed-web-preparation');directory(target,true);
 const jobEntries=fs.readdirSync(path.dirname(output)).sort();
 if(fs.readdirSync(output).join(',')!=='failed-web-preparation'||jobEntries.some(n=>!['outputs','source-provenance.json','release-authorization.json','resource-lifecycle.json'].includes(n)))throw Error('Unknown failed web output remains protected');
 const file=path.join(target,'manifest.json');regular(file,32768);const bytes=fs.readFileSync(file),m=JSON.parse(bytes);
 if(!keys(m,['version','kind','jobId','source','sourceTree','publicationState','retainedAt','artifacts'])||m.version!==1||m.kind!=='retained-failed-web-preparation'||m.jobId!==jobId||m.source!==sha||m.sourceTree!==p.sourceTree||m.publicationState!=='unknown'||!Number.isSafeInteger(m.retainedAt)||m.retainedAt>Date.now()||!Array.isArray(m.artifacts)||m.artifacts.length>64)throw Error('Invalid retained web manifest');
 if(execFileSync('git',['rev-parse',sha+'^{tree}'],{cwd:gitRoot,encoding:'utf8',timeout:5000,maxBuffer:4096}).trim()!==m.sourceTree)throw Error('Retained web tree mismatch');
 let totalBytes=0;const seen=new Set();
 for(const a of m.artifacts){
  if(!keys(a,['file','size','sha256'])||typeof a.file!=='string'||!Number.isSafeInteger(a.size)||a.size<0||typeof a.sha256!=='string'||!/^[a-f0-9]{64}$/.test(a.sha256)||seen.has(a.file))throw Error('Invalid retained web artifact');
  const parts=a.file.split('/');if(parts.length!==2||!workers[parts[0]]||!['README.md',workers[parts[0]]+'.js',workers[parts[0]]+'.js.map'].includes(parts[1]))throw Error('Invalid retained Worker filename');seen.add(a.file);
  directory(path.join(target,'bundles',parts[0]),true);const preserved=path.join(target,'bundles',a.file);regular(preserved);
  const value=fs.readFileSync(preserved);if(value.length!==a.size||digest(value)!==a.sha256||(totalBytes+=a.size)>268435456)throw Error('Retained web artifact changed');
 }
 const actual=[];if(fs.existsSync(path.join(target,'bundles'))){directory(path.join(target,'bundles'),true);for(const worker of fs.readdirSync(path.join(target,'bundles'))){if(!workers[worker])throw Error('Unknown retained output');directory(path.join(target,'bundles',worker),true);for(const name of fs.readdirSync(path.join(target,'bundles',worker)))actual.push(worker+'/'+name);}}
 if(actual.length!==seen.size||actual.some(n=>!seen.has(n))||fs.readdirSync(target).some(n=>!['manifest.json','bundles'].includes(n)))throw Error('Unmanifested retained web output');
 if(JSON.stringify(fs.readdirSync(path.dirname(output)).sort())!==JSON.stringify(jobEntries))throw Error('Retained web job changed');
 // The private snapshot is independent of the reusable compiler lane. A later
 // exact checkout may advance that lane; it must not invalidate retained bytes.
 return {manifestSha256:digest(bytes),artifactCount:seen.size,totalBytes};
}
function readRetainedWebPreparation(args){
 const {root,output,jobId,sha,config,job}=args;
 const entries=fs.readdirSync(path.dirname(output)).sort();
 const check=()=>{if(JSON.stringify(fs.readdirSync(path.dirname(output)).sort())!==JSON.stringify(entries))throw Error('Retained web job changed');if(entries.includes('resource-lifecycle.json')&&(!config||job?.targetJobId!==jobId||job.sha!==sha||job.resourceId!=='public-worker'||!require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreparation(config,job,root)))throw Error('Original stopped web lifecycle remains protected');};
 check();const proof=readRetainedWebArtifacts(args);check();return proof;
}
module.exports={retainFailedWebPreparation,readRetainedWebPreparation,readRetainedWebArtifacts};
