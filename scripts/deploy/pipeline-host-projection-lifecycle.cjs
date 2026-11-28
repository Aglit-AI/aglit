'use strict';
// Future projection provenance and finite reader scopes. No deletion authority.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {ChildProcess,spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const schema=require('./pipeline-host-projection-lifecycle.schema.json');
const {legacyPath,desktopPath}=require('./store-controller-toolchain.cjs');
const {need,hash}=files,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const owners=new WeakMap();
const retirementLanes=new WeakMap();
const consumers={lane:'pipeline-build-lane.cjs',bootstrap:'prepare-mini-computer-cli.cjs'};
const consumerHash=role=>{need(Object.hasOwn(consumers,role),'Original projection reader consumer required');return hash(fs.readFileSync(path.join(__dirname,consumers[role])));};
function validate(v,r=schema){
 if(r.$ref)return validate(v,schema.$defs[r.$ref.split('/').pop()]);
 if(r.anyOf){for(const rule of r.anyOf)try{return validate(v,rule);}catch{}throw Error('Original native projection owner schema differs');}
 if(r.type==='object'){need(v&&typeof v==='object'&&!Array.isArray(v),'Projection record object required');need(r.required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>Object.hasOwn(r.properties,k)),'Closed projection record required');for(const k of Object.keys(v))validate(v[k],r.properties[k]);}
 if(r.type==='array'){need(Array.isArray(v)&&v.length<=(r.maxItems??Infinity)&&v.length>=(r.minItems??0),'Bounded projection records required');for(const item of v)validate(item,r.items);}
 if(r.type==='string')need(typeof v==='string'&&v.length<=r.maxLength&&(!r.pattern||new RegExp(r.pattern).test(v)),'Projection string differs');
 if(r.type==='integer')need(Number.isSafeInteger(v)&&v>=r.minimum,'Projection integer differs');
 if(r.type==='boolean')need(typeof v==='boolean','Projection boolean differs');
 if(r.const!==undefined)need(v===r.const,'Projection record protocol differs');
 if(r.enum)need(r.enum.includes(v),'Projection record enum differs');
 return v;
}
function nativeOwner(){
 if(process.platform==='darwin')return require('./package-output-lifecycle.cjs').occurrence(process.pid);
 need(process.platform==='win32','Original native projection owner required');
 return require('./pipeline-resource-windows-occurrence.cjs').identity(process.pid);
}
function directoryIdentity(directory){files.directory(directory,true);const s=fs.lstatSync(directory,{bigint:true});return ['dev','ino','uid','gid','mode','birthtimeNs'].map(k=>String(s[k]));}
function privateDirectory(directory){if(!fs.existsSync(directory))files.exclusiveDirectory(directory);files.directory(directory,true);}
function location(sourceRoot,projectionRoot){
 files.directory(sourceRoot);files.directory(projectionRoot);
 need(path.basename(path.dirname(projectionRoot))==='.pipeline-host-projects'||path.basename(path.dirname(projectionRoot))==='h','Original projection pool required');
 need(path.dirname(path.dirname(projectionRoot))===path.join(sourceRoot,'node_modules')&&/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(path.basename(projectionRoot)),'Exact projection source required');
 return path.join(path.dirname(sourceRoot),'host-projection-lifecycle',path.basename(projectionRoot));
}
function ownerRecord(sourceRoot,projectionRoot){
 const capsule=location(sourceRoot,projectionRoot),original=files.read(path.join(capsule,'projection.json'));
 if(!original)return null;const value=validate(JSON.parse(original.bytes));
 need(value.sourceRoot===sourceRoot&&value.projectionRoot===projectionRoot&&equal(value.projectionIdentity,directoryIdentity(projectionRoot)),'Original projection identity changed');
 const inputs=files.read(path.join(projectionRoot,'.inputs.json'));
 need(inputs&&inputs.sha256===value.inputsSha256&&path.basename(projectionRoot)===inputs.sha256.slice(0,path.basename(projectionRoot).length),'Original projection input receipt changed');
 const input=JSON.parse(inputs.bytes);
 need(input.protocol===value.protocol&&equal(input.files,value.inputs),'Original projection input list changed');
 need(value.projectionIdentity.length===6&&value.inputs.length>=4&&value.inputs.every(row=>row.length===2&&typeof row[0]==='string'&&!path.isAbsolute(row[0])&&!row[0].split('/').some(p=>!p||p==='.'||p==='..')&&/^[a-f0-9]{64}$/.test(row[1])),'Complete original projection inputs required');
 need(value.helperSha256===hash(fs.readFileSync(__filename))&&value.schemaSha256===hash(fs.readFileSync(path.join(__dirname,'pipeline-host-projection-lifecycle.schema.json'))),'Unreviewed projection lifecycle helper preserved');
 return {capsule,original,value};
}
function register({sourceRoot,projectionRoot,revision,lane}){
 const capsule=location(sourceRoot,projectionRoot),laneOwner=files.read(path.join(lane,'.build-lock','owner.json'));
 need(laneOwner,'Original projection lane owner required');const producer=JSON.parse(laneOwner.bytes);
 need(Object.keys(producer).sort().join(',')==='jobId,pid,source'&&producer.pid===process.pid&&producer.source===revision&&typeof producer.jobId==='string','Original projection producer differs');
 const inputs=files.read(path.join(projectionRoot,'.inputs.json'));need(inputs,'Original projection inputs required');const input=JSON.parse(inputs.bytes);
 privateDirectory(path.dirname(capsule));files.exclusiveDirectory(capsule);
 const value=validate({kind:'aglit-host-projection-lifecycle-v1',version:1,sourceRoot,projectionRoot,projectionIdentity:directoryIdentity(projectionRoot),revision,lane,jobId:producer.jobId,producer:nativeOwner(),laneOwnerSha256:laneOwner.sha256,inputsSha256:inputs.sha256,protocol:input.protocol,inputs:input.files,helperSha256:hash(fs.readFileSync(__filename)),schemaSha256:hash(fs.readFileSync(path.join(__dirname,'pipeline-host-projection-lifecycle.schema.json'))),createdAt:Date.now()});
 files.unchanged(path.join(lane,'.build-lock','owner.json'),laneOwner);files.unchanged(path.join(projectionRoot,'.inputs.json'),inputs);
 files.exclusive(path.join(capsule,'projection.json'),JSON.stringify(value)+'\n');privateDirectory(path.join(capsule,'readers'));
 return ownerRecord(sourceRoot,projectionRoot);
}
function createProjection({sourceRoot,projectionRoot,revision,lane,inputs}){
 // This operation owns exclusive creation. There is no API to register an
 // existing historical directory using a fresh job's custody.
 files.directory(sourceRoot);files.directory(path.dirname(projectionRoot));
 need(require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,sourceRoot,revision),'Original projection source/lane binding required');
 need(path.dirname(path.dirname(projectionRoot))===path.join(sourceRoot,'node_modules')&&['.pipeline-host-projects','h'].includes(path.basename(path.dirname(projectionRoot)))&&Buffer.isBuffer(inputs),'Exact future projection allocation required');
 const input=JSON.parse(inputs),name=path.basename(projectionRoot);
 need(/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(name)&&name===hash(inputs).slice(0,name.length)&&schema.properties.protocol.enum.includes(input.protocol),'Exact future projection input identity required');
 const owner=files.read(path.join(lane,'.build-lock','owner.json'));need(owner,'Original projection lane owner required');const producer=JSON.parse(owner.bytes);
 need(producer.pid===process.pid&&producer.source===revision,'Original allocating projection owner required');
 files.exclusiveDirectory(projectionRoot);files.exclusive(path.join(projectionRoot,'.inputs.json'),inputs);
 const original=register({sourceRoot,projectionRoot,revision,lane}),token=Object.freeze({});
 owners.set(token,{original,selected:false,writer:null,acknowledged:null,retired:false});return token;
}
function owned(token){const state=owners.get(token);need(state&&!state.retired&&equal(nativeOwner(),state.original.value.producer),'Original live projection creator required');const current=ownerRecord(state.original.value.sourceRoot,state.original.value.projectionRoot);need(current&&current.original.sha256===state.original.original.sha256,'Original created projection changed');return state;}
function withAdmission(original,callback){
 const lock=path.join(original.capsule,'.reader-admission-lock');files.exclusiveDirectory(lock);
 const owner=nativeOwner();files.exclusive(path.join(lock,'owner.json'),JSON.stringify({owner,projectionSha256:original.original.sha256})+'\n');const held=files.read(path.join(lock,'owner.json'));
 const release=()=>{need(equal(nativeOwner(),owner),'Original projection admission owner changed');files.unchanged(path.join(lock,'owner.json'),held);need(fs.readdirSync(lock).join(',')==='owner.json','Unknown admission lock member');fs.unlinkSync(path.join(lock,'owner.json'));fs.rmdirSync(lock);};
 try{const value=callback();if(value&&typeof value.then==='function')return value.finally(release);release();return value;}catch(error){release();throw error;}
}
function markSelected(token){const state=owned(token);state.selected=true;}
async function runOwned(token,command,args,options){
 const state=owned(token);need(process.platform==='win32'&&!state.writer&&!state.selected&&typeof options.run==='function','One original Windows dependency writer required');
 const payload=path.join(state.original.value.projectionRoot,'node_modules'),writer=path.join(state.original.capsule,'original-writer');
 files.exclusiveDirectory(payload);files.exclusiveDirectory(writer);state.writer={state:'pending'};
 const result=await require('./pipeline-host-projection-native.cjs').invoke(state.original,'run',{...options,command,args});
 need(result.jobEmptyVerified===true&&result.assignedBeforeResume===true&&result.forcedHelpers===false&&['natural','command-failure'].includes(result.reason),'Original native writer closure unconfirmed');
 const receipt=files.read(path.join(state.original.capsule,'original-writer','complete.json'));need(receipt,'Original writer completion receipt required');
 const completed=JSON.parse(receipt.bytes),keys='assignedBeforeResume,childSha256,exitCode,forcedHelpers,jobEmptyVerified,kind,owner,payloadSealSha256,projectionIdentity,projectionSecuritySha256,projectionSha256,reason,sourceFiles';
 need(Object.keys(completed).sort().join(',')===keys&&completed.kind==='aglit-host-projection-owned-writer-v1'&&completed.exitCode===result.exitCode&&completed.reason===result.reason&&completed.projectionSha256===state.original.original.sha256,'Original writer completion differs');
 state.writer={state:'closed',exitCode:result.exitCode,reason:result.reason,sealed:result.payloadSealed===true,receipt};
 const stdout=Buffer.from(result.stdout,'base64').toString('utf8'),stderr=Buffer.from(result.stderr,'base64').toString('utf8');options.log?.(stdout+stderr);
 if(result.exitCode!==0)throw Error('Original Host dependency installation failed ('+result.exitCode+'); closed writer retained');
}
function acknowledgeFailed(token,job){const state=owned(token);need(job?.id===state.original.value.jobId&&job.sha===state.original.value.revision&&job.action==='build'&&job.deploymentTarget==='host-controller'&&job.state==='failed'&&Number.isSafeInteger(job.updatedAt),'Original authenticated failed completion required');state.acknowledged={id:job.id,sha:job.sha,updatedAt:job.updatedAt};}
function emptyInputs(value){
 if(!value||Object.keys(value).sort().join(',')!=='complete,jobs,kind,namespaceRevision,references,version'||value.kind!=='aglit-pipeline-retention-inputs-v1'||value.version!==1||value.complete!==true||!Array.isArray(value.jobs)||!Array.isArray(value.references)||value.jobs.length||value.references.length)return false;
 return value.namespaceRevision===hash(JSON.stringify({kind:value.kind,version:1,complete:true,jobs:[],references:[]}));
}
async function withRetirementLane(original,callback){
 const lock=path.join(original.value.lane,'.build-lock');
 try{files.exclusiveDirectory(lock);}catch(error){if(error.code==='EEXIST')return {disposition:'preserved',reason:'lane-owned-or-uncertain'};throw error;}
 const owner=nativeOwner(),file=path.join(lock,'owner.json');files.exclusive(file,JSON.stringify({jobId:original.value.jobId,source:original.value.revision,pid:process.pid})+'\n');const held=files.read(file),token=Object.freeze({});retirementLanes.set(token,{lock,file,held,owner});
 try{return await callback(token);}finally{need(equal(nativeOwner(),owner),'Original retirement lane owner changed');files.unchanged(file,held);need(fs.readdirSync(lock).join(',')==='owner.json','Unknown retirement lane member');fs.unlinkSync(file);fs.rmdirSync(lock);retirementLanes.delete(token);}
}
async function retireOwned(token,readInputs){
 const state=owned(token);if(process.platform!=='win32'||state.selected||!state.acknowledged||state.writer?.state!=='closed'||state.writer.reason!=='command-failure'||!state.writer.sealed)return {disposition:'preserved',reason:'original-failed-unselected-sealed-owner-required'};
 need(typeof readInputs==='function','Original readonly consumer authority required');
 if(!emptyInputs(await readInputs()))return {disposition:'preserved',reason:'current-queued-or-unknown-inputs'};
 return withRetirementLane(state.original,laneToken=>withAdmission(state.original,async()=>{
  const local=plan(state.original.value.sourceRoot,state.original.value.projectionRoot,laneToken);if(local.disposition!=='closed-recorded-readers')return {disposition:'preserved',reason:'selected-pending-or-open-reader',plan:local};
  if(!emptyInputs(await readInputs()))return {disposition:'preserved',reason:'consumer-authority-changed'};
  owned(token);const writerFile=path.join(state.original.capsule,'original-writer','complete.json');
  try{files.unchanged(writerFile,state.writer.receipt);}catch{return {disposition:'preserved',reason:'original-writer-receipt-changed'};}const writer=state.writer.receipt;
  const file=path.join(state.original.capsule,'retirement-intent.json');
  files.exclusive(file,JSON.stringify({kind:'aglit-host-projection-retirement-intent-v1',projectionSha256:state.original.original.sha256,owner:nativeOwner(),writerSha256:writer.sha256,completion:state.acknowledged,createdAt:Date.now()})+'\n');
  const result=await require('./pipeline-host-projection-native.cjs').invoke(state.original,'retire',{intentSha256:files.read(file).sha256});
  need(result.disposition==='retired'&&result.jobEmptyVerified===true&&result.assignedBeforeResume===true&&result.kernelDispositionVerified===true&&!fs.existsSync(path.join(state.original.value.projectionRoot,'node_modules')),'Original kernel retirement unconfirmed');state.retired=true;return result;
 }));
}
function beginReader(sourceRoot,projectionRoot,role){
 need(['lane','bootstrap'].includes(role),'Closed projection reader role required');
 const original=ownerRecord(sourceRoot,projectionRoot);if(!original)return null; // Never adopt historical allocations.
 return withAdmission(original,()=>beginHeldReader(original,sourceRoot,projectionRoot,role));
}
function beginHeldReader(original,sourceRoot,projectionRoot,role){
 const readers=path.join(original.capsule,'readers');files.directory(readers,true);
 const id=crypto.randomUUID(),directory=path.join(readers,id);files.exclusiveDirectory(directory);
 const owner=nativeOwner(),admission=validate({kind:'aglit-host-projection-reader-v1',version:1,id,role,consumerSha256:consumerHash(role),projectionSha256:original.original.sha256,owner,openedAt:Date.now()},schema.$defs.reader);
 files.exclusive(path.join(directory,'reader.json'),JSON.stringify(admission)+'\n');const held=files.read(path.join(directory,'reader.json'));
 let closed=false,uncertain=false;const commands=new Set();
 const assert=()=>{need(!closed&&equal(nativeOwner(),owner)&&consumerHash(role)===admission.consumerSha256,'Original projection reader changed');files.unchanged(path.join(directory,'reader.json'),held);files.unchanged(path.join(original.capsule,'projection.json'),original.original);ownerRecord(sourceRoot,projectionRoot);};
 function command(){assert();const commandId=crypto.randomUUID(),intent=path.join(directory,commandId+'.pending.json');files.exclusive(intent,JSON.stringify({kind:'aglit-host-projection-command-v1',version:1,id:commandId,reader:id,startedAt:Date.now()})+'\n');commands.add(commandId);return commandId;}
 function joined(commandId,pid,status,signal,error){
  try{assert();need(commands.has(commandId)&&Number.isSafeInteger(pid)&&pid>0&&Number.isInteger(status)&&signal===null&&!error,'Original projection command join unconfirmed');files.exclusive(path.join(directory,commandId+'.closed.json'),JSON.stringify({kind:'aglit-host-projection-command-close-v1',version:1,id:commandId,reader:id,pid,status,signal,originalChildJoined:true,nativeDescendantClosureVerified:false,closedAt:Date.now()})+'\n');commands.delete(commandId);}catch{uncertain=true;}
 }
 return {
  observe(child){try{need(child instanceof ChildProcess,'Original ChildProcess required');const token=command();child.once('error',()=>{uncertain=true;});child.once('close',(status,signal)=>joined(token,child.pid,status,signal,false));}catch(error){uncertain=true;throw error;}},
  execFileSync(executable,args,options={}){
   const token=command(),result=spawnSync(executable,args,options);joined(token,result.pid,result.status,result.signal,result.error);
   if(result.error)throw result.error;if(result.status!==0||result.signal)throw Error('Original bootstrap command failed; projection reader preserved');return result.stdout;
  },
  close(){assert();need(!uncertain&&commands.size===0,'Projection reader has unconfirmed native commands');files.exclusive(path.join(directory,'closed.json'),JSON.stringify({kind:'aglit-host-projection-reader-close-v1',version:1,id,readerSha256:held.sha256,projectionSha256:original.original.sha256,owner,closedAt:Date.now(),finiteCommandsJoined:true,nativeDescendantClosureVerified:false})+'\n');closed=true;},
 };
}
function plan(sourceRoot,projectionRoot,laneToken){
 // A candidate plan is not authority to unlink. No liveness-by-PID inference.
 const protectedBy=[],original=ownerRecord(sourceRoot,projectionRoot);
 if(!original)return {disposition:'protected',protectedBy:['historical-projection-without-lifecycle'],retirementAuthorized:false};
 const {value,capsule}=original;
 for(const packagePath of [legacyPath,desktopPath]){
  const selected=path.join(sourceRoot,packagePath,'node_modules');let selectionPresent=false;
  try{const s=fs.lstatSync(selected);selectionPresent=true;if(!s.isSymbolicLink())protectedBy.push('unknown-selection');else if(fs.realpathSync(selected)===path.join(projectionRoot,'node_modules'))protectedBy.push('selected');}catch(error){if(selectionPresent||error.code!=='ENOENT')protectedBy.push('unknown-selection');}
 }
 for(const [file,reason]of [[path.join(value.lane,'.build-lock'),'lane-owned-or-uncertain'],[path.join(path.dirname(sourceRoot),'dependencies-pending-capacity.json'),'pending-install']])try{fs.lstatSync(file);const admitted=retirementLanes.get(laneToken);if(admitted&&file===admitted.lock&&equal(nativeOwner(),admitted.owner))files.unchanged(admitted.file,admitted.held);else protectedBy.push(reason);}catch(error){if(error.code!=='ENOENT')throw error;}
 const directory=path.join(capsule,'readers'),rows=fs.readdirSync(directory);need(rows.length<=4096,'Projection reader inventory bound reached');
 for(const id of rows){need(UUID.test(id),'Unknown projection reader preserved');const root=path.join(directory,id);files.directory(root,true);const reader=files.read(path.join(root,'reader.json')),terminal=files.read(path.join(root,'closed.json'));if(!reader||!terminal){protectedBy.push('reader-open-or-uncertain');continue;}
  const r=validate(JSON.parse(reader.bytes),schema.$defs.reader),t=validate(JSON.parse(terminal.bytes),schema.$defs.readerClose);need(r.id===id&&r.consumerSha256===consumerHash(r.role)&&r.projectionSha256===original.original.sha256&&t.id===id&&t.readerSha256===reader.sha256&&t.projectionSha256===r.projectionSha256&&equal(t.owner,r.owner)&&t.closedAt>=r.openedAt,'Projection reader terminal differs');
  const members=fs.readdirSync(root);need(members.length<=4096,'Projection command inventory bound reached');
  for(const name of members){if(['reader.json','closed.json'].includes(name))continue;need(/^[a-f0-9-]{36}\.(?:pending|closed)\.json$/.test(name),'Unknown projection command preserved');const commandId=name.replace(/\.(?:pending|closed)\.json$/,'');need(UUID.test(commandId),'Original projection command identity required');const p=files.read(path.join(root,commandId+'.pending.json')),c=files.read(path.join(root,commandId+'.closed.json'));need(p&&c,'Unclosed projection command preserved');const a=validate(JSON.parse(p.bytes),schema.$defs.command),b=validate(JSON.parse(c.bytes),schema.$defs.commandClose);need(a.id===commandId&&a.reader===id&&b.id===commandId&&b.reader===id&&b.closedAt>=a.startedAt&&b.closedAt<=t.closedAt,'Original projection child close differs');}
 }
 files.unchanged(path.join(capsule,'projection.json'),original.original);
 return {disposition:protectedBy.length?'protected':'closed-recorded-readers',protectedBy:[...new Set(protectedBy)],projectionSha256:original.original.sha256,retirementAuthorized:false,remainingChecks:['complete-current-and-queued-consumer-projection','fresh-native-process-and-open-file-census','original-owner-retirement-intent-and-revalidation']};
}
module.exports={createProjection,beginReader,plan,markSelected,runOwned,acknowledgeFailed,retireOwned,
 withSelection(sourceRoot,projectionRoot,callback){const original=ownerRecord(sourceRoot,projectionRoot);return original?withAdmission(original,callback):callback();}};
