'use strict';
// Import independently built PublicAPI bytes; never manufacture a local compilation.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),zlib=require('node:zlib');
const defaultPolicy=require('./public-api-artifact-handoff-policy.cjs'),schema=require('./public-api-artifact-handoff.schema.json');
const root=path.resolve(__dirname,'../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,commit=/^[a-f0-9]{40}$/;
const roots=['packages/public-api/dist/bundle','packages/public-api/remote-access-dist'];
const required=['public-api/public-api-worker.js','notification/notification-capability-worker.js','subdomain/subdomain-proxy-worker.js','third-party-api/third-party-api-worker.js'].map(p=>roots[0]+'/'+p);
const need=(v,m='Original authenticated PublicAPI artifact handoff required')=>{if(!v)throw Error(m);};
function validate(v,r){
 if(r.$ref){need(/^#\/\$defs\/[A-Za-z]+$/.test(r.$ref));return validate(v,schema.$defs[r.$ref.split('/').at(-1)]);}
 if(r.enum)need(r.enum.includes(v));
 if(r.const!==undefined){need(v===r.const);return;}
 if(r.type==='object'){need(v&&typeof v==='object'&&!Array.isArray(v)&&r.required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>Object.hasOwn(r.properties,k)));for(const[k,x]of Object.entries(v))validate(x,r.properties[k]);}
 else if(r.type==='array'){need(Array.isArray(v)&&v.length>=r.minItems&&v.length<=r.maxItems);for(const x of v)validate(x,r.items);}
 else if(r.type==='integer')need(Number.isSafeInteger(v)&&v>=r.minimum&&v<=r.maximum);
 else if(r.type==='string')need(typeof v==='string'&&v.length<=(r.maxLength??Infinity)&&(!r.pattern||new RegExp(r.pattern).test(v))&&(!r.format||Number.isFinite(Date.parse(v))));
}
function builderSelector(value=defaultPolicy.defaultBuilder){validate(value,schema.$defs.builderSelector);return value;}
function builderPolicy(value=defaultPolicy.defaultBuilder){const builder=builderSelector(value);const policy=defaultPolicy.builders?.[builder];need(policy&&typeof policy.host==='string');return policy;}
function verifyHostKeys(rows,builder=defaultPolicy.defaultBuilder){
 const policy=builderPolicy(builder),keys=new Map();for(const row of rows){need(Array.isArray(row)&&row[1]==='ssh-ed25519'&&typeof row[2]==='string');const bytes=Buffer.from(row[2],'base64');need(bytes.length&&bytes.toString('base64').replace(/=+$/,'')===row[2].replace(/=+$/,''));keys.set(bytes.toString('hex'),bytes);}
 need(keys.size===1&&'SHA256:'+crypto.createHash('sha256').update([...keys.values()][0]).digest('base64').replace(/=+$/,'')===policy.sshHostKeySha256,'Original selected builder SSH host pin differs');
}
function stamp(s){return [s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');}
function held(file,maximum,privateFile=false){
 const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size>0n&&s.size<=BigInt(maximum)&&s.uid===BigInt(process.getuid())&&!(s.mode&BigInt(privateFile?0o077:0o022))&&fs.realpathSync(file)===file);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const bytes=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})));return bytes;}finally{fs.closeSync(fd);}
}
function parentCustody(p){let existing=path.dirname(p);while(!fs.existsSync(existing))existing=path.dirname(existing);const s=fs.lstatSync(existing);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(existing)===existing&&s.uid===process.getuid()&&!(s.mode&0o022));}
function directory(p,create=false){need(path.isAbsolute(p)&&path.resolve(p)===p);if(create&&!fs.existsSync(p)){parentCustody(p);fs.mkdirSync(p,{recursive:true,mode:0o700});}const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===process.getuid()&&!(s.mode&0o077));}
function exclusive(file,bytes){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
const git=(args,cwd=root)=>cp.execFileSync('git',args,{cwd,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024}).trim();
function nativeBuilder(builder=defaultPolicy.defaultBuilder){const policy=builderPolicy(builder);need(process.platform==='darwin'&&process.getuid()===policy.uid);const text=cp.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:65536});need(text.match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]{36})"/)?.[1]===policy.hardwareUuid);return{host:policy.host,hardwareUuid:policy.hardwareUuid,uid:policy.uid};}
function decoded(value){const b=Buffer.from(value,'base64');need(b.toString('base64')===value);return b;}
function relative(p){need(typeof p==='string'&&p.length<=255&&/^[A-Za-z0-9._/-]+$/.test(p)&&p.split('/').every(n=>n&&n!=='.'&&n!=='..')&&roots.some(r=>p.startsWith(r+'/')));return p;}
function buildEvidence(manifest,directoryRoot=root,builder=defaultPolicy.defaultBuilder){
 const policy=builderPolicy(builder);need(builderSelector(manifest.builderSelector)===builderSelector(builder));
 const owner=JSON.parse(decoded(manifest.sourceOwnerBase64));
 require(path.join(directoryRoot,'packages/pipeline-app/src/pipeline-build-source.cjs')).validateBuildSourceReceipt(owner);
 need(owner.kind==='aglit-pipeline-reusable-source-v1'&&owner.version===1&&owner.directory===policy.sourceRoot&&owner.sourceCommit===manifest.sourceCommit&&typeof owner.owner==='string'&&owner.owner.length>0&&path.isAbsolute(owner.repository)&&path.isAbsolute(owner.commonDirectory));
 const config=JSON.parse(decoded(manifest.configBase64)),state=JSON.parse(decoded(manifest.stateBase64)),cd=require(path.join(directoryRoot,'packages/pipeline-app/scripts/package-cd.cjs'));
 need(config&&Array.isArray(config.targets)&&config.targets.length<=32&&typeof config.branch==='string'&&path.isAbsolute(config.stateDirectory));
 const matches=config.targets.filter(v=>v.id===state.id);need(matches.length===1);const target={...matches[0]};
 need(target.package==='packages/public-api'&&target.directory===policy.sourceRoot&&state.package===target.package&&state.sha===manifest.sourceCommit&&state.phase==='ready'&&state.publicApiArtifactImport===undefined&&state.sourceAdmission===undefined&&Array.isArray(state.completedStages)&&state.completedStages.length===0);
 need(manifest.stateFile===path.join(config.stateDirectory,target.id+'.json')&&manifest.configFile.startsWith(policy.configurationRoot)&&config.stateDirectory.startsWith(policy.configurationRoot));
 cd.applyPackagePipeline(target,directoryRoot,manifest.sourceCommit,{...config,targets:[target]});
 const e=state.execution;require(path.join(directoryRoot,'packages/pipeline-app/src/package-cd-report.cjs')).parsePipelineExecution(e);
 need(e.run.id===manifest.runId&&e.run.sourceCommit===manifest.sourceCommit&&e.run.pipelineId===(config.report?.runner||'agle')+':'+target.id&&e.config?.file===target.pipelinePlan.file&&e.config.sourceCommit===manifest.sourceCommit&&e.config.sha256===target.pipelinePlan.sha256&&JSON.stringify(e.steps)===JSON.stringify(target.pipelinePlan.steps));
 const attempt=e.attempts.filter(v=>v.stepId==='build').at(-1);need(attempt?.id===manifest.buildAttemptId&&attempt.runId===e.run.id&&attempt.status==='succeeded'&&attempt.exitCode===0&&attempt.signal===null&&attempt.executionKind!=='artifact-import'&&attempt.artifactImport===undefined&&Number.isFinite(Date.parse(attempt.startedAt))&&Number.isFinite(Date.parse(attempt.completedAt))&&Date.parse(attempt.completedAt)<=Date.parse(manifest.closedAt));
 // The authenticated builder revalidates the complete signature using its own private config.
 if(directoryRoot===policy.sourceRoot)need(state.signature===cd.releaseSignature(cd.configAt(manifest.configFile),target));
 return{config,state,target,attempt};
}
function assertClosedSource(){
 const ps=cp.execFileSync('/bin/ps',['-axo','pid=,ppid=,args='],{encoding:'utf8',maxBuffer:8*1024*1024}),rows=ps.split('\n').map(l=>l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean),allowed=new Set([process.pid]);
 for(let pid=process.ppid;pid>1;){allowed.add(pid);const row=rows.find(r=>Number(r[1])===pid);if(!row)break;pid=Number(row[2]);}
 need(!rows.some(r=>!allowed.has(Number(r[1]))&&r[3].includes(root)),'Original builder source has an executing owner');
 const lsof=cp.spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',maxBuffer:32*1024*1024});need(lsof.status===0);let pid;
 for(const line of lsof.stdout.split('\n')){if(line[0]==='p')pid=Number(line.slice(1));if(line[0]==='n'&&line.slice(1).startsWith(root+'/'))need(allowed.has(pid),'Original builder source has a native reader');}
}
function listArtifacts(){const files=[];let total=0;for(const prefix of roots){const visit=dir=>{for(const name of fs.readdirSync(dir).sort()){const file=path.join(dir,name),s=fs.lstatSync(file);need(!s.isSymbolicLink());if(s.isDirectory())visit(file);else{need(s.isFile());const p=relative(path.relative(root,file)),bytes=held(file,67108864);total+=bytes.length;need(total<=268435456&&files.length<4096);files.push({path:p,bytes:bytes.length,sha256:sha(bytes)});}}};visit(path.join(root,prefix));}need(required.every(p=>files.some(f=>f.path===p))&&files.some(f=>f.path===roots[1]+'/index.html'));return files;}
function capsule(source,runId,builder=defaultPolicy.defaultBuilder){const policy=builderPolicy(builder);need(commit.test(source)&&uuid.test(runId));return path.join(policy.capsuleRoot,source,runId);}
function sealBuild({configFile,targetId,sourceCommit,builder=defaultPolicy.defaultBuilder}){
 builder=builderSelector(builder);const policy=builderPolicy(builder);
 need(commit.test(sourceCommit)&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId)&&path.isAbsolute(configFile));nativeBuilder(builder);need(root===policy.sourceRoot&&git(['rev-parse','HEAD'])===sourceCommit&&!git(['status','--porcelain','--untracked-files=normal']));
 const cd=require(path.join(root,'packages/pipeline-app/scripts/package-cd.cjs')),configBytes=held(configFile,98304,true),config=cd.configAt(configFile),target=config.targets.find(v=>v.id===targetId);need(target?.package==='packages/public-api'&&target.directory===root);
 const stateFile=path.join(config.stateDirectory,targetId+'.json'),stateBytes=held(stateFile,786432,true),state=JSON.parse(stateBytes),attempt=state.execution?.attempts.filter(v=>v.stepId==='build').at(-1);
 const sourceOwnerBytes=held(path.join(path.dirname(root),'source-owner.json'),24576,true);
 const manifest={sourceOwnerBase64:sourceOwnerBytes.toString('base64'),version:1,kind:'aglit-public-api-builder-artifacts-v1',sourceCommit,...(builder!==defaultPolicy.defaultBuilder?{builderSelector:builder}:{}),builder:nativeBuilder(builder),runId:state.execution?.run.id,buildAttemptId:attempt?.id,configFile,stateFile,configBase64:configBytes.toString('base64'),stateBase64:stateBytes.toString('base64'),closedAt:new Date().toISOString(),files:listArtifacts(),archive:{bytes:1,sha256:'0'.repeat(64)}};
 validate(manifest,schema.$defs.manifest);buildEvidence(manifest,root,builder);assertClosedSource();
 const dir=capsule(sourceCommit,manifest.runId,builder);need(!fs.existsSync(dir));directory(dir,true);exclusive(path.join(dir,'files.txt'),Buffer.from(manifest.files.map(f=>f.path).join('\n')+'\n'));
 cp.execFileSync('/usr/bin/tar',['--format=ustar','-czf',path.join(dir,'artifacts.tar.gz'),'-C',root,'-T',path.join(dir,'files.txt')],{env:{...process.env,COPYFILE_DISABLE:'1'},timeout:120000});fs.chmodSync(path.join(dir,'artifacts.tar.gz'),0o600);
 const archive=held(path.join(dir,'artifacts.tar.gz'),134217728,true);manifest.archive={bytes:archive.length,sha256:sha(archive)};validate(manifest,schema.$defs.manifest);unpack(archive,manifest);
 need(held(configFile,98304,true).equals(configBytes)&&held(stateFile,786432,true).equals(stateBytes)&&held(path.join(path.dirname(root),'source-owner.json'),24576,true).equals(sourceOwnerBytes));for(const f of manifest.files)need(sha(held(path.join(root,f.path),67108864))===f.sha256);assertClosedSource();
 exclusive(path.join(dir,'manifest.json'),Buffer.from(JSON.stringify(manifest)+'\n'));return manifest;
}
function readCapsule(source,runId,builder=defaultPolicy.defaultBuilder){const policy=builderPolicy(builder);need(root===policy.sourceRoot);nativeBuilder(builder);const dir=capsule(source,runId,builder);directory(dir);const bytes=held(path.join(dir,'manifest.json'),2097152,true),manifest=JSON.parse(bytes);validate(manifest,schema.$defs.manifest);need(manifest.sourceCommit===source&&manifest.runId===runId&&JSON.stringify(manifest.builder)===JSON.stringify(nativeBuilder(builder)));buildEvidence(manifest,root,builder);need(held(manifest.configFile,98304,true).equals(decoded(manifest.configBase64))&&held(manifest.stateFile,786432,true).equals(decoded(manifest.stateBase64)));const archive=held(path.join(dir,'artifacts.tar.gz'),134217728,true);need(archive.length===manifest.archive.bytes&&sha(archive)===manifest.archive.sha256);return{manifest,bytes,archive};}
function sshRead(mode,source,runId,builder=defaultPolicy.defaultBuilder){
 builder=builderSelector(builder);const policy=builderPolicy(builder);
 need(['manifest','archive'].includes(mode)&&commit.test(source)&&uuid.test(runId));
 const known=path.join(os.homedir(),'.ssh/known_hosts'),before=held(known,2097152),matches=cp.execFileSync('/usr/bin/ssh-keygen',['-F',policy.host,'-f',known],{encoding:'utf8'}).split('\n').filter(l=>l&&!l.startsWith('#')).map(l=>l.split(/\s+/)).filter(r=>r[1]==='ssh-ed25519');
 verifyHostKeys(matches,builder);
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'",command=[policy.node,policy.sourceRoot+'/scripts/deploy/public-api-artifact-handoff.cjs','--'+mode,'--source',source,'--run',runId,...(builder!==defaultPolicy.defaultBuilder?['--builder',builder]:[])].map(quote).join(' ');
 const bytes=cp.execFileSync('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+known,'-o','HostKeyAlias='+policy.host,'-o','CheckHostIP=no','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=10',policy.user+'@'+policy.host,command],{timeout:mode==='archive'?1800000:300000,maxBuffer:mode==='archive'?134217728:2097152});need(held(known,2097152).equals(before));return bytes;
}
function unpack(archive,manifest){
 need(archive.length===manifest.archive.bytes&&sha(archive)===manifest.archive.sha256);const tar=zlib.gunzipSync(archive,{maxOutputLength:277872640}),files=new Map(),expected=new Map(manifest.files.map(f=>[relative(f.path),f]));need(expected.size===manifest.files.length);let at=0,total=0;
 while(at+512<=tar.length){const h=tar.subarray(at,at+512);at+=512;if(h.every(v=>v===0)){need(tar.subarray(at).every(v=>v===0));break;}let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:h[i];const oct=(a,b)=>{const s=h.subarray(a,b).toString('ascii').replace(/\0.*$/s,'').trim();need(/^[0-7]+$/.test(s));return parseInt(s,8);};need(sum===oct(148,156)&&[0,48].includes(h[156])&&h.subarray(257,262).toString()==='ustar');const text=(a,b)=>h.subarray(a,b).toString('utf8').replace(/\0.*$/s,'');const name=relative([text(345,500),text(0,100)].filter(Boolean).join('/')),size=oct(124,136),f=expected.get(name);need(f&&!files.has(name)&&size===f.bytes&&at+size<=tar.length);const bytes=tar.subarray(at,at+size);need(sha(bytes)===f.sha256);total+=size;need(total<=268435456);files.set(name,bytes);at+=Math.ceil(size/512)*512;}
 need(files.size===expected.size&&required.every(p=>files.has(p))&&files.has(roots[1]+'/index.html'));return files;
}
async function importBuild({sourceCommit,builderRunId,targetId,builder=defaultPolicy.defaultBuilder}){
 builder=builderSelector(builder);const policy=builderPolicy(builder);
 need(commit.test(sourceCommit)&&uuid.test(builderRunId)&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId));
 need(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===sourceCommit&&path.isAbsolute(process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY||''));
 const stateDirectory=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY,state=JSON.parse(held(path.join(stateDirectory,targetId+'.json'),786432,true)),attempt=state.execution?.attempts.at(-1);
 need(state.package==='packages/public-api'&&state.sha===sourceCommit&&state.phase==='building'&&attempt?.stepId==='build'&&attempt.status==='running'&&attempt.executionKind==='artifact-import'&&attempt.runId===state.execution.run.id);
 need(await require('./verify-public-api-release-source.cjs').verifyReleaseSource(root)===sourceCommit);
 const bytes=sshRead('manifest',sourceCommit,builderRunId,builder),manifest=JSON.parse(bytes);validate(manifest,schema.$defs.manifest);need(manifest.sourceCommit===sourceCommit&&manifest.runId===builderRunId&&manifest.builder.host===policy.host&&manifest.builder.hardwareUuid===policy.hardwareUuid&&manifest.builder.uid===policy.uid);buildEvidence(manifest,root,builder);
 const archive=sshRead('archive',sourceCommit,builderRunId,builder),files=unpack(archive,manifest);need(sshRead('manifest',sourceCommit,builderRunId,builder).equals(bytes));
 // SSH transfer can outlive the original source/command observation.
 need(await require('./verify-public-api-release-source.cjs').verifyReleaseSource(root)===sourceCommit);
 const assertCurrentImport=()=>{const current=JSON.parse(held(path.join(stateDirectory,targetId+'.json'),786432,true)),active=current.execution?.attempts.at(-1);need(current.sha===sourceCommit&&current.phase==='building'&&current.execution.run.id===state.execution.run.id&&active?.id===attempt.id&&active.status==='running'&&active.executionKind==='artifact-import'&&git(['rev-parse','HEAD'])===sourceCommit,'Original import source or running attempt changed');};
 assertCurrentImport();
 const provenance={kind:'artifact-import',...(builder!==defaultPolicy.defaultBuilder?{builder}:{}),builderHost:policy.host,sourceCommit,builderRunId,builderAttemptId:manifest.buildAttemptId,manifestSha256:sha(bytes)};
 const receipt={version:1,kind:'aglit-public-api-artifact-import-v1',sourceCommit,localRunId:state.execution.run.id,localAttemptId:attempt.id,importedAt:new Date().toISOString(),manifestSha256:sha(bytes),provenance};validate(receipt,schema.$defs.importReceipt);
 const total=[...files.values()].reduce((n,b)=>n+b.length,archive.length);require('./pipeline-disk-budget.cjs').assertBuildCapacity({stateDirectory,artifactDirectory:stateDirectory,releasePipelineDirectory:root},{minimum:10000000000+total});
 const readers=()=>{const result=cp.spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',maxBuffer:32*1024*1024});need(result.status===0);let pid;for(const line of result.stdout.split('\n')){if(line[0]==='p')pid=Number(line.slice(1));if(line[0]==='n'&&roots.some(prefix=>line.slice(1).startsWith(path.join(root,prefix)+'/')))need(pid===process.pid,'Existing publication artifacts have a native reader');}};
 readers();
 await require('../../packages/public-api/infra/scripts/production-receipt.cjs').withArtifactImport(async()=>{
  assertCurrentImport();readers();for(const prefix of roots){const destination=path.join(root,prefix);parentCustody(destination);if(fs.existsSync(destination))need(fs.lstatSync(destination).isDirectory()&&!fs.lstatSync(destination).isSymbolicLink()&&fs.realpathSync(destination)===destination);}
  const dir=path.join(stateDirectory,'artifact-imports',attempt.id);need(!fs.existsSync(dir));directory(dir,true);exclusive(path.join(dir,'manifest.json'),bytes);exclusive(path.join(dir,'archive.tar.gz'),archive);
  const stage=path.join(dir,'staged');directory(stage,true);for(const [relativePath,data]of files){const p=path.join(stage,relativePath);fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});exclusive(p,data);}
  exclusive(path.join(dir,'intent.json'),Buffer.from(JSON.stringify({sourceCommit,localAttemptId:attempt.id,roots,manifestSha256:sha(bytes)})+'\n'));
  for(const prefix of roots){const destination=path.join(root,prefix),previous=path.join(dir,'previous',prefix);if(fs.existsSync(destination)){fs.mkdirSync(path.dirname(previous),{recursive:true,mode:0o700});fs.renameSync(destination,previous);}fs.mkdirSync(path.dirname(destination),{recursive:true});fs.renameSync(path.join(stage,prefix),destination);}
  exclusive(path.join(dir,'import.json'),Buffer.from(JSON.stringify(receipt)+'\n'));
 });
 console.log('[artifact-import] Imported verified original '+builder+' artifacts for '+sourceCommit+' from build run '+builderRunId+' attempt '+manifest.buildAttemptId);
 console.log(JSON.stringify({kind:'artifact-import',...provenance,localAttemptId:attempt.id}));return receipt;
}
function importedReceipt(stateDirectory,attemptId){need(uuid.test(attemptId));const file=path.join(stateDirectory,'artifact-imports',attemptId,'import.json'),bytes=held(file,16384,true),value=JSON.parse(bytes);validate(value,schema.$defs.importReceipt);need(value.provenance.builderHost===builderPolicy(value.provenance.builder).host,'Imported builder name/host differs');return{file,sha256:sha(bytes),value};}
async function main(args){
 const mode=args.shift();need(['--seal','--manifest','--archive','--import'].includes(mode));const options={};for(let i=0;i<args.length;i+=2){const k=args[i],v=args[i+1];need(['--config','--target','--source','--run','--builder'].includes(k)&&!Object.hasOwn(options,k)&&typeof v==='string'&&!v.startsWith('--'));options[k]=v;}
 const builder=builderSelector(options['--builder']);const keys=mode==='--seal'?['--config','--target','--source']:mode==='--import'?['--target','--source','--run']:['--source','--run'];if(options['--builder']!==undefined)keys.push('--builder');need(Object.keys(options).sort().join()===keys.sort().join()&&commit.test(options['--source']||'')&&(options['--run']===undefined||uuid.test(options['--run'])));
 if(mode==='--seal')process.stdout.write(JSON.stringify(sealBuild({configFile:options['--config'],targetId:options['--target'],sourceCommit:options['--source'],builder}))+'\n');
 else if(mode==='--import')await importBuild({sourceCommit:options['--source'],builderRunId:options['--run'],targetId:options['--target'],builder});
 else{const value=readCapsule(options['--source'],options['--run'],builder);process.stdout.write(mode==='--manifest'?value.bytes:value.archive);}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={builderSelector,builderPolicy,verifyHostKeys,validate,sealBuild,readCapsule,unpack,importBuild,importedReceipt,main};
