'use strict';
// One fixed original-host handoff. No runner credentials, signing selectors,
// custom commands, alternate hosts, process signals or maintenance authority.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFileSync,spawnSync}=require('node:child_process');
const source=require('./pipeline-customer-download-physical-source.cjs');
const {sha,closed}=source;
const DEVICE='6274c588cc041450',HOST='allens-macbook-pro.tailnet.ts.net',UUID='5945f500-1e21-577a-b356-ac3c6654a236';
const CELLAR_PARENT=Object.freeze({path:'/opt/homebrew/Cellar',uid:501,gid:80,mode:0o775,device:16777232,inode:5131618});
const NODE='/opt/homebrew/Cellar/node/25.6.0/bin/node',NODE_SHA='9fbe4071d7f0e9b7043f130ec6cfdc08c0e005e04fd34189f97ef7af689df6e8';
const need=(x,message='Original physical customer qualification unavailable')=>{if(!x)throw Error(message);};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.uid,s.mode,s.mtimeMs,s.ctimeMs].join(':');
const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
const json=v=>Buffer.from(JSON.stringify(v)+'\n');
const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
function privateBytes(file,maximum=1048576){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
  const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size>0&&s.size<=maximum&&fs.realpathSync(file)===file);
  const bytes=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return bytes;
 }finally{fs.closeSync(fd);}
}
function publicSourceBytes(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o022)&&s.size>0&&s.size<=1048576&&fs.realpathSync(file)===file);const bytes=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return bytes;}finally{fs.closeSync(fd);}}
function persist(file,value){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{const bytes=json(value);need(bytes.length<=65536);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}privateBytes(file,65536);}
function shouldUse(config){return process.platform==='darwin'&&config.devices?.[DEVICE]?.transport==='local';}
function runtimePins(value){
 closed(value,['version','kind','physicalHost','hostBinding','uid','node','libraries','dependencies','systemLibraryBoundary','observedAt','runtimeParentException']);need(canonical(value.runtimeParentException)===canonical(CELLAR_PARENT));closed(value.node,['path','version','size','sha256','uid','mode']);
 need(value.version===1&&value.kind==='aglit-original-physical-qualification-runtime-v1'&&value.physicalHost===HOST&&value.hostBinding===UUID&&value.uid===501&&value.node.path===NODE&&value.node.version==='v25.6.0'&&value.node.size===68384&&value.node.sha256===NODE_SHA&&value.node.uid===501&&value.node.mode===0o555&&value.systemLibraryBoundary==='authenticated-root-enabled'&&Number.isSafeInteger(value.observedAt)&&value.observedAt>0&&value.observedAt<=Date.now());
 need(Array.isArray(value.libraries)&&value.libraries.length>0&&value.libraries.length<=128&&new Set(value.libraries.map(x=>x.path)).size===value.libraries.length&&value.libraries.reduce((sum,x)=>sum+(Number.isSafeInteger(x.size)?x.size:Infinity),0)<=1073741824);
 for(const lib of value.libraries){closed(lib,['path','size','sha256','uid','mode']);need(typeof lib.path==='string'&&lib.path.length<=1024&&/^\/opt\/homebrew\/(?:Cellar|lib)\/[A-Za-z0-9._+/@-]+\.dylib$/.test(lib.path)&&path.resolve(lib.path)===lib.path&&Number.isSafeInteger(lib.size)&&lib.size>0&&lib.size<=268435456&&/^[a-f0-9]{64}$/.test(lib.sha256)&&lib.uid===501&&lib.mode===0o444);}
 const paths=new Set([value.node.path,...value.libraries.map(x=>x.path)]);need(Array.isArray(value.dependencies)&&value.dependencies.length>0&&value.dependencies.length<=256&&new Set(value.dependencies.map(x=>x.from+'\0'+x.installName)).size===value.dependencies.length);
 for(const edge of value.dependencies){closed(edge,edge.system===true?['from','installName','system']:['from','installName','system','resolvedPath']);need(paths.has(edge.from)&&typeof edge.installName==='string'&&edge.installName.length>0&&edge.installName.length<=1024&&!/[\x00-\x1f\x7f]/.test(edge.installName)&&typeof edge.system==='boolean');if(edge.system)need((edge.installName.startsWith('/usr/lib/')||edge.installName.startsWith('/System/Library/'))&&path.resolve(edge.installName)===edge.installName);else need(paths.has(edge.resolvedPath));}
 return value;
}
function transport(config){
 need(shouldUse(config)&&process.arch==='arm64'&&path.isAbsolute(config.stateDirectory));const d=config.devices[DEVICE];
 need(d.physicalHost===HOST&&d.physicalHostSshUser==='allen'&&d.vmName==='dev-base'&&d.guestDns==='agle.tailnet.ts.net');
 return fixedTransport(path.join(config.stateDirectory,'physical-host-capacity-known-hosts'));
}
function fixedTransport(pin,agent){
 const bytes=privateBytes(pin,4096);
 const hostRows=bytes.toString('utf8').split('\n').filter(line=>line.startsWith(HOST+' '));
 if(agent){need(pin===agent.knownHostsFile&&hostRows.length===1);const key=/^allens-macbook-pro\.tailnet\.ts\.net ssh-ed25519 ([A-Za-z0-9+/=]+)$/.exec(hostRows[0]);need(key&&'SHA256:'+crypto.createHash('sha256').update(Buffer.from(key[1],'base64')).digest('base64').replace(/=+$/,'')==='SHA256:I7bbnyyhWvSrbge5M+vTQW8j0z+Y8AWthE3v60c1CDU');}
 else need(/^allens-macbook-pro\.tailnet\.ts\.net ssh-ed25519 [A-Za-z0-9+/=]+\n$/.test(bytes.toString('utf8')));
 const runtimeFile=path.join(__dirname,'pipeline-customer-download-physical-runtime-pins.json'),runtimeBytes=publicSourceBytes(runtimeFile),runtime=runtimePins(JSON.parse(runtimeBytes));
 const raw=execFileSync('/sbin/route',['-n','get','default'],{encoding:'utf8',timeout:3000,maxBuffer:4096,stdio:['ignore','pipe','ignore']});
 const gateways=[...raw.matchAll(/^\s*gateway:\s+(\S+)\s*$/gm)].map(m=>m[1]);need(gateways.length===1&&require('node:net').isIP(gateways[0])===4);
 return{pin,pinSha256:sha(bytes),runtimeFile,runtimeBytes,runtime,runtimeSha256:sha(runtimeBytes),gateway:gateways[0],...(agent?{agent}:{})};
}
function sshArgs(p){return[...(p.agent?['-o','IdentityAgent='+p.agent.socket,'-o','IdentityFile='+p.agent.identityFile,'-o','IdentitiesOnly=yes','-o','PreferredAuthentications=publickey']:[]),'-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','ConnectTimeout=5','-o','ConnectionAttempts=1','-o','ServerAliveInterval=3','-o','ServerAliveCountMax=2','-o','ControlMaster=no','-o','ControlPath=none','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+p.pin,'-o','HostKeyAlias='+HOST,'-o','CheckHostIP=no','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','HostKeyAlgorithms=ssh-ed25519','allen@'+p.gateway,'exec /usr/bin/python3 -I -u -c '+quote(BOOTSTRAP)];}
function outputs(config,job){need(path.isAbsolute(config.artifactDirectory)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id));const dir=path.join(config.artifactDirectory,'jobs',job.id,'outputs'),s=fs.lstatSync(dir);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o077)&&fs.realpathSync(dir)===dir);return dir;}
function publicArgs(args){
 if(args?.family==='original-package-cd')return originalArgs(args);
 closed(args,['config','job','qualificationDirectory','producer','inputSha256','releaseDirectory','inspectionReceipt']);
 const root=path.resolve(__dirname,'../..'),{job}=args;need(job.resourceId==='customer-download-mac'&&/^[a-f0-9]{40}$/.test(job.sha)&&/^[a-f0-9]{64}$/.test(args.inputSha256));
 const dir=outputs(args.config,job),candidateBytes=privateBytes(path.join(dir,'customer-download-candidate.json')),candidate=JSON.parse(candidateBytes),inspectionBytes=privateBytes(path.join(dir,'customer-download-byte-inspection.json'));
 need(candidate.jobId===job.id&&candidate.sourceCommit===job.sha&&candidate.platform==='mac'&&candidate.inputSha256===args.inputSha256&&/^[a-f0-9]{40}$/.test(candidate.sourceTree)&&candidate.releaseDirectory===args.releaseDirectory&&path.dirname(args.releaseDirectory)===path.join(root,'release')&&fs.realpathSync(args.releaseDirectory)===args.releaseDirectory);
 need(canonical(JSON.parse(inspectionBytes).receipt)===canonical(args.inspectionReceipt)&&path.isAbsolute(args.qualificationDirectory)&&path.resolve(args.qualificationDirectory)===args.qualificationDirectory&&args.qualificationDirectory.startsWith('/Users/allen/.aglit-ai/purgeable-artifacts/'));
 const built=source.prepareSource(root,job.sha,candidate.sourceTree),capsuleBytes=json(built.capsule),runtime=transport(args.config);
 return{root,dir,candidate,candidateBytes,inspectionBytes,built,capsuleBytes,runtime};
}
function originalAgent(){
 const file=path.join(os.homedir(),'.ssh/aglit-mac-release-verification-20261023/config'),bytes=privateBytes(file,16384),blocks=new Map();let current;
 for(const line of bytes.toString('utf8').split('\n')){
  const text=line.trim();if(!text||text.startsWith('#'))continue;const match=/^([A-Za-z]+)\s+(\S+)$/.exec(text);need(match);
  const [,key,value]=match;if(key==='Host'){need(['miki.tailnet.ts.net','milly.tailnet.ts.net','brian.tailnet.ts.net',HOST].includes(value)&&!blocks.has(value));current={};blocks.set(value,current);}
  else{need(current&&['User','IdentityAgent','IdentityFile','IdentitiesOnly','UserKnownHostsFile','StrictHostKeyChecking','ForwardAgent'].includes(key)&&!Object.hasOwn(current,key));current[key]=value;}
 }
 need(blocks.size===4);const selected=blocks.get(HOST);closed(selected,['User','IdentityAgent','IdentityFile','IdentitiesOnly','UserKnownHostsFile','StrictHostKeyChecking','ForwardAgent']);
 need(selected.User==='allen'&&selected.IdentityFile===path.join(os.homedir(),'.ssh/aglit-mac-release-verification-20261023/identity.pub')&&selected.IdentitiesOnly==='yes'&&selected.StrictHostKeyChecking==='yes'&&selected.ForwardAgent==='no'&&selected.UserKnownHostsFile===path.join(os.homedir(),'.ssh/aglit-mac-release-verification-20261023/known_hosts'));
 const socket=selected.IdentityAgent;need(typeof socket==='string'&&socket.startsWith(path.join(os.homedir(),'.ssh/agent/'))&&path.resolve(socket)===socket&&fs.realpathSync(socket)===socket);const identity=fs.lstatSync(socket);need(identity.isSocket()&&identity.uid===process.getuid());
 const identityFile=selected.IdentityFile,identityBytes=publicSourceBytes(identityFile),key=/^ssh-ed25519 ([A-Za-z0-9+/=]+)(?: [^\r\n]+)?\n?$/.exec(identityBytes.toString('utf8'));need(key&&'SHA256:'+crypto.createHash('sha256').update(Buffer.from(key[1],'base64')).digest('base64').replace(/=+$/,'')==='SHA256:WPi8DNxImPr4HviRjuujAyUP1mJmyGYm5GZH8l8fg3A');
 return{file,bytes,socket,stamp:stamp(identity),identityFile,identityBytes,knownHostsFile:selected.UserKnownHostsFile};
}
function originalArgs(args){
 closed(args,['family','reference']);closed(args.reference,['operationPath','operationSha256']);
 const original=require('./original-package-qualification.cjs').read(args.reference);need(original.platform==='mac'&&process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===501);
 const ids=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:65536}).match(/"IOPlatformUUID"\s*=\s*"A3563E4D-769F-501D-AE02-EB1E49615E00"/g);need(ids?.length===1);
 const stateDirectory=path.join(os.homedir(),'.aglit-ai/package-cd/state');need(process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY===stateDirectory);
 const {candidate,evidence}=require('./original-package-physical.cjs').project(original),root=path.resolve(__dirname,'../..'),built=source.prepareSource(root,original.job.sha,original.sourceTree),job=original.job;
 const normalized={job,inputSha256:original.inputSha256,qualificationDirectory:path.join(source.stageRoot(job.id,job.sha),'qualification'),releaseDirectory:original.releaseDirectory,inspectionReceipt:original.receipt};
 const agent=originalAgent();
 return{original,args:normalized,root,dir:path.dirname(args.reference.operationPath),candidate,candidateBytes:json(candidate),inspectionBytes:json(evidence),built,capsuleBytes:json(built.capsule),runtime:fixedTransport(agent.knownHostsFile,agent)};
}
function assetPayload(ctx,args){
 const names=new Map();need(Array.isArray(ctx.candidate.assets)&&ctx.candidate.assets.length===(ctx.original?3:6));
 for(const row of [...ctx.candidate.assets,...args.inspectionReceipt.assets]){
  need(row&&/^[A-Za-z0-9._-]{1,160}$/.test(row.name)&&Number.isSafeInteger(row.size)&&row.size>0&&row.size<=2147483648&&/^[a-f0-9]{64}$/.test(row.sha256));
  const old=names.get(row.name);if(old)need(old.size===row.size&&old.sha256===row.sha256);names.set(row.name,{path:'source/release/candidate/'+row.name,file:path.join(args.releaseDirectory,row.name),size:row.size,sha256:row.sha256});
 }need(names.size<=9);return[...names.values()];
}
async function chunk(stream,bytes){if(stream.destroyed)throw Error('Original host transfer closed');if(stream.write(bytes))return;await new Promise((resolve,reject)=>{const clean=()=>{stream.off('drain',ok);stream.off('error',fail);stream.off('close',fail);};const ok=()=>{clean();resolve();},fail=()=>{clean();reject(Error('Original host transfer closed'));};stream.once('drain',ok);stream.once('error',fail);stream.once('close',fail);});}
async function transferFile(stream,item){
 if(item.bytes){need(item.bytes.length===item.size&&sha(item.bytes)===item.sha256);await chunk(stream,item.bytes);return;}
 const fd=fs.openSync(item.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
  const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o022)&&s.size===item.size&&fs.realpathSync(item.file)===item.file);let at=0;const hash=crypto.createHash('sha256');
  while(at<s.size){const b=Buffer.alloc(Math.min(1048576,s.size-at)),n=fs.readSync(fd,b,0,b.length,at);need(n>0);at+=n;hash.update(b.subarray(0,n));await chunk(stream,b.subarray(0,n));}
  need(hash.digest('hex')===item.sha256&&stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(item.file)));
 }finally{fs.closeSync(fd);}
}
function proof(value,ctx,args){closed(value,['receiptSha256','producerSource','producerPid','producerBirthDigest','inputSha256','installerSha256','checkedAt',...(ctx.original?['coreSha256']:[])]);if(ctx.original)need(value.coreSha256===ctx.original.coreSha256);need(/^[a-f0-9]{64}$/.test(value.receiptSha256)&&value.producerSource===args.job.sha&&Number.isSafeInteger(value.producerPid)&&value.producerPid>1&&/^[a-f0-9]{64}$/.test(value.producerBirthDigest)&&value.inputSha256===args.inputSha256&&value.installerSha256===ctx.candidate.installerSha256&&Number.isSafeInteger(value.checkedAt)&&value.checkedAt>0&&value.checkedAt<=Date.now());return value;}
async function invoke(action,args){
 const ctx=publicArgs(args);args=ctx.args||args;const {runtime:p}=ctx,job={id:args.job.id,sha:args.job.sha,resourceId:args.job.resourceId},stage=source.stageRoot(job.id,job.sha),nonce=crypto.randomUUID();
 const payload=action==='collect'?[...ctx.built.payload,{path:'source/.aglit-physical-source.json',bytes:ctx.capsuleBytes},{path:'original-candidate.json',bytes:ctx.candidateBytes},{path:'original-byte-inspection.json',bytes:ctx.inspectionBytes},{path:'runtime.json',bytes:p.runtimeBytes},...assetPayload(ctx,args)]:[];
 const files=payload.map(item=>({...item,size:item.bytes?.length??item.size,sha256:item.bytes?sha(item.bytes):item.sha256}));need(files.length<=64&&files.reduce((sum,x)=>sum+x.size,0)<=13*1024**3);
 const header={version:1,kind:ctx.original?'aglit-original-package-physical-handoff-v1':'aglit-original-physical-customer-handoff-v1',action,nonce,job,sourceTree:ctx.candidate.sourceTree,inputSha256:args.inputSha256,qualificationDirectory:args.qualificationDirectory,originalCandidateSha256:sha(ctx.candidateBytes),inspectionSha256:sha(ctx.inspectionBytes),sourceCapsuleSha256:sha(ctx.capsuleBytes),runtimeSha256:p.runtimeSha256,files:files.map(({path,size,sha256})=>({path,size,sha256})),sourceFiles:source.SOURCE_FILES};
 const bytes=json(header);need(bytes.length<=2097152);const length=Buffer.alloc(8);length.writeBigUInt64BE(BigInt(bytes.length));
 const readyFile=path.join(ctx.dir,'physical-customer-qualification-ready.json');let ready=action==='admit'?JSON.parse(privateBytes(readyFile,65536)):null,answer,failure,buffer='',total=0;
 if(ready){closed(ready,['version','jobId','sourceCommit','sourceTree','inputSha256','originalCandidateSha256','runtimeSha256','pinSha256','stage','native',...(ctx.original?['hostFiles']:[])]);if(ctx.original)require('./original-package-physical.cjs').parseHostFiles(ready.hostFiles);closed(ready.native,['pid','birthDigest','executableSha256']);need(ready.version===1&&ready.jobId===job.id&&ready.sourceCommit===job.sha&&ready.sourceTree===header.sourceTree&&ready.inputSha256===header.inputSha256&&ready.originalCandidateSha256===header.originalCandidateSha256&&ready.runtimeSha256===p.runtimeSha256&&ready.pinSha256===p.pinSha256&&ready.stage===stage&&Number.isSafeInteger(ready.native.pid)&&ready.native.pid>1&&/^[a-f0-9]{64}$/.test(ready.native.birthDigest)&&ready.native.executableSha256===NODE_SHA);}
 const sshEnvironment={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:os.homedir(),USER:os.userInfo().username,LOGNAME:os.userInfo().username,LANG:'C',LC_ALL:'C'};
 if(process.env.SSH_AUTH_SOCK){const socket=fs.realpathSync(process.env.SSH_AUTH_SOCK),s=fs.statSync(socket);need(s.isSocket()&&s.uid===process.getuid());sshEnvironment.SSH_AUTH_SOCK=socket;}
 if(p.agent)need(privateBytes(p.agent.file,16384).equals(p.agent.bytes)&&publicSourceBytes(p.agent.identityFile).equals(p.agent.identityBytes)&&stamp(fs.lstatSync(p.agent.socket))===p.agent.stamp);
 const child=spawn('/usr/bin/ssh',sshArgs(p),{stdio:['pipe','pipe','pipe'],env:sshEnvironment});
 child.stderr.on('data',()=>{failure=Error('Original physical handoff reported an error; retain the original scope');});child.once('error',()=>{failure=Error('Original physical handoff unavailable');});child.stdin.on('error',()=>{failure??=Error('Original physical handoff input closed');});
 child.stdout.on('data',part=>{total+=part.length;if(total>65536){failure=Error('Original physical handoff exceeded its closed response bound');buffer='';return;}buffer+=part.toString('utf8');let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{
  const frame=JSON.parse(line);closed(frame,['version','kind','nonce','action','jobId','sourceCommit','stage','native','proof',...(ctx.original?['hostFiles']:[])]);if(ctx.original)require('./original-package-physical.cjs').parseHostFiles(frame.hostFiles);need(frame.version===1&&frame.nonce===nonce&&frame.action===action&&frame.jobId===job.id&&frame.sourceCommit===job.sha&&frame.stage===stage);closed(frame.native,['pid','birthDigest','executableSha256']);need(Number.isSafeInteger(frame.native.pid)&&frame.native.pid>1&&/^[a-f0-9]{64}$/.test(frame.native.birthDigest)&&frame.native.executableSha256===NODE_SHA);
  if(frame.kind==='aglit-physical-customer-ready-v1'){need(action==='collect'&&!ready&&frame.proof===null);ready={version:1,jobId:job.id,sourceCommit:job.sha,sourceTree:ctx.candidate.sourceTree,inputSha256:args.inputSha256,originalCandidateSha256:header.originalCandidateSha256,runtimeSha256:p.runtimeSha256,pinSha256:p.pinSha256,stage,native:frame.native,...(ctx.original?{hostFiles:frame.hostFiles}:{})};persist(readyFile,ready);}
  else{need(frame.kind==='aglit-physical-customer-complete-v1'&&!answer&&ready&&ready.jobId===job.id&&ready.sourceCommit===job.sha&&ready.originalCandidateSha256===header.originalCandidateSha256&&ready.runtimeSha256===p.runtimeSha256&&ready.pinSha256===p.pinSha256);if(ctx.original)need(canonical(ready.hostFiles)===canonical(frame.hostFiles));answer=proof(frame.proof,ctx,args);need(answer.producerPid===ready.native.pid&&answer.producerBirthDigest===ready.native.birthDigest);}
 }catch{failure=Error('Original physical handoff response rejected');}}});
 const closure=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 try{await chunk(child.stdin,length);await chunk(child.stdin,bytes);for(const file of files)await transferFile(child.stdin,file);child.stdin.end();}catch{failure=Error('Original physical transfer incomplete; original files retained');child.stdin.end();}
 // Do not signal a remote collector or retry a retained scope. The source-owned
 // collector has bounded product windows; missing closure remains uncertain.
 const exit=await closure;need(!failure&&exit.code===0&&!exit.signal&&!buffer&&answer,'Original physical collector closure or qualification unconfirmed');
 if(p.agent)need(privateBytes(p.agent.file,16384).equals(p.agent.bytes)&&publicSourceBytes(p.agent.identityFile).equals(p.agent.identityBytes)&&stamp(fs.lstatSync(p.agent.socket))===p.agent.stamp);
 if(ctx.original)need(require('./original-package-qualification.cjs').read(ctx.original.operationReference).coreSha256===ctx.original.coreSha256);
 need(sha(privateBytes(p.pin,4096))===p.pinSha256&&sha(publicSourceBytes(p.runtimeFile))===p.runtimeSha256,'Original physical trust inputs changed');return answer;
}
async function collect(args){await invoke('collect',args);}
async function admit(args){return invoke('admit',args);}

function nativeText(binary,args,maximum=65536){const r=spawnSync(binary,args,{encoding:'utf8',timeout:5000,maxBuffer:maximum,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C',LANG:'C'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr.trim());return r.stdout;}
function noExtendedAcl(file){need(nativeText('/bin/ls',['-lde',file],8192).trimEnd().split('\n').length===1);}
function runtimeParents(file){for(let dir=path.dirname(file);;dir=path.dirname(dir)){const s=fs.lstatSync(dir);need(s.isDirectory()&&!s.isSymbolicLink()&&[0,501].includes(s.uid)&&(dir===CELLAR_PARENT.path?(s.uid===CELLAR_PARENT.uid&&s.gid===CELLAR_PARENT.gid&&(s.mode&0o7777)===CELLAR_PARENT.mode&&s.dev===CELLAR_PARENT.device&&s.ino===CELLAR_PARENT.inode):!(s.mode&0o022))&&fs.realpathSync(dir)===dir);noExtendedAcl(dir);need(stamp(s)===stamp(fs.lstatSync(dir)));if(dir==='/opt')break;need(dir.startsWith('/opt/'));}}
function nativeOccurrence(executableSha256){const birth=execFileSync('/bin/ps',['-p',String(process.pid),'-o','lstart='],{encoding:'utf8',timeout:5000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}}).trim();need(birth);need(executableSha256===NODE_SHA);return{pid:process.pid,birthDigest:sha(birth),executableSha256};}
function processClosed(native){const r=spawnSync('/bin/ps',['-p',String(native.pid),'-o','lstart='],{encoding:'utf8',timeout:5000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});need(!r.error&&!r.signal&&!r.stderr.trim()&&((r.status===1&&!r.stdout.trim())||(r.status===0&&r.stdout.trim())));return r.status===1||sha(r.stdout.trim())!==native.birthDigest;}
function admitRuntime(pins,nativeFiles){
 runtimePins(pins);need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===501&&process.version==='v25.6.0'&&fs.realpathSync(process.execPath)===NODE);
 const identity=nativeText('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']),ids=[...identity.matchAll(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/g)];need(ids.length===1&&ids[0][1].toLowerCase()===UUID);
 need(['Authenticated Root status: enabled','Authenticated Root status: enabled.'].includes(nativeText('/usr/bin/csrutil',['authenticated-root','status'],4096).trim()));
 const expected=[pins.node,...pins.libraries];need(Array.isArray(nativeFiles)&&nativeFiles.length===expected.length&&new Set(nativeFiles.map(x=>x.fd)).size===nativeFiles.length&&new Set(nativeFiles.map(x=>x.path)).size===nativeFiles.length);
 const held=[],identityOf=s=>({device:s.dev.toString(),inode:s.ino.toString(),size:s.size.toString(),uid:s.uid.toString(),mode:s.mode.toString(),mtimeNs:s.mtimeNs.toString(),ctimeNs:s.ctimeNs.toString()});
 for(const item of expected){
  const original=nativeFiles.find(x=>x.path===item.path);closed(original,['path','fd','identity']);closed(original.identity,['device','inode','size','uid','mode','mtimeNs','ctimeNs']);need(Number.isSafeInteger(original.fd)&&original.fd>=3);runtimeParents(item.path);noExtendedAcl(item.path);
  const s=fs.fstatSync(original.fd,{bigint:true});need(s.isFile()&&s.nlink===1n&&s.uid===501n&&(s.mode&0o7777n)===BigInt(item.mode)&&s.size===BigInt(item.size)&&fs.realpathSync(item.path)===item.path&&canonical(identityOf(s))===canonical(original.identity)&&canonical(identityOf(fs.lstatSync(item.path,{bigint:true})))===canonical(original.identity));
  const digest=crypto.createHash('sha256');let at=0;while(at<item.size){const bytes=Buffer.alloc(Math.min(1048576,item.size-at)),n=fs.readSync(original.fd,bytes,0,bytes.length,at);need(n>0);at+=n;digest.update(bytes.subarray(0,n));}need(digest.digest('hex')===item.sha256);held.push({original,item});
 }
 const current=()=>{
  const objects=process.report.getReport().sharedObjects;need(Array.isArray(objects)&&objects.length<=1024&&objects.every(x=>typeof x==='string'&&path.resolve(x)===x));const nonSystem=objects.filter(x=>!x.startsWith('/System/Library/')&&!x.startsWith('/usr/lib/')).map(x=>fs.realpathSync(x)).filter(x=>x!==NODE);
  need(nonSystem.length===pins.libraries.length&&new Set(nonSystem).size===nonSystem.length&&nonSystem.every(x=>pins.libraries.some(lib=>lib.path===x)));
  for(const {original,item} of held){runtimeParents(item.path);noExtendedAcl(item.path);need(canonical(identityOf(fs.fstatSync(original.fd,{bigint:true})))===canonical(original.identity)&&canonical(identityOf(fs.lstatSync(item.path,{bigint:true})))===canonical(original.identity));}
 };current();return{current,executableSha256:pins.node.sha256};
}
async function remoteMain(header,nativeFiles){
 closed(header,['version','kind','action','nonce','job','sourceTree','inputSha256','qualificationDirectory','originalCandidateSha256','inspectionSha256','sourceCapsuleSha256','runtimeSha256','files','sourceFiles']);need(process.argv.length===3&&['collect','admit'].includes(header.action)&&['aglit-original-physical-customer-handoff-v1','aglit-original-package-physical-handoff-v1'].includes(header.kind));const original=header.kind==='aglit-original-package-physical-handoff-v1';const stage=source.stageRoot(header.job.id,header.job.sha),root=path.join(stage,'source');
 source.verifyPhysicalSource(root,header.job.sha,header.sourceTree);const pinsBytes=privateBytes(path.join(stage,'runtime.json'));need(sha(pinsBytes)===header.runtimeSha256);need(pinsBytes.equals(privateBytes(path.join(root,'scripts/deploy/pipeline-customer-download-physical-runtime-pins.json'))));const nativeRuntime=admitRuntime(JSON.parse(pinsBytes),nativeFiles);
 const candidateBytes=privateBytes(path.join(stage,'original-candidate.json')),inspectionBytes=privateBytes(path.join(stage,'original-byte-inspection.json'));need(sha(candidateBytes)===header.originalCandidateSha256&&sha(inspectionBytes)===header.inspectionSha256);
 const candidate=JSON.parse(candidateBytes),inspection=JSON.parse(inspectionBytes);need(candidate.jobId===header.job.id&&candidate.sourceCommit===header.job.sha&&candidate.sourceTree===header.sourceTree&&candidate.inputSha256===header.inputSha256);
 const dir=path.join(stage,'artifacts','jobs',header.job.id,'outputs'),releaseDirectory=path.join(root,'release','candidate'),local={...candidate,releaseDirectory};
 const legacyArgs={config:{stateDirectory:path.join(stage,'state'),artifactDirectory:path.join(stage,'artifacts'),releasePipelineDirectory:path.join(stage,'pipeline'),repo:root,allowUnsignedWindows:false},job:header.job,qualificationDirectory:header.qualificationDirectory,producer:{kind:'aglit-physical-customer-download-producer-v1',platform:'mac',sourceCommit:header.job.sha},inputSha256:header.inputSha256,releaseDirectory,inspectionReceipt:inspection.receipt};
 const args=original?{family:'original-package-physical',stage,job:header.job,inputSha256:header.inputSha256}:legacyArgs;
 const originalContext=original?require('./original-package-physical.cjs').context(args):null;need(!original||header.qualificationDirectory===originalContext.qualificationDirectory);
 const hostFiles=original?require('./original-package-physical.cjs').hostFiles(originalContext):null;
 const self=nativeOccurrence(nativeRuntime.executableSha256),frame=(kind,value)=>{
  const bytes=Buffer.from(JSON.stringify({version:1,kind,nonce:header.nonce,action:header.action,jobId:header.job.id,sourceCommit:header.job.sha,stage,native:self,proof:value,...(original?{hostFiles}:{})})+'\n');
  need(bytes.length<=4096&&fs.writeSync(1,bytes)===bytes.length);
 };
 const readyFile=path.join(stage,'coordinator.json');
 if(header.action==='collect'){
  if(!original){persist(path.join(dir,'customer-download-candidate.json'),local);persist(path.join(dir,'customer-download-byte-inspection.json'),inspection);}persist(readyFile,{jobId:header.job.id,sourceCommit:header.job.sha,sourceTree:header.sourceTree,inputSha256:header.inputSha256,originalCandidateSha256:header.originalCandidateSha256,runtimeSha256:header.runtimeSha256,native:self,...(original?{hostFiles}:{})});frame('aglit-physical-customer-ready-v1',null);
  const {readMaintenance}=require('../../packages/host-setup-shared/src/native/customer-download-maintenance.cjs');let active;const deadline=Date.now()+45*60000;
  while(Date.now()<deadline){try{active=readMaintenance();break;}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(resolve=>setTimeout(resolve,2000));}
  need(active?.receipt.phase==='active'&&active.receipt.coordinator.pid===self.pid&&active.receipt.coordinator.birthDigest===self.birthDigest&&active.receipt.coordinator.executableSha256===self.executableSha256&&active.receipt.candidate.jobId===header.job.id&&active.receipt.candidate.sourceCommit===header.job.sha&&active.receipt.candidate.sourceTree===header.sourceTree&&active.receipt.candidate.inputSha256===header.inputSha256&&active.receipt.candidate.installerSha256===candidate.installerSha256);
  if(original)await require('./pipeline-customer-download-acceptance.cjs').collectPublicPhysical(args,candidate.channel);else await require('./pipeline-customer-download-acceptance.cjs').collectPhysical(args);
 }else{
  const ready=JSON.parse(privateBytes(readyFile,65536));closed(ready,['jobId','sourceCommit','sourceTree','inputSha256','originalCandidateSha256','runtimeSha256','native',...(original?['hostFiles']:[])]);if(original)need(canonical(require('./original-package-physical.cjs').parseHostFiles(ready.hostFiles))===canonical(hostFiles));need(ready.jobId===header.job.id&&ready.sourceCommit===header.job.sha&&ready.sourceTree===header.sourceTree&&ready.inputSha256===header.inputSha256&&ready.originalCandidateSha256===header.originalCandidateSha256&&ready.runtimeSha256===header.runtimeSha256&&processClosed(ready.native));
 }
 const result=original?{...await require('./pipeline-customer-download-acceptance.cjs').admitPublicPhysical(args,candidate.channel),coreSha256:originalContext.coreSha256}:await require('./pipeline-customer-download-acceptance.cjs').admitPhysical(args);nativeRuntime.current();source.verifyPhysicalSource(root,header.job.sha,header.sourceTree);frame('aglit-physical-customer-complete-v1',result);
}

// Set below as fixed reviewed bootstrap/loader source, never a config command.
const NODE_BOOTSTRAP=String.raw`
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module');
const need=x=>{if(!x)throw Error('Frozen physical source loader rejected');};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.uid,s.mode,s.mtimeMs,s.ctimeMs].join(':');
function bytes(fd,max){const a=fs.fstatSync(fd);need(a.isFile()&&a.nlink===1&&a.uid===501&&!(a.mode&63)&&a.size>0&&a.size<=max);const b=Buffer.alloc(a.size);let n=0;while(n<b.length){const at=fs.readSync(fd,b,n,b.length-n,n);need(at>0);n+=at;}need(stamp(a)===stamp(fs.fstatSync(fd)));return b;}
try{
 need(process.argv.length===3&&/^[0-9]+$/.test(process.argv[1])&&/^[a-f0-9]{64}$/.test(process.argv[2]));
 const raw=bytes(Number(process.argv[1]),4194304);need(sha(raw)===process.argv[2]);const c=JSON.parse(raw);
 need(c&&typeof c.root==='string'&&Array.isArray(c.files)&&c.files.length<=64);const files=new Map();
 for(const item of c.files){need(item&&typeof item.name==='string'&&!files.has(item.name)&&Number.isSafeInteger(item.fd)&&item.fd>=3);const raw=bytes(item.fd,2097152);need(raw.length===item.size&&sha(raw)===item.sha256);files.set(path.join(c.root,item.name),raw);}
 const cache=new Map(),builtins=new Set(Module.builtinModules.flatMap(x=>[x,'node:'+x]));
 function resolve(id,parent){need(typeof id==='string');if(builtins.has(id))return id;need(id.startsWith('./')||id.startsWith('../'));const target=path.resolve(path.dirname(parent),id);const found=[target,target+'.cjs',target+'.json'].find(x=>files.has(x));need(found);return found;}
 function load(file){if(builtins.has(file))return require(file);if(cache.has(file))return cache.get(file).exports;need(files.has(file));const m=new Module(file);m.filename=file;m.paths=[];cache.set(file,m);m.require=id=>load(resolve(id,file));if(file.endsWith('.json'))m.exports=JSON.parse(files.get(file).toString('utf8'));else{need(file.endsWith('.cjs'));m._compile(files.get(file).toString('utf8'),file);}m.loaded=true;return m.exports;}
 const gate=expected=>{need(Number.isSafeInteger(c.gateFd)&&c.gateFd>=3);const b=Buffer.alloc(1);need(fs.readSync(c.gateFd,b,0,1,null)===1&&b[0]===expected);};
 const checkpoint=stage=>{const b=Buffer.from(JSON.stringify({kind:'aglit-physical-runtime-checkpoint-v1',stage})+'\n');need(fs.writeSync(1,b)===b.length);};
 checkpoint('loaded');
 gate(1); // Trusted system-Python parent has admitted this actual native image.
 const entry=load(path.join(c.root,'scripts/deploy/pipeline-customer-download-physical.cjs'));
 Promise.resolve(entry.remoteMain(c.header,c.runtimeFiles)).then(()=>{checkpoint('complete');gate(2);}).catch(()=>{process.stderr.write('Physical customer qualification stopped; retain original custody.\n');process.exitCode=1;});
}catch{process.stderr.write('Physical customer source admission stopped.\n');process.exitCode=1;}
`;
const BOOTSTRAP=String.raw`
import base64,ctypes,errno,hashlib,json,os,re,selectors,stat,struct,subprocess,sys,time
BASE='/Users/allen/.aglit-ai/pipeline/customer-download-physical'
NODE='/opt/homebrew/Cellar/node/25.6.0/bin/node'
NODE_SHA='9fbe4071d7f0e9b7043f130ec6cfdc08c0e005e04fd34189f97ef7af689df6e8'
CELLAR_PARENT={'path':'/opt/homebrew/Cellar','uid':501,'gid':80,'mode':0o775,'device':16777232,'inode':5131618}
ALLOWED=json.loads(base64.b64decode('${Buffer.from(JSON.stringify(source.SOURCE_FILES)).toString('base64')}'))
LOADER=base64.b64decode('${Buffer.from(NODE_BOOTSTRAP).toString('base64')}').decode('utf8')
def need(v):
 if not v: raise RuntimeError('Fixed physical handoff unavailable')
def pairs(rows):
 d={}
 for k,v in rows:
  need(k not in d);d[k]=v
 return d
def parse(b): return json.loads(b.decode('utf8'),object_pairs_hook=pairs)
def sha(b): return hashlib.sha256(b).hexdigest()
def closed(v,keys): need(type(v)==dict and set(v)==set(keys))
def exact(n):
 b=bytearray()
 while len(b)<n:
  c=sys.stdin.buffer.read(min(n-len(b),1048576));need(c);b.extend(c)
 return bytes(b)
def canonical(p): need(os.path.isabs(p) and os.path.normpath(p)==p and os.path.realpath(p)==p)
def directory(p,create=False,private=True):
 canonical(p)
 if create and not os.path.lexists(p): os.mkdir(p,0o700)
 s=os.lstat(p);need(stat.S_ISDIR(s.st_mode) and not stat.S_ISLNK(s.st_mode) and s.st_uid==501 and (stat.S_IMODE(s.st_mode)==0o700 if private else not s.st_mode&0o022))
def chain(p,create=False):
 need(p==BASE or p.startswith(BASE+'/'))
 parts=p.split('/');current='/Users/allen'
 s=os.lstat(current);need(stat.S_ISDIR(s.st_mode) and s.st_uid==501 and not s.st_mode&0o022);canonical(current)
 for part in parts[3:]:
  current+='/'+part;directory(current,create,current==BASE or current.startswith(BASE+'/'))
def stamp(s): return (s.st_dev,s.st_ino,s.st_nlink,s.st_size,s.st_uid,s.st_mode,s.st_mtime_ns,s.st_ctime_ns)
def held(p,maximum,private=True):
 canonical(p);f=os.open(p,os.O_RDONLY|os.O_NOFOLLOW);a=os.fstat(f)
 try:
  need(stat.S_ISREG(a.st_mode) and a.st_nlink==1 and a.st_uid in ([501] if private else [0,501]) and not a.st_mode&(0o077 if private else 0o022) and 0<a.st_size<=maximum)
  b=bytearray()
  while len(b)<a.st_size:
   v=os.read(f,min(1048576,a.st_size-len(b)));need(v);b.extend(v)
  need(stamp(a)==stamp(os.fstat(f))==stamp(os.lstat(p)));os.lseek(f,0,0);os.set_inheritable(f,True);return (f,bytes(b),a)
 except: os.close(f);raise
def write(p,b):
 chain(os.path.dirname(p),True);f=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 try:
  at=0
  while at<len(b): at+=os.write(f,b[at:])
  os.fsync(f)
 finally: os.close(f)
def object_hash(kind,b): return hashlib.sha1((kind+' '+str(len(b))+'\0').encode()+b).hexdigest()
def tree(b):
 rows={};at=0
 while at<len(b):
  space=b.find(b' ',at);zero=b.find(b'\0',space+1);need(space>at and zero>space+1 and zero+21<=len(b));mode=b[at:space].decode('ascii');name=b[space+1:zero].decode('utf8');need(re.fullmatch('[0-7]{5,6}',mode) and name and '/' not in name and name not in rows);rows[name]=(mode,b[zero+1:zero+21].hex());at=zero+21
 need(at==len(b));return rows
def source_proof(root,h):
 f,b,_=held(root+'/.aglit-physical-source.json',4194304);need(sha(b)==h['sourceCapsuleSha256']);c=parse(b)
 closed(c,['version','kind','sourceCommit','sourceTree','objects','files']);need(c['version']==1 and c['kind']=='aglit-physical-customer-source-v1' and c['sourceCommit']==h['job']['sha'] and c['sourceTree']==h['sourceTree'] and type(c['objects'])==list and 0<len(c['objects'])<=64 and type(c['files'])==list and len(c['files'])==len(ALLOWED));objects={}
 for row in c['objects']:
  closed(row,['type','oid','bytes']);need(row['type'] in ['commit','tree'] and re.fullmatch('[a-f0-9]{40}',row['oid']) and type(row['bytes'])==str and len(row['bytes'])<=1398104);raw=base64.b64decode(row['bytes'],validate=True);need(0<len(raw)<=1048576 and base64.b64encode(raw).decode()==row['bytes'] and object_hash(row['type'],raw)==row['oid'] and row['oid'] not in objects);objects[row['oid']]=(row['type'],raw)
 commit=objects.get(c['sourceCommit']);need(commit and commit[0]=='commit' and commit[1].startswith(('tree '+c['sourceTree']+'\n').encode()));visited={c['sourceCommit']};files=[];seen=set()
 for row in c['files']:
  closed(row,['path','gitBlob','sha256','size']);name=row['path'];need(name in ALLOWED and name not in seen and re.fullmatch('[a-f0-9]{40}',row['gitBlob']) and re.fullmatch('[a-f0-9]{64}',row['sha256']) and type(row['size'])==int and 0<row['size']<=2097152);seen.add(name);oid=c['sourceTree'];parts=name.split('/')
  for i,part in enumerate(parts):
   parent=objects.get(oid);need(parent and parent[0]=='tree');visited.add(oid);child=tree(parent[1]).get(part);need(child)
   if i==len(parts)-1: need(child[0] in ['100644','100755'] and child[1]==row['gitBlob'])
   else: need(child[0] in ['40000','040000']);oid=child[1]
  fd,raw,_=held(root+'/'+name,2097152);need(len(raw)==row['size'] and sha(raw)==row['sha256'] and object_hash('blob',raw)==row['gitBlob']);files.append({'name':name,'fd':fd,'size':len(raw),'sha256':row['sha256']})
 need(seen==set(ALLOWED) and visited==set(objects));return files
def macho(raw):
 # Parse the already held, hash-pinned bytes, not another path opened by a tool.
 if raw[:4] in [b'\xca\xfe\xba\xbe',b'\xca\xfe\xba\xbf']:
  wide=raw[:4]==b'\xca\xfe\xba\xbf';need(len(raw)>=8);count=struct.unpack_from('>I',raw,4)[0];need(0<count<=32);chosen=[];step=32 if wide else 20;need(8+count*step<=len(raw))
  for i in range(count):
   at=8+i*step;cpu=struct.unpack_from('>I',raw,at)[0];offset,size=struct.unpack_from('>QQ' if wide else '>II',raw,at+8);need(offset>0 and size>=32 and offset+size<=len(raw))
   if cpu==0x0100000c: chosen.append(raw[offset:offset+size])
  need(len(chosen)==1);raw=chosen[0]
 need(len(raw)>=32 and raw[:4]==b'\xcf\xfa\xed\xfe');cpu,subtype,kind,commands,length=struct.unpack_from('<IIIII',raw,4);need(cpu==0x0100000c and kind in [2,6] and 0<commands<=4096 and 0<length<=len(raw)-32);at=32;rpaths=[];loads=[]
 for _ in range(commands):
  need(at+8<=32+length);cmd,size=struct.unpack_from('<II',raw,at);need(size>=8 and size%8==0 and at+size<=32+length)
  if cmd in [0xc,0x80000018,0x8000001f,0x20,0x80000023,0x8000001c,0xe]:
   need(size>=12);offset=struct.unpack_from('<I',raw,at+8)[0];need(offset>=(24 if cmd in [0xc,0x80000018,0x8000001f,0x20,0x80000023] else 12) and offset<size);zero=raw.find(b'\0',at+offset,at+size);need(zero>at+offset);text=raw[at+offset:zero].decode('utf8');need(len(text)<=1024 and not re.search(r'[\x00-\x1f\x7f]',text))
   if cmd==0x8000001c: rpaths.append(text)
   elif cmd==0xe: need(text=='/usr/lib/dyld')
   else: loads.append(text)
  # Embedded environment/search overrides and obsolete loaders are unsupported.
  need(cmd not in [0x27,0x6,0x7,0x9,0x10]);at+=size
 need(at==32+length);return rpaths,loads
def no_acl(p):
 r=subprocess.run(['/bin/ls','-lde',p],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5,check=True);need(not r.stderr and len(r.stdout.rstrip(b'\n').split(b'\n'))==1)
def runtime_parents(p):
 current=os.path.dirname(p)
 while True:
  canonical(current);s=os.lstat(current);need(stat.S_ISDIR(s.st_mode) and s.st_uid in [0,501]);need((s.st_uid,s.st_gid,stat.S_IMODE(s.st_mode),s.st_dev,s.st_ino)==(501,80,0o775,16777232,5131618) if current==CELLAR_PARENT['path'] else not s.st_mode&0o022);no_acl(current);need(stamp(s)==stamp(os.lstat(current)))
  if current=='/opt': break
  need(current.startswith('/opt/'));current=os.path.dirname(current)
def namespace(pins):
 closed(pins,['version','kind','physicalHost','hostBinding','uid','node','libraries','dependencies','systemLibraryBoundary','observedAt','runtimeParentException']);need(pins['runtimeParentException']==CELLAR_PARENT);need(pins['version']==1 and pins['kind']=='aglit-original-physical-qualification-runtime-v1' and pins['physicalHost']=='allens-macbook-pro.tailnet.ts.net' and pins['hostBinding']=='5945f500-1e21-577a-b356-ac3c6654a236' and pins['uid']==501 and pins['systemLibraryBoundary']=='authenticated-root-enabled')
 need(type(pins['libraries'])==list and 0<len(pins['libraries'])<=128 and type(pins['dependencies'])==list and 0<len(pins['dependencies'])<=256)
 expected={};total=0
 for item in [pins['node']]+pins['libraries']:
  closed(item,['path','size','sha256','uid','mode']+(['version'] if item is pins['node'] else []));need(type(item['path'])==str and item['path'].startswith('/opt/homebrew/Cellar/') and os.path.normpath(item['path'])==item['path'] and item['path'] not in expected and item['uid']==501 and item['mode']==(0o555 if item is pins['node'] else 0o444) and type(item['size'])==int and 0<item['size']<=268435456 and re.fullmatch('[a-f0-9]{64}',item['sha256']));expected[item['path']]=item;total+=item['size']
 need(total<=1073741824 and pins['node']=={'path':NODE,'version':'v25.6.0','size':68384,'sha256':NODE_SHA,'uid':501,'mode':0o555})
 r=subprocess.run(['/usr/bin/csrutil','authenticated-root','status'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5,check=True);need(not r.stderr and r.stdout.strip() in [b'Authenticated Root status: enabled',b'Authenticated Root status: enabled.'])
 pending=[(NODE,())];seen={};edges=[];identities=[];aliases=[]
 while pending:
  selected,inherited=pending.pop(0)
  if selected in seen: continue
  need(selected in expected);item=expected[selected];runtime_parents(selected);no_acl(selected);fd,raw,before=held(selected,268435456,False);need(before.st_uid==501 and stat.S_IMODE(before.st_mode)==item['mode'] and len(raw)==item['size'] and sha(raw)==item['sha256']);paths,loads=macho(raw);identities.append((selected,fd,before))
  expand=lambda text:text.replace('@loader_path',os.path.dirname(selected)).replace('@executable_path',os.path.dirname(NODE))
  search=tuple(dict.fromkeys([*[expand(x) for x in paths],*inherited]));seen[selected]={'path':selected,'fd':fd,'identity':{'device':str(before.st_dev),'inode':str(before.st_ino),'size':str(before.st_size),'uid':str(before.st_uid),'mode':str(before.st_mode),'mtimeNs':str(before.st_mtime_ns),'ctimeNs':str(before.st_ctime_ns)}}
  for install in loads:
   if install.startswith('/usr/lib/') or install.startswith('/System/Library/'):
    need(os.path.normpath(install)==install);edges.append({'from':selected,'installName':install,'system':True});continue
   if install.startswith('@rpath/'):
    candidates=[os.path.join(root,install[len('@rpath/'):]) for root in search];resolved={os.path.realpath(p) for p in candidates if os.path.isfile(p)};need(len(resolved)==1);target=next(iter(resolved));aliases.append((tuple(candidates),target))
   else:
    value=expand(install);need(os.path.isabs(value));target=os.path.realpath(value);aliases.append(((value,),target))
   need(target in expected)
   if target==selected: continue
   edges.append({'from':selected,'installName':install,'resolvedPath':target,'system':False});pending.append((target,search))
  need(stamp(before)==stamp(os.fstat(fd))==stamp(os.lstat(selected)))
 need(set(seen)==set(expected) and sorted(json.dumps(x,sort_keys=True) for x in edges)==sorted(json.dumps(x,sort_keys=True) for x in pins['dependencies']))
 def current():
  for selected,fd,before in identities:
   runtime_parents(selected);no_acl(selected);need(stamp(before)==stamp(os.fstat(fd))==stamp(os.lstat(selected)));digest=hashlib.sha256();at=0
   while at<before.st_size:
    part=os.pread(fd,min(1048576,before.st_size-at),at);need(part);at+=len(part);digest.update(part)
   need(digest.hexdigest()==expected[selected]['sha256'] and stamp(before)==stamp(os.fstat(fd)))
  for candidates,target in aliases: need({os.path.realpath(p) for p in candidates if os.path.isfile(p)}=={target})
 current();return list(seen.values()),current

# Public SDK sys/proc_info.h layouts, compile-checked against the arm64 SDK.
# This queries only the exact owned child, never all PIDs or a Mach task port.
class RegionInfo(ctypes.Structure):
 _fields_=[('protection',ctypes.c_uint32),('max_protection',ctypes.c_uint32),('inheritance',ctypes.c_uint32),('flags',ctypes.c_uint32),('offset',ctypes.c_uint64),('details',ctypes.c_uint32*14),('address',ctypes.c_uint64),('size',ctypes.c_uint64)]
class VnodeStat(ctypes.Structure):
 _fields_=[('device',ctypes.c_uint32),('mode',ctypes.c_uint16),('links',ctypes.c_uint16),('inode',ctypes.c_uint64),('uid',ctypes.c_uint32),('gid',ctypes.c_uint32),('atime',ctypes.c_int64),('atime_ns',ctypes.c_int64),('mtime',ctypes.c_int64),('mtime_ns',ctypes.c_int64),('ctime',ctypes.c_int64),('ctime_ns',ctypes.c_int64),('birth',ctypes.c_int64),('birth_ns',ctypes.c_int64),('size',ctypes.c_int64),('blocks',ctypes.c_int64),('blksize',ctypes.c_int32),('flags',ctypes.c_uint32),('generation',ctypes.c_uint32),('rdevice',ctypes.c_uint32),('spare',ctypes.c_int64*2)]
class VnodeInfo(ctypes.Structure):
 _fields_=[('stat',VnodeStat),('type',ctypes.c_int),('pad',ctypes.c_int),('fsid',ctypes.c_int32*2)]
class VnodePath(ctypes.Structure):
 _fields_=[('info',VnodeInfo),('path',ctypes.c_char*1024)]
class RegionPath(ctypes.Structure):
 _fields_=[('region',RegionInfo),('vnode',VnodePath)]
def child_occurrence(child,expected=None):
 need(child.poll() is None)
 raw=subprocess.run(['/bin/ps','-p',str(child.pid),'-o','uid=','-o','ppid=','-o','lstart=','-o','comm='],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5,check=True,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 need(not raw.stderr and len(raw.stdout)<=8192)
 m=re.fullmatch(r'\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+([^\r\n]+)\s*',raw.stdout.decode())
 need(m and int(m[1])==501 and int(m[2])==os.getpid())
 query=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True).proc_pidpath
 query.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32];query.restype=ctypes.c_int
 executable=ctypes.create_string_buffer(4096);count=query(child.pid,executable,4096)
 need(0<count<4096 and executable.value.decode('utf8')==NODE)
 actual={'pid':child.pid,'birthDigest':sha(m[3].encode()),'executableSha256':NODE_SHA}
 need((expected is None or actual==expected) and child.poll() is None)
 return actual

def admit_child_images(child,original,runtime_files,recheck_namespace):
 child_occurrence(child,original);recheck_namespace()
 need(ctypes.sizeof(RegionInfo)==96 and ctypes.sizeof(VnodeStat)==136 and ctypes.sizeof(VnodeInfo)==152 and ctypes.sizeof(RegionPath)==1272)
 native=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True).proc_pidinfo
 native.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int];native.restype=ctypes.c_int
 expected={(int(row['identity']['device']),int(row['identity']['inode'])):row for row in runtime_files}
 need(len(expected)==len(runtime_files));seen=set();address=0;ended=False;deadline=time.monotonic()+30
 for _ in range(10000):
  need(time.monotonic()<deadline);info=RegionPath();ctypes.set_errno(0)
  count=native(child.pid,8,address,ctypes.byref(info),ctypes.sizeof(info))
  if count==0:
   need(ctypes.get_errno()==errno.EINVAL);ended=True;break
  need(count==ctypes.sizeof(info) and info.region.size>0 and info.region.address>=address)
  next_address=info.region.address+info.region.size;need(address<next_address<2**64);address=next_address
  name=bytes(info.vnode.path).decode('utf8');v=info.vnode.info.stat
  if not name:
   need(v.inode==0);continue # Anonymous/JIT pages do not assert a file image.
  need(os.path.isabs(name) and os.path.normpath(name)==name and not re.search(r'[\x00-\x1f\x7f]',name))
  if name.startswith('/usr/lib/') or name.startswith('/System/Library/'): continue
  key=(v.device,v.inode);need(key in expected and stat.S_ISREG(v.mode))
  row=expected[key];held_stat=os.fstat(row['fd'])
  need(name==row['path'] and (v.uid,v.gid,v.mode,v.links,v.size,v.mtime*1000000000+v.mtime_ns,v.ctime*1000000000+v.ctime_ns)==(held_stat.st_uid,held_stat.st_gid,held_stat.st_mode,held_stat.st_nlink,held_stat.st_size,held_stat.st_mtime_ns,held_stat.st_ctime_ns))
  if info.region.protection&4: seen.add(key) # Each pinned image must actually have executable mapped pages.
 need(ended and seen==set(expected));child_occurrence(child,original);recheck_namespace()


def supervise_node(control_fd,control_hash,gate_read,gate_write,files,runtime_files,environment,h,stage,recheck_namespace):
 inherited=tuple(sorted({control_fd,gate_read,*[row['fd'] for row in files],*[row['fd'] for row in runtime_files]}))
 child=None;selector=selectors.DefaultSelector();complete=None;original=None
 try:
  recheck_namespace()
  child=subprocess.Popen([NODE,'-e',LOADER,str(control_fd),control_hash],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=environment,close_fds=True,pass_fds=inherited)
  os.close(gate_read);gate_read=None
  selector.register(child.stdout,selectors.EVENT_READ,'stdout');selector.register(child.stderr,selectors.EVENT_READ,'stderr')
  pending=bytearray();total=0;loaded=False;ready=False;ready_host_files=None;restore_notified=False;acknowledged=False;deadline=time.monotonic()+120*60
  while selector.get_map():
   need(time.monotonic()<deadline)
   for selected,_ in selector.select(timeout=1):
    data=os.read(selected.fileobj.fileno(),4096)
    if not data: selector.unregister(selected.fileobj);continue
    need(selected.data=='stdout');total+=len(data);need(total<=65536);pending.extend(data)
    while b'\n' in pending:
     raw,_,tail=pending.partition(b'\n');pending=bytearray(tail);frame=parse(raw)
     if frame.get('kind')=='aglit-physical-runtime-checkpoint-v1':
      closed(frame,['kind','stage'])
      if frame['stage']=='loaded':
       need(not loaded and complete is None);original=child_occurrence(child);admit_child_images(child,original,runtime_files,recheck_namespace);need(os.write(gate_write,b'\x01')==1);loaded=True
      else:
       need(frame['stage']=='complete' and loaded and complete is not None and not acknowledged);admit_child_images(child,original,runtime_files,recheck_namespace);need(os.write(gate_write,b'\x02')==1);acknowledged=True
      continue
     if frame.get('kind')=='aglit-native-public-qualification-restore-ready-v1':
      closed(frame,['kind','scopeId','nativeEventJournalSha256'])
      need(loaded and ready and h['action']=='collect' and complete is None and not acknowledged and not restore_notified and type(frame['scopeId'])==str and re.fullmatch('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',frame['scopeId']) and type(frame['nativeEventJournalSha256'])==str and re.fullmatch('[a-f0-9]{64}',frame['nativeEventJournalSha256']))
      admit_child_images(child,original,runtime_files,recheck_namespace)
      candidate_fd,candidate_raw,_=held(stage+'/original-candidate.json',1048576)
      try:need(sha(candidate_raw)==h['originalCandidateSha256']);candidate=parse(candidate_raw)
      finally:os.close(candidate_fd)
      need(candidate['jobId']==h['job']['id'] and candidate['sourceCommit']==h['job']['sha'] and candidate['sourceTree']==h['sourceTree'] and candidate['inputSha256']==h['inputSha256'])
      core={'sourceCommit':h['job']['sha'],'sourceTree':h['sourceTree'],'platform':'mac','versionString':candidate['versionString'],'inputSha256':h['inputSha256'],'installerSha256':candidate['installerSha256'],'installerBytes':candidate['installerBytes'],'inspectionReceiptSha256':candidate['inspectionReceiptSha256'],'assets':candidate['assets']}
      canonical=lambda value:json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf8')
      record=h['qualificationDirectory']+'/customer-download-native-acceptance/'+h['inputSha256']+'/'+candidate['installerSha256'];observed=[]
      try:
       for name in ['native-observation.json','events.json']:observed.append((record+'/'+name,*held(record+'/'+name,1048576)))
       observation=parse(observed[0][2]);events=parse(observed[1][2])
       need(type(observation)==dict and type(events)==list and 0<len(events)<=65536 and canonical(observation.get('core'))==canonical(core) and observation.get('coreSha256')==sha(canonical(core)) and observation.get('scopeId')==frame['scopeId'] and observation.get('nativeJournalSha256')==frame['nativeEventJournalSha256'] and sha(b''.join(canonical(event)+b'\n' for event in events))==frame['nativeEventJournalSha256'])
       for name,fd,raw,before in observed:need(stamp(before)==stamp(os.fstat(fd))==stamp(os.lstat(name)))
       child_occurrence(child,original);recheck_namespace()
       write(stage+'/restore-ready.json',(json.dumps({'version':1,'kind':'aglit-physical-customer-restore-notice-v1','scopeId':frame['scopeId'],'jobId':h['job']['id'],'sourceCommit':h['job']['sha'],'inputSha256':h['inputSha256'],'installerSha256':candidate['installerSha256'],'coreSha256':sha(canonical(core)),'native':original,'nativeEventJournalSha256':frame['nativeEventJournalSha256'],'observationSha256':sha(observed[0][2]),'eventsSha256':sha(observed[1][2])},separators=(',',':'))+'\n').encode());restore_notified=True
      finally:
       for _,fd,_,_ in observed:os.close(fd)
      continue
     original_family=h['kind']=='aglit-original-package-physical-handoff-v1'
     closed(frame,['version','kind','nonce','action','jobId','sourceCommit','stage','native','proof']+(['hostFiles'] if original_family else []))
     if original_family:
      closed(frame['hostFiles'],['entrySha256','asarSha256','executableSha256']);need(all(type(v)==str and re.fullmatch('[a-f0-9]{64}',v) for v in frame['hostFiles'].values()) and (ready_host_files is None or frame['hostFiles']==ready_host_files))
     need(loaded and not acknowledged and frame['version']==1 and frame['nonce']==h['nonce'] and frame['action']==h['action'] and frame['jobId']==h['job']['id'] and frame['sourceCommit']==h['job']['sha'] and frame['stage']==stage and frame['native']==original)
     if frame['kind']=='aglit-physical-customer-ready-v1':
      need(h['action']=='collect' and not ready and complete is None and frame['proof'] is None);admit_child_images(child,original,runtime_files,recheck_namespace);sys.stdout.buffer.write(raw+b'\n');sys.stdout.buffer.flush();ready=True;ready_host_files=frame.get('hostFiles')
     else:
      need(frame['kind']=='aglit-physical-customer-complete-v1' and complete is None and (ready or h['action']=='admit'))
      closed(frame['proof'],['receiptSha256','producerSource','producerPid','producerBirthDigest','inputSha256','installerSha256','checkedAt']+(['coreSha256'] if original_family else []))
      if original_family: need(type(frame['proof']['coreSha256'])==str and re.fullmatch('[a-f0-9]{64}',frame['proof']['coreSha256']))
      complete=raw
  need(not pending and acknowledged and complete is not None and child.wait(timeout=5)==0)
  # Completion is released only after the same admitted child actually closes.
  sys.stdout.buffer.write(complete+b'\n');sys.stdout.buffer.flush()
 finally:
  selector.close()
  for fd in [gate_read,gate_write]:
   if fd is not None: os.close(fd)
  if child is not None:
   if child.stdout: child.stdout.close()
   if child.stderr: child.stderr.close()
  # No signals, retry or inferred closure on an admission/transport failure.

try:
 need(sys.platform=='darwin' and os.getuid()==501 and os.uname().machine=='arm64' and os.path.expanduser('~')=='/Users/allen')
 observed=subprocess.run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5,check=True);ids=re.findall(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"',observed.stdout);need(not observed.stderr and len(ids)==1 and ids[0].decode().lower()=='5945f500-1e21-577a-b356-ac3c6654a236')
 length=struct.unpack('>Q',exact(8))[0];need(0<length<=2097152);h=parse(exact(length));closed(h,['version','kind','action','nonce','job','sourceTree','inputSha256','qualificationDirectory','originalCandidateSha256','inspectionSha256','sourceCapsuleSha256','runtimeSha256','files','sourceFiles'])
 need(h['version']==1 and h['kind'] in ['aglit-original-physical-customer-handoff-v1','aglit-original-package-physical-handoff-v1'] and h['action'] in ['collect','admit'] and re.fullmatch('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',h['nonce']) and h['sourceFiles']==ALLOWED);closed(h['job'],['id','sha','resourceId']);j=h['job'];need(re.fullmatch('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',j['id']) and re.fullmatch('[a-f0-9]{40}',j['sha']) and j['resourceId']=='customer-download-mac' and re.fullmatch('[a-f0-9]{40}',h['sourceTree']))
 for k in ['inputSha256','originalCandidateSha256','inspectionSha256','sourceCapsuleSha256','runtimeSha256']: need(type(h[k])==str and re.fullmatch('[a-f0-9]{64}',h[k]))
 need(type(h['qualificationDirectory'])==str and (h['qualificationDirectory']==BASE+'/'+j['id']+'/'+j['sha']+'/qualification' if h['kind']=='aglit-original-package-physical-handoff-v1' else h['qualificationDirectory'].startswith('/Users/allen/.aglit-ai/purgeable-artifacts/')) and os.path.normpath(h['qualificationDirectory'])==h['qualificationDirectory'] and not re.search(r'[\x00-\x1f\x7f]',h['qualificationDirectory']) and len(h['qualificationDirectory'])<=4096)
 stage=BASE+'/'+j['id']+'/'+j['sha'];root=stage+'/source';seal={k:h[k] for k in ['job','sourceTree','inputSha256','qualificationDirectory','originalCandidateSha256','inspectionSha256','sourceCapsuleSha256','runtimeSha256']}
 if h['kind']=='aglit-original-package-physical-handoff-v1': seal['kind']=h['kind']
 need(type(h['files'])==list and len(h['files'])<=64)
 if h['action']=='collect':
  chain(os.path.dirname(stage),True);need(not os.path.lexists(stage));os.mkdir(stage,0o700);seen=set();total=0
  for item in h['files']:
   closed(item,['path','size','sha256']);name=item['path'];need(type(name)==str and name not in seen and len(name)<=512 and (name in ['source/'+x for x in ALLOWED] or name in ['source/.aglit-physical-source.json','original-candidate.json','original-byte-inspection.json','runtime.json'] or re.fullmatch('source/release/candidate/[A-Za-z0-9._-]{1,160}',name)));seen.add(name);need(type(item['size'])==int and 0<item['size']<=2147483648 and re.fullmatch('[a-f0-9]{64}',item['sha256']));total+=item['size'];need(total<=13*1024**3);target=stage+'/'+name;chain(os.path.dirname(target),True);out=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600);remaining=item['size'];hash=hashlib.sha256()
   try:
    while remaining:
     b=exact(min(1048576,remaining));hash.update(b);at=0
     while at<len(b): at+=os.write(out,b[at:])
     remaining-=len(b)
    os.fsync(out);need(hash.hexdigest()==item['sha256'])
   finally: os.close(out)
  required={'source/'+x for x in ALLOWED}|{'source/.aglit-physical-source.json','original-candidate.json','original-byte-inspection.json','runtime.json'};need(required<=seen)
  _,raw,_=held(stage+'/original-candidate.json',1048576);need(sha(raw)==h['originalCandidateSha256']);candidate=parse(raw);need(candidate['jobId']==j['id'] and candidate['sourceCommit']==j['sha'] and candidate['sourceTree']==h['sourceTree'] and candidate['platform']=='mac' and candidate['inputSha256']==h['inputSha256'] and type(candidate['assets'])==list and len(candidate['assets'])==(3 if h['kind']=='aglit-original-package-physical-handoff-v1' else 6))
  _,raw,_=held(stage+'/original-byte-inspection.json',1048576);need(sha(raw)==h['inspectionSha256']);inspection=parse(raw);assets={}
  for asset in candidate['assets']+inspection['receipt']['assets']:
   need(re.fullmatch('[A-Za-z0-9._-]{1,160}',asset['name']) and type(asset['size'])==int and 0<asset['size']<=2147483648 and re.fullmatch('[a-f0-9]{64}',asset['sha256']));old=assets.get(asset['name']);need(old is None or old==(asset['size'],asset['sha256']));assets[asset['name']]=(asset['size'],asset['sha256'])
  need(len(assets)<=9 and seen==required|{'source/release/candidate/'+n for n in assets})
  for name,(size,digest) in assets.items():
   item=next(x for x in h['files'] if x['path']=='source/release/candidate/'+name);need(item['size']==size and item['sha256']==digest)
  for name in ['state','pipeline','artifacts/jobs/'+j['id']+'/outputs']+(['qualification'] if h['kind']=='aglit-original-package-physical-handoff-v1' else []): chain(stage+'/'+name,True)
 else:
  need(not h['files']);chain(stage);_,raw,_=held(stage+'/handoff.json',65536);need(parse(raw)==seal)
 need(sys.stdin.buffer.read(1)==b'')
 files=source_proof(root,h);_,runtime,_=held(stage+'/runtime.json',1048576);need(sha(runtime)==h['runtimeSha256']);_,policy,_=held(root+'/scripts/deploy/pipeline-customer-download-physical-runtime-pins.json',1048576);need(runtime==policy);pins=parse(runtime);runtime_files,recheck_namespace=namespace(pins)
 if h['action']=='collect': write(stage+'/handoff.json',(json.dumps(seal,separators=(',',':'))+'\n').encode())
 gate_read,gate_write=os.pipe()
 control={'root':root,'files':files,'header':h,'runtimeFiles':runtime_files,'gateFd':gate_read};raw=(json.dumps(control,separators=(',',':'))+'\n').encode();controlfile=stage+'/bootstrap-'+h['nonce']+'.json';write(controlfile,raw);fd,actual,_=held(controlfile,4194304);need(actual==raw)
 os.chdir(root);environment={'HOME':'/Users/allen','USER':'allen','LOGNAME':'allen','PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'C','LC_ALL':'C','TMPDIR':'/tmp/'}
 supervise_node(fd,sha(raw),gate_read,gate_write,files,runtime_files,environment,h,stage,recheck_namespace)
except:
 sys.stderr.write('Physical customer handoff stopped; retained source and original scope require inspection.\n');sys.exit(1)
`;
module.exports={collect,admit,collectOriginal:collect,admitOriginal:admit,shouldUse,verifyPhysicalSource:source.verifyPhysicalSource,remoteMain};
