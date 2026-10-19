'use strict';
// Original Agle compiler-only migration. No service release, account change or
// inferred publication settlement. The previous install remains until the
// separate explicit dependency collector admits its exact generated payload.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const need=(ok,reason)=>{if(!ok)throw Error(reason);};
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const HOME='/Users/admin',STATE=HOME+'/.aglit-ai/pipeline',PIPELINE=HOME+'/Projects/aglit-ai-release-pipeline';
const OLD=PIPELINE+'/public-api/darwin-arm64-node26/source',SHA='5cd23018a6cb18ae6be3fe74716f907ee067b9d8';
const SLOT=PIPELINE+'/model-proxy-compiler/darwin-arm64-node26/compiler-v1',SOURCE=SLOT+'/source';
const ROOT=path.resolve(__dirname,'../..'),mode=process.argv[2];
need(process.argv.length===3&&['--prepare','--activate'].includes(mode),'Select prepare or activate');
need(process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node.split('.')[0]==='26'&&require('node:os').homedir()===HOME&&process.getuid()===501,'Original Agle native compiler required');
const stamp=s=>[s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeNs,s.ctimeNs].join(':');
function privateBytes(file,forbiddenMode=0o077n){
 const before=fs.lstatSync(file,{bigint:true});
 need(before.isFile()&&!before.isSymbolicLink()&&before.uid===501n&&before.nlink===1n&&!(before.mode&forbiddenMode)&&before.size>0n&&before.size<=262144n&&fs.realpathSync(file)===file,'Original compiler evidence custody required: '+path.basename(file));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd);need(BigInt(bytes.length)===before.size&&stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})),'Compiler evidence changed');return bytes;}finally{fs.closeSync(fd);}
}
function directory(file,create=false){
 if(create&&!fs.existsSync(file)){directory(path.dirname(file));fs.mkdirSync(file,{mode:0o700});}
 const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===501&&!(s.mode&0o022)&&fs.realpathSync(file)===file,'Original owned compiler directory required');
}
function syncDirectory(file){const fd=fs.openSync(file,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function writeNew(file,bytes){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDirectory(path.dirname(file));}
const json=value=>JSON.stringify(value)+'\n';
function git(root,args,input){return execFileSync('/usr/bin/git',['--no-optional-locks','-C',root,'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},input,encoding:'utf8',timeout:15000,maxBuffer:1048576,stdio:['pipe','pipe','pipe']}).trim();}
function lease(){
 // The canonical lease writer uses ordinary read permissions inside its owned
 // lease directory. Config, source and provision receipts remain owner-private.
 const file=HOME+'/.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json';directory(path.dirname(file));const owner=JSON.parse(privateBytes(file,0o022n));
 const parent=execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000,maxBuffer:32768});
 need(owner.family==='build'&&owner.pid===process.ppid&&Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)===process.ppid&&parent.includes(path.join(__dirname,'with-heavy-deploy-lease.js')),'Original machine-heavy lease child required');
}
function packageTree(root){
 directory(root);const rows=[];let total=0;
 function visit(file){
  const relative=path.relative(root,file),before=fs.lstatSync(file,{bigint:true});
  need(before.uid===501n&&!before.isSymbolicLink()&&fs.realpathSync(file)===file,'Canonical compiler package payload required');
  if(before.isDirectory()){
   if(relative&&path.basename(file)==='node_modules')return;
   for(const name of fs.readdirSync(file).sort())visit(path.join(file,name));
  }else{
   need(before.isFile()&&before.size<=64n*1024n**2n&&rows.length<10000,'Bounded regular compiler payload required');
   const bytes=fs.readFileSync(file);total+=bytes.length;need(total<=128*1024**2&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})),'Compiler package changed or exceeded bound');
   rows.push([relative,bytes.length,hash(bytes)]);
  }
 }
 visit(root);return{sha256:hash(JSON.stringify(rows)),files:rows.length,bytes:total};
}
function copyPackage(source,target){
 directory(source);directory(target,true);
 // Resume only a byte-identical prefix of the original package. Unknown files
 // are protected, and no existing file is overwritten or deleted.
 for(const name of fs.readdirSync(target)){
  if(name==='node_modules'){need(source===OLD+'/node_modules/@types/node','Unknown nested compiler modules protected');continue;}
  need(fs.existsSync(path.join(source,name)),'Unknown partial compiler entry protected');
 }
 for(const name of fs.readdirSync(source)){
  if(name==='node_modules')continue;
  const from=path.join(source,name),to=path.join(target,name),s=fs.lstatSync(from);
  need(!s.isSymbolicLink(),'Compiler package link protected');
  if(s.isDirectory())copyPackage(from,to);
  else{
   need(s.isFile(),'Regular compiler file required');
   if(fs.existsSync(to)){
    const t=fs.lstatSync(to);need(t.isFile()&&!t.isSymbolicLink()&&t.uid===501&&t.nlink===1&&fs.realpathSync(to)===to&&fs.readFileSync(from).equals(fs.readFileSync(to)),'Changed partial compiler file protected');
   }else fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
   const fd=fs.openSync(to,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
 }
 syncDirectory(target);
}
function moduleSlots(){
 for(const [relative,allowed]of [['',['typescript','yaml','@types']],['@types',['node']],['@types/node/node_modules',['undici-types']]]){
  const root=path.join(SOURCE,'node_modules',relative);if(!fs.existsSync(root))continue;directory(root);
  need(fs.readdirSync(root).every(name=>allowed.includes(name)),'Unknown partial compiler slot protected');
 }
}
function syncTree(root){
 let count=0;
 function visit(file){const s=fs.lstatSync(file);need(++count<10000&&!s.isSymbolicLink(),'Bounded owned compiler sync required');if(s.isDirectory()){for(const name of fs.readdirSync(file))visit(path.join(file,name));syncDirectory(file);}else{need(s.isFile()&&s.uid===501,'Owned regular compiler sync required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}}
 visit(root);syncDirectory(path.dirname(root));syncDirectory(path.dirname(path.dirname(root)));
}
function closure(){
 const queue=['typescript','yaml','@types/node'].map(name=>({name,parent:path.join(OLD,'package.json'),destination:name})),rows=[];
 while(queue.length){
  const item=queue.shift();need(rows.length<8&&!rows.some(row=>row.destination===item.destination),'Bounded distinct compiler closure required');
  const file=fs.realpathSync(createRequire(item.parent).resolve(item.name+'/package.json'));
  need(file.startsWith(OLD+'/node_modules/'),'Original provisioned compiler package required');
  const p=JSON.parse(fs.readFileSync(file)),directory=path.dirname(file);need(p.name===item.name,'Compiler package identity changed');
  rows.push({name:p.name,version:p.version,directory,destination:item.destination,tree:packageTree(directory)});
  for(const name of Object.keys(p.dependencies||{}).sort())queue.push({name,parent:file,destination:item.destination+'/node_modules/'+name});
 }
 const expected=[['typescript','5.9.3','typescript'],['yaml','2.8.4','yaml'],['@types/node','20.19.39','@types/node'],['undici-types','6.21.0','@types/node/node_modules/undici-types']];
 need(JSON.stringify(rows.map(r=>[r.name,r.version,r.destination]))===JSON.stringify(expected),'Original frozen compiler closure changed');return rows;
}
function verifyCandidate(receipt,config){
 need(receipt.version===1&&receipt.kind==='agle-model-proxy-thin-compiler-v1'&&receipt.source===SOURCE&&receipt.originalSource===OLD&&receipt.sourceCommit===SHA&&Array.isArray(receipt.packages)&&receipt.packages.length===4,'Original thin compiler receipt required');
 need(git(SOURCE,['rev-parse','HEAD'])===SHA&&require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,SOURCE,JSON.parse(privateBytes(SLOT+'/source-owner.json'))),'Thin compiler Git custody changed');
 for(const row of receipt.packages){
  need(typeof row.destination==='string'&&!path.isAbsolute(row.destination)&&!row.destination.split('/').includes('..'),'Closed compiler package destination required');
  const target=path.join(SOURCE,'node_modules',row.destination),p=JSON.parse(fs.readFileSync(path.join(target,'package.json')));
  need(p.name===row.name&&p.version===row.version&&JSON.stringify(packageTree(target))===JSON.stringify(row.tree),'Thin compiler package bytes changed');
 }
 const deps=JSON.parse(privateBytes(SLOT+'/dependencies.json'));
 need(deps.version===1&&deps.source===SHA&&deps.fingerprint===receipt.fingerprint&&Number.isSafeInteger(deps.completedAt),'Completed thin compiler dependency receipt required');
 // Exercise the unchanged production compiler against this release source.
 require('./pipeline-model-proxy.cjs').compile({...config,modelProxyCompilerRoot:SOURCE},ROOT,{noEmit:true});
}
(async()=>{
 lease();const configFile=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;need(typeof configFile==='string'&&path.isAbsolute(configFile),'Original private builder config required');
 const before=privateBytes(configFile),config=JSON.parse(before);
 need(config.stateDirectory===STATE&&(config.releasePipelineDirectory||PIPELINE)===PIPELINE&&config.modelProxyCompilerRoot===OLD,'Original configured compiler pin required');
 const policy=require('./pipeline-package-store.cjs'),close=await policy.acquireStore({store:PIPELINE+'/shared/package-store',jobId:'idle-model-proxy-compiler-provision',wait:false});
 try{
  const idle=()=>{lease();policy.assertIdleLanes(PIPELINE);};idle();
  const evidence=STATE+'/model-proxy-compiler-provision';directory(evidence,true);
  const receiptFile=evidence+'/candidate-v1.json';
  if(mode==='--prepare'){
   if(fs.existsSync(receiptFile)){const receipt=JSON.parse(privateBytes(receiptFile));need(receipt.configSha256===hash(before),'Original candidate config changed');verifyCandidate(receipt,config);console.log(JSON.stringify({modelProxyCompilerProvision:{state:'qualified-existing-candidate',source:SOURCE,configChanged:false,serviceChanged:false}}));return;}
   need(git(OLD,['rev-parse','HEAD'])===SHA,'Original compiler HEAD changed');
   const originalReceipt=privateBytes(path.dirname(OLD)+'/dependencies.json'),originalOwner=privateBytes(path.dirname(OLD)+'/source-owner.json');
   need(require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,OLD,JSON.parse(originalOwner)),'Original compiler source owner changed');
   require('./pipeline-model-proxy.cjs').compile(config,ROOT,{noEmit:true});
   const packages=closure(),common=git(config.repo,['rev-parse','--path-format=absolute','--git-common-dir']);
   need(packages.reduce((sum,p)=>sum+p.tree.bytes,0)<=64*1024**2,'Small compiler copy byte bound exceeded');
   let intent={version:1,kind:'agle-model-proxy-thin-compiler-v1',source:SOURCE,originalSource:OLD,sourceCommit:SHA,configSha256:hash(before),originalReceiptSha256:hash(originalReceipt),originalOwnerSha256:hash(originalOwner),packages,createdAt:Date.now()};
   const owner={version:1,repository:fs.realpathSync(config.repo),commonDirectory:common};
   if(fs.existsSync(evidence+'/prepare-intent-v1.json')){
    const original=JSON.parse(privateBytes(evidence+'/prepare-intent-v1.json'));need(Number.isSafeInteger(original.createdAt)&&original.createdAt>0&&original.createdAt<=Date.now(),'Original preparation time required');
    intent={...intent,createdAt:original.createdAt};need(JSON.stringify(original)===JSON.stringify(intent),'Original partial preparation custody changed');
    need(JSON.stringify(JSON.parse(privateBytes(SLOT+'/source-owner.json')))===JSON.stringify(owner)&&git(SOURCE,['rev-parse','HEAD'])===SHA&&!git(SOURCE,['status','--porcelain','--untracked-files=no']),'Original partial compiler source changed');
   }else{
    need(!fs.existsSync(SLOT),'Unknown compiler slot protected');writeNew(evidence+'/prepare-intent-v1.json',json(intent));
    for(const p of [PIPELINE+'/model-proxy-compiler',PIPELINE+'/model-proxy-compiler/darwin-arm64-node26',SLOT,SOURCE])directory(p,true);
    git(SOURCE,['-c','init.templateDir=','init']);
    writeNew(SOURCE+'/.git/objects/info/alternates',common+'/objects\n');
    git(SOURCE,['remote','add','origin','https://github.com/Aglit-AI/monorepo.git']);
    git(SOURCE,['sparse-checkout','init','--no-cone']);
    git(SOURCE,['sparse-checkout','set','--no-cone','--stdin'],'/package.json\n/pnpm-lock.yaml\n/pnpm-workspace.yaml\n/.npmrc\n');
    git(SOURCE,['-c','core.autocrlf=false','checkout','--detach',SHA]);writeNew(SLOT+'/source-owner.json',json(owner));
    directory(SOURCE+'/node_modules',true);
   }
   moduleSlots();
   for(const row of packages){
    idle();const target=path.join(SOURCE,'node_modules',row.destination);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
    copyPackage(row.directory,target);
    need(JSON.stringify(packageTree(target))===JSON.stringify(row.tree)&&JSON.stringify(packageTree(row.directory))===JSON.stringify(row.tree),'Compiler copy readback differs');
   }
   need(privateBytes(path.dirname(OLD)+'/dependencies.json').equals(originalReceipt)&&privateBytes(path.dirname(OLD)+'/source-owner.json').equals(originalOwner)&&privateBytes(configFile).equals(before),'Original compiler custody changed');
   const fingerprint=hash(JSON.stringify({kind:intent.kind,source:SHA,packages:packages.map(({name,version,destination,tree})=>({name,version,destination,tree}))}));
   if(fs.existsSync(SLOT+'/dependencies.json')){const value=JSON.parse(privateBytes(SLOT+'/dependencies.json'));need(value.version===1&&value.source===SHA&&value.fingerprint===fingerprint&&Number.isSafeInteger(value.completedAt),'Original partial compiler dependency receipt changed');}
   else writeNew(SLOT+'/dependencies.json',json({version:1,source:SHA,fingerprint,completedAt:Date.now()}));
   const receipt={...intent,fingerprint};verifyCandidate(receipt,config);idle();syncTree(SOURCE);
   writeNew(receiptFile,json({...receipt,qualifiedAt:Date.now()}));
   console.log(JSON.stringify({modelProxyCompilerProvision:{state:'qualified-candidate',receipt:receiptFile,source:SOURCE,packages:packages.length,logicalPackageBytes:packages.reduce((sum,p)=>sum+p.tree.bytes,0),configChanged:false,serviceChanged:false}}));return;
  }
  const receipt=JSON.parse(privateBytes(receiptFile));need(receipt.configSha256===hash(before)&&Number.isSafeInteger(receipt.qualifiedAt),'Original qualified compiler/config pair required');
  verifyCandidate(receipt,config);idle();syncTree(SOURCE);need(privateBytes(configFile).equals(before),'Concurrent builder config change preserved');
  const selected={...config,modelProxyCompilerRoot:SOURCE},next=Buffer.from(JSON.stringify(selected,null,2)+'\n');
  const intent=evidence+'/activate-intent-v1.json';writeNew(evidence+'/original-builder-config-v1.json',before);
  writeNew(intent,json({version:1,from:OLD,to:SOURCE,configSha256:hash(before),nextConfigSha256:hash(next),at:Date.now()}));
  const temporary=configFile+'.compiler-'+crypto.randomUUID()+'.tmp';writeNew(temporary,next);
  need(privateBytes(configFile).equals(before),'Builder config changed before selection');fs.renameSync(temporary,configFile);
  const parent=fs.openSync(path.dirname(configFile),fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  need(privateBytes(configFile).equals(next),'Selected compiler config readback differs');
  writeNew(evidence+'/activated-v1.json',json({version:1,from:OLD,to:SOURCE,configSha256:hash(next),at:Date.now(),serviceChanged:false}));
  console.log(JSON.stringify({modelProxyCompilerProvision:{state:'selected',source:SOURCE,oldDependenciesRetained:true,serviceChanged:false}}));
 }finally{close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
