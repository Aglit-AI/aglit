'use strict';
// No CLI and no adoption of retained stages. Authority is an in-process token
// created by this fresh waiting publisher before its stage was allocated.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {assetNames,releaseAssetNames,parseReceipt,updater,fields}=require('./github-package-contract.cjs');
const schema=require('./package-publication-windows-retirement.schema.json');
const ownerSchema=require('./package-publication-owner.schema.json');
const ROOT=path.resolve(__dirname,'../..'),tokens=new WeakMap(),HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const OWN=['package-publication-windows-retirement.cjs','package-publication-windows-retirement.schema.json','package-publication-windows-retirement.ps1','README-package-publication-windows-retirement.md'];
const BOOTSTRAP=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$text=[Console]::In.ReadToEnd();if($text.Length-gt262144){exit 1};$v=$text|ConvertFrom-Json;if((@($v.PSObject.Properties.Name|Sort-Object)-join ',')-cne'request,source'-or$v.source-isnot[string]-or$v.request-isnot[string]-or$v.request.Length-gt65536){exit 1};$bytes=[Convert]::FromBase64String($v.source);if($bytes.Length-lt1-or$bytes.Length-gt131072-or[Convert]::ToBase64String($bytes)-cne$v.source){exit 1};$code=[Text.UTF8Encoding]::new($false,$true).GetString($bytes);[Console]::SetIn([IO.StringReader]::new($v.request));& ([ScriptBlock]::Create($code))`;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),json=v=>Buffer.from(JSON.stringify(v)+'\n');
const need=(v,code='publication-windows-retirement-unavailable')=>{if(!v)throw Error(code);};
function closed(v,keys){need(v&&typeof v==='object'&&!Array.isArray(v)&&same(Object.keys(v).sort(),[...keys].sort()));}
function canonical(file){need(typeof file==='string'&&file.length<=4096&&path.isAbsolute(file)&&path.normalize(file)===file&&!/[\x00-\x1f\x7f]/.test(file));files.canonical(file);return file;}
function git(args){return execFileSync('git',['-C',ROOT,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:4*1024**2,windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});}
function source(){const revision=git(['rev-parse','HEAD']).trim();need(COMMIT.test(revision)&&!git(['status','--porcelain','--untracked-files=normal']).trim(),'publication-windows-source-changed');return revision;}
function ownedSources(revision){const result={};for(const name of OWN){const p='scripts/deploy/'+name,b=fs.readFileSync(path.join(ROOT,p));need(b.equals(Buffer.from(git(['show',revision+':'+p]))),'publication-windows-source-changed');result[p]=files.hash(b);}return result;}
function native(request){
 need(process.platform==='win32'&&process.arch==='x64');
 const programPath=path.join(__dirname,OWN[2]),before=fs.lstatSync(programPath,{bigint:true});need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=131072n);
 const program=fs.readFileSync(programPath),after=fs.lstatSync(programPath,{bigint:true});need(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs&&program.length===Number(before.size));
 const expected=request.sourceFiles?.filter(row=>row?.path===programPath);need(expected?.length===1&&HEX.test(expected[0].sha256)&&files.hash(program)===expected[0].sha256,'publication-windows-source-changed');
 const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
 for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=canonical(process.env[key]);
 const r=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(BOOTSTRAP,'utf16le').toString('base64')],{input:JSON.stringify({source:program.toString('base64'),request:JSON.stringify({...request,requesterPid:process.pid,node:process.execPath})+'\n'}),env,cwd:ROOT,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:65536,stdio:['pipe','pipe','pipe']});
 if(r.error||r.signal||r.status!==0||r.stderr){const m=typeof r.stderr==='string'&&/^publication-windows-native-retirement-unavailable;phase=(admission|compilation|source-custody|process-census(?:-header|-rows|-self|-profile)?|restart-manager-observation|capture|completion|disposition)\r?\n$/.exec(r.stderr);throw Error(m?'publication-windows-'+m[1]+'-unavailable':'publication-windows-native-retirement-unavailable');}
 need(typeof r.stdout==='string'&&Buffer.byteLength(r.stdout)<=65536);
 const value=JSON.parse(r.stdout);need(value?.nativePid===r.pid&&value.nativeClosed===true);return value;
}
function publisherRole(options,purpose){
 need(['deploy','verify'].includes(purpose)&&process.cwd()===ROOT&&process.argv.length>=4&&fs.realpathSync(path.resolve(process.argv[1]))===path.join(__dirname,'github-package-release.cjs')&&process.argv[2]===options.packageName,'publication-windows-publisher-role-required');
 const args=process.argv.slice(3),v={};need(args.length%2===0);for(let n=0;n<args.length;n+=2){need(['--platform','--release-dir','--source','--version','--mode','--windows-signing-policy','--channel','--resume-authority','--resume-release-id'].includes(args[n])&&!Object.hasOwn(v,args[n]));v[args[n]]=args[n+1];}
 need(v['--mode']===purpose&&v['--platform']==='win'&&v['--release-dir']===options.directory&&v['--source']===options.source&&v['--version']===options.version);
 const channel=v['--channel']??'stable',signingPolicy=v['--windows-signing-policy']??'signed';need(['canary','stable'].includes(channel)&&['signed','unsigned-user-accepted'].includes(signingPolicy));
 if(Object.hasOwn(v,'--resume-authority')||Object.hasOwn(v,'--resume-release-id'))need(purpose==='deploy'&&options.packageName==='desktop-app'&&channel==='canary'&&path.isAbsolute(v['--resume-authority']??'')&&/^[1-9][0-9]{0,15}$/.test(v['--resume-release-id']??'')&&Number.isSafeInteger(Number(v['--resume-release-id'])),'publication-windows-resume-role-required');
 return Object.freeze({purpose,packageName:options.packageName,source:options.source,version:options.version,channel,signingPolicy});
}
function prepare(options,readonly){
 closed(options,['sourceRoot','directory','packageName','platform','version','source']);
 need(process.platform==='win32'&&process.arch==='x64'&&options.platform==='win'&&options.sourceRoot===ROOT&&COMMIT.test(options.source));
 canonical(options.sourceRoot);canonical(options.directory);need(fs.realpathSync(options.sourceRoot)===options.sourceRoot&&fs.realpathSync(options.directory)===options.directory);
 const names=assetNames(options.version,'win',options.packageName),revision=source(),owned=ownedSources(revision),role=publisherRole(options,readonly?'verify':'deploy');
 const probe=native({mode:'preflight',role,sourceRoot:ROOT,workspace:null,output:null,evidence:null,stageId:null,expected:null,assets:names.map(name=>({name,size:fs.statSync(path.join(options.directory,name)).size,sha256:null})),originalDirectory:options.directory,operationSha256:null,completion:null,oldOccurrences:[],evidenceFiles:[],sourceFiles:Object.entries(owned).map(([p,sha256])=>({path:path.join(ROOT,p),sha256}))});
 need(fields(probe.profile,schema.$defs.profile));
 if(readonly)return Object.freeze({kind:'aglit-windows-publication-readonly-readiness-v1',ready:true,publicationAuthority:false});
 const token=Object.freeze({});tokens.set(token,{options:Object.freeze({...options}),role,revision,owned,profile:probe.profile,nonce:crypto.randomBytes(32).toString('hex'),createdAt:Date.now(),stage:null,used:false});return token;
}
function preflight(options){return prepare(options,false);}
function readonlyPreflight(options){return prepare(options,true);}
function tokenState(token){const s=tokens.get(token);need(s&&!s.used,'publication-windows-original-token-required');need(source()===s.revision&&same(ownedSources(s.revision),s.owned)&&same(publisherRole(s.options,'deploy'),s.role),'publication-windows-source-changed');return s;}
function stagePaths(record,evidence){
 need(record?.kind==='aglit-package-publication-stage-v1'&&record.version===1&&UUID.test(record.id)&&record.platform==='win'&&record.sourceRoot===ROOT);
 const workspace=require('./pipeline-storage-paths.cjs').publicationWorkspace(record.packageName,record.platform,record.id),output=path.join(workspace,'artifacts'),capsule=path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','.package-publication-staging',record.id);
 need(record.workspace===workspace&&record.output===output&&evidence===path.join(capsule,'operation.json'));
 for(const p of [workspace,output,capsule])canonical(p);return{workspace,output,capsule,evidence};
}
function matches(record,s){need(record.sourceRevision===s.revision&&record.packageName===s.options.packageName&&record.requestedSource===s.options.source&&record.releaseVersion===s.options.version&&record.originalDirectory===s.options.directory&&record.owner?.pid===process.pid&&record.owner.parentPid===process.ppid);for(const [p,sha]of Object.entries(s.owned))need(record.tooling?.[path.basename(p)]===sha);}
function capture(token,record,evidence){
 const s=tokenState(token);need(s.stage===null&&record.state==='staging'&&Array.isArray(record.nativeChildren)&&record.nativeChildren.length===0&&!Object.hasOwn(record,'windowsRetirement'));matches(record,s);
 const p=stagePaths(record,evidence),op=files.read(evidence);need(op&&same(JSON.parse(op.bytes),record));
 const r=native({mode:'capture',role:s.role,sourceRoot:ROOT,workspace:p.workspace,output:p.output,evidence,stageId:record.id,expected:s.profile,assets:[],originalDirectory:s.options.directory,operationSha256:op.sha256,completion:null,oldOccurrences:[],evidenceFiles:[],sourceFiles:Object.entries(s.owned).map(([q,sha256])=>({path:path.join(ROOT,q),sha256}))});
 const binding={kind:schema.properties.kind.const,policy:schema.properties.policy.const,stageId:record.id,sourceRevision:s.revision,nonce:s.nonce,profile:r.profile};need(fields(binding,schema));
 s.stage=Object.freeze({id:record.id,evidence,binding:JSON.stringify(binding)});return Object.freeze(binding);
}
function heldJson(file){const r=files.read(file);need(r);return{...r,value:JSON.parse(r.bytes)};}
function complete(token,record,expectedOperation,published){
 const s=tokenState(token);need(s.stage?.id===record.id&&s.stage.binding===JSON.stringify(record.windowsRetirement));matches(record,s);
 need(record.state==='published'&&published?.published===true&&same(record.publication,published)&&HEX.test(published.publicSnapshotSha256)&&published.package===record.packageName&&published.platform==='win'&&published.sourceCommit===record.requestedSource&&published.version===record.releaseVersion);
 const p=stagePaths(record,s.stage.evidence);files.unchanged(p.evidence,expectedOperation);need(same(JSON.parse(expectedOperation.bytes),record));
 need(Array.isArray(record.nativeChildren)&&record.nativeChildren.length>0&&record.nativeChildren.length<=32&&record.nativeChildren.every(r=>Number.isSafeInteger(r.pid)&&r.pid>1&&r.status===0&&r.error===false&&r.signal===null&&r.isolatedProcessGroup===false&&r.groupAbsent===false));
 const proofs=[];const evidenceJson=leaf=>{const file=path.join(p.workspace,leaf),proof=heldJson(file);proofs.push({file,proof});return proof;};
 const input=evidenceJson('publication-input.json'),i=require('./github-package-release.cjs').parsePublicationInput(input.value);
 need(i.kind==='aglit-native-package-publication-v1'&&i.operationId===record.id&&i.sourceRoot===ROOT&&i.directory===p.output&&i.package===record.packageName&&i.platform==='win'&&i.source===record.requestedSource&&i.version===record.releaseVersion&&i.channel===s.role.channel&&i.stageEvidence===p.evidence);
 const receipt=parseReceipt(i.receipt);need(files.hash(json(receipt))===i.receiptSha256&&receipt.package===i.package&&receipt.platform==='win'&&receipt.sourceCommit===i.source&&receipt.version===i.version&&(receipt.windowsSigningPolicy??'signed')===s.role.signingPolicy);
 const repository='Aglit-AI/'+i.package+'-release'+(i.channel==='canary'?'-canary':'');need(published.repository===repository&&published.url==='https://github.com/'+repository+'/releases/tag/v'+i.version);
 const authority=evidenceJson('publication-authority.json'),a=authority.value;closed(a,ownerSchema.required);closed(a.owner,['pid','birth']);
 const binding={packageName:i.package,channel:i.channel,platform:i.platform,source:i.source,version:i.version,receiptSha256:i.receiptSha256,operationId:i.operationId};
 closed(a.binding,Object.keys(binding));need(a.kind===ownerSchema.properties.kind.const&&HEX.test(a.ownerNonce)&&Number.isSafeInteger(a.createdAt)&&a.createdAt>=s.createdAt&&a.createdAt<=Date.now());canonical(a.configPath);
 need(a.input===path.join(p.workspace,'publication-input.json')&&a.inputSha256===input.sha256&&same(a.binding,binding)&&Number.isSafeInteger(a.owner?.pid)&&a.owner.pid>1&&typeof a.owner.birth==='string'&&a.owner.birth.length<=96&&Number.isFinite(Date.parse(a.owner.birth))&&record.nativeChildren.at(-1).pid===a.owner.pid);
 const pending={...record,state:'publication-pending',nativeChildren:record.nativeChildren.slice(0,-1)};delete pending.publication;delete pending.publishedAt;need(HEX.test(i.stageEvidenceSha256)&&files.hash(json(pending))===i.stageEvidenceSha256,'publication-windows-input-custody-changed');
 const verification=evidenceJson('publication-verification-result.json'),writer=evidenceJson('publication-writer-result.json');
 closed(verification.value,['kind','binding','receiptSha256']);closed(writer.value,['kind','binding','publicSnapshotSha256']);
 need(verification.value.kind==='aglit-native-package-publication-verification-v1'&&same(verification.value.binding,binding)&&verification.value.receiptSha256===i.receiptSha256&&writer.value.kind==='aglit-native-package-publication-result-v1'&&same(writer.value.binding,binding)&&writer.value.publicSnapshotSha256===published.publicSnapshotSha256);
 const oldOccurrences=[{pid:a.owner.pid,birth:a.owner.birth}];
 for(const name of ['publication-verification-child.json','publication-child.json']){const q=evidenceJson(name).value;closed(q,ownerSchema.$defs.child.required);need(q.kind==='aglit-native-package-publication-child-v1'&&q.ownerPid===a.owner.pid&&q.platform==='win32'&&q.group===null);for(const [pid,birth]of [[q.nativeOwnerPid,q.nativeOwnerBirth],[q.writerPid,q.writerBirth]]){need(Number.isSafeInteger(pid)&&pid>1&&typeof birth==='string'&&birth.length<=96&&Number.isFinite(Date.parse(birth)));oldOccurrences.push({pid,birth});}}
 const names=releaseAssetNames(i.version,'win',i.package);need(same(record.assets?.map(r=>r.name),names)&&record.assets.length===5&&Array.isArray(record.outputFiles)&&record.outputFiles.length===5);
 need(same(record.originalAssets,receipt.assets.map(({name,size,sha256})=>({name,size,sha256})))&&same(record.assets.slice(0,3),record.originalAssets));
 const receiptFile=heldJson(path.join(p.output,'github-release-win.json'));need(receiptFile.bytes.equals(json(receipt)));
 const update=files.read(path.join(p.output,'latest.yml'));need(update?.bytes.equals(Buffer.from(updater(receipt))));
 const stamp=x=>[x.dev,x.ino,x.mode,x.uid,x.gid,x.nlink,x.size,x.birthtimeNs,x.mtimeNs,x.ctimeNs].map(String);
 for(const [n,r]of record.assets.entries()){closed(r,['name','size','sha256']);need(r.name===names[n]&&Number.isSafeInteger(r.size)&&r.size>0&&r.size<=2*1024**3&&HEX.test(r.sha256)&&same(record.outputFiles[n],{...r,identity:stamp(fs.lstatSync(path.join(p.output,r.name),{bigint:true}))}));}
 for(const key of ['delete-intent.json','deletion.jsonl','completion.json'])need(!fs.existsSync(path.join(p.capsule,key)));
 // An explicit attempt consumes its token. A partial/unknown cleanup cannot be
 // turned into an automatic second publication or a legacy cleanup replay.
 s.used=true;
 const completion={kind:'aglit-package-publication-stage-complete-v1',id:record.id,policy:schema.properties.policy.const,policySourceRevision:s.revision,operationSha256:expectedOperation.sha256,publicationSha256:files.hash(json(published)),publicSnapshotSha256:published.publicSnapshotSha256,deletedNames:names,logicalBytesUnlinked:record.assets.reduce((n,r)=>n+r.size,0),uniqueReclaimedBytes:null,originalBuildRetained:true,nativeStageReferenceClosureVerified:true,ownedNativeCommandGroupsClosed:true,nativeDescendantClosureVerified:false};
 for(const {file,proof}of proofs)files.unchanged(file,proof);
 const result=native({mode:'complete',role:s.role,sourceRoot:ROOT,workspace:p.workspace,output:p.output,evidence:p.evidence,stageId:record.id,expected:record.windowsRetirement.profile,assets:record.assets.map((row,n)=>({...row,ino:record.outputFiles[n].identity[1],birthNs:record.outputFiles[n].identity[7]})),originalDirectory:s.options.directory,operationSha256:expectedOperation.sha256,completion,oldOccurrences,evidenceFiles:proofs.map(({file,proof})=>({path:file,sha256:proof.sha256})),sourceFiles:Object.entries(record.tooling).map(([name,sha256])=>({path:path.join(__dirname,name),sha256}))});
 for(const {file,proof}of proofs)files.unchanged(file,proof);
 need(result.removed===true&&HEX.test(result.completionSha256));const saved=files.read(path.join(p.capsule,'completion.json'));need(saved?.sha256===result.completionSha256);
 return Object.freeze({disposition:'removed',reason:'published-owned-windows-stage-closed',completionSha256:result.completionSha256});
}
async function completeFailure(token,record,expectedOperation){
 return require('./retire-closed-windows-package-publication.cjs').fresh(token,record,expectedOperation);
}
function consumeFailure(token,record,expectedOperation){
 const s=tokenState(token);need(s.stage?.id===record.id&&s.stage.binding===JSON.stringify(record.windowsRetirement));matches(record,s);
 need(record.state==='attention');const p=stagePaths(record,s.stage.evidence);files.unchanged(p.evidence,expectedOperation);need(same(JSON.parse(expectedOperation.bytes),record));
 // A failed attempt consumes the same live token; native current-use and kernel
 // disposition checks remain mandatory even when no child row was recorded.
 s.used=true;return {sid:s.profile.ownerSid,hardwareUuid:s.profile.hardwareUuid};
}
module.exports={preflight,readonlyPreflight,capture,complete,completeFailure,consumeFailure};
