'use strict';
// Read the actual local original namespace; never initialize or upgrade its engine.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),Module=require('node:module');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs'),lifecycle=require('./package-output-lifecycle.cjs');
const {need,hash}=files;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,SOURCE=/^[a-f0-9]{40}$/,SHA=/^[a-f0-9]{64}$/;
const identity=s=>Object.fromEntries(['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(key=>[key,String(s[key])]));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const keys=(v,want)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===want.split(',').sort().join(',');
function native(command,args,input,maximum=65536){
 const r=spawnSync(command,args,{input,encoding:'utf8',timeout:5000,maxBuffer:maximum,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}});
 need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original local Pipeline native observation unavailable');return r.stdout;
}
function held(file,maximum,handles,{privateOnly=true}={}){
 files.canonical(file);const before=fs.lstatSync(file,{bigint:true});
 need(before.isFile()&&!before.isSymbolicLink()&&before.uid===BigInt(process.getuid())&&before.nlink===1n&&!(before.mode&BigInt(privateOnly?0o077:0o022))&&before.size>0n&&before.size<=BigInt(maximum),'Original local Pipeline record custody required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);handles.push(fd);
 const stamp=identity(before),verify=()=>need(equal(identity(fs.fstatSync(fd,{bigint:true})),stamp)&&equal(identity(fs.lstatSync(file,{bigint:true})),stamp)&&fs.realpathSync(file)===file,'Original named and held Pipeline record changed');
 verify();const bytes=fs.readFileSync(fd);verify();need(BigInt(bytes.length)===before.size,'Original local Pipeline record read incomplete');return {file,fd,bytes,sha256:hash(bytes),identity:stamp,verify};
}
function serviceOccurrence(pid){
 const script=String.raw`import json,os,runpy,sys
m=runpy.run_path(sys.argv[1]);args,owner=m['original_argv'](int(sys.argv[2]))
if len(args)!=2 or not os.path.isabs(args[0]) or os.path.basename(args[0])!='node' or not args[1].endswith('/scripts/deploy/pipeline-device-service.cjs') or not os.path.isabs(args[1]):raise ValueError('Original service entrypoint required')
print(json.dumps({'owner':owner,'node':args[0],'entrypoint':args[1]}))`;
 const value=JSON.parse(native('/usr/bin/python3',['-c',script,path.join(__dirname,'package-output-native-custody.py'),String(pid)]));
 need(keys(value,'owner,node,entrypoint')&&value.owner.pid===pid&&value.owner.uid===process.getuid(),'Original local Pipeline owner required');return value;
}
function sameService(a,b){return a.node===b.node&&a.entrypoint===b.entrypoint&&lifecycle.sameOccurrence(a.owner,b.owner)&&a.owner.ppid===b.owner.ppid;}
function publicControllerIdentity(controller,registered){
 need(controller&&registered?.deviceIdentity?.publicKey&&controller.deviceId===registered.deviceId&&controller.physicalHost===registered.rolloutHostDns,'Original registered Pipeline controller required');
 const der=value=>crypto.createPublicKey(value).export({type:'spki',format:'der'});
 need(der(controller.publicKey).equals(der(registered.deviceIdentity.publicKey)),'Original registered Pipeline public identity changed');
 return hash(der(controller.publicKey));
}
async function readLocalPipelineInputs({configurationPath,home,device}){
 need(process.platform==='darwin'&&typeof process.getuid==='function','Original local Pipeline requires Darwin');
 need(typeof home==='string'&&path.isAbsolute(home)&&keys(device,'volumeUuid,hardwareUuid,uid')&&UUID.test(device.volumeUuid)&&Number.isSafeInteger(device.uid)&&device.uid===process.getuid()&&UUID.test(String(device.hardwareUuid).toLowerCase()),'Original allocation native device required');
 files.directory(home);const handles=[],controls=[];let db;
 try{
  const configuration=held(configurationPath,1048576,handles),config=JSON.parse(configuration.bytes);
  need(typeof config.stateDirectory==='string'&&path.isAbsolute(config.stateDirectory)&&typeof config.privateOrigin==='string','Original local Pipeline configuration required');
  const base=path.join(config.stateDirectory,'device-service');files.directory(base,true);
  const authority=held(path.join(base,'authority.json'),65536,handles),endpoint=held(path.join(base,'endpoint.json'),65536,handles),a=JSON.parse(authority.bytes),e=JSON.parse(endpoint.bytes);
  need(keys(a,'epoch,manifestHash,chain')&&UUID.test(a.epoch)&&SHA.test(a.manifestHash)&&SHA.test(a.chain)&&keys(e,'version,deviceId,source,pid,socketPath,epoch')&&e.version===1&&a.epoch===e.epoch&&/^[a-f0-9]{16}$/.test(e.deviceId)&&SOURCE.test(e.source)&&Number.isSafeInteger(e.pid)&&e.pid>1,'Original local Pipeline authority binding required');
  need(typeof e.socketPath==='string'&&path.dirname(e.socketPath)===base&&new RegExp('^service-'+e.pid+'-[a-f0-9]{16}\\.sock$').test(path.basename(e.socketPath)),'Original local Pipeline endpoint binding required');
  const socket=fs.lstatSync(e.socketPath,{bigint:true});need(socket.isSocket()&&socket.uid===BigInt(device.uid)&&socket.nlink===1n&&!(socket.mode&0o077n)&&fs.realpathSync(e.socketPath)===e.socketPath,'Original local Pipeline socket custody required');
  const owner=serviceOccurrence(e.pid),entry=held(owner.entrypoint,1048576,handles,{privateOnly:false}),entryRoot=path.resolve(path.dirname(owner.entrypoint),'../..');
  const installation=held(path.join(base,'installation.json'),65536,handles),installed=JSON.parse(installation.bytes);need(keys(installed,'version,source,bundle,sha256')&&installed.version===1&&SOURCE.test(installed.source)&&SHA.test(installed.sha256)&&installed.bundle===path.join(base,'engines',installed.source+'.cjs'),'Original installed Pipeline source record required');
  need(typeof config.repo==='string'&&path.isAbsolute(config.repo),'Canonical original Pipeline repository required');files.directory(config.repo);const git=(root,args)=>native('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false','-C',root,...args],undefined,1048576);need(git(entryRoot,['rev-parse','--verify','--end-of-options','HEAD^{commit}']).trim()===installed.source&&hash(git(entryRoot,['show',installed.source+':scripts/deploy/pipeline-device-service.cjs']))===entry.sha256,'Original loaded Pipeline entrypoint source changed');git(config.repo,['merge-base','--is-ancestor',installed.source,'refs/remotes/origin/master']);
  const born=BigInt(owner.owner.startSeconds)*1000000000n+BigInt(owner.owner.startMicroseconds)*1000n;
  need(['birthtimeNs','mtimeNs','ctimeNs'].every(key=>BigInt(entry.identity[key])<=born),'Original loaded Pipeline service source changed');
  const selector=held(path.join(home,'Library/LaunchAgents/ai.aglit.pipeline.service.plist'),65536,handles,{privateOnly:false}),plist=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],selector.bytes));
  need(plist.Label==='ai.aglit.pipeline.service'&&equal(plist.ProgramArguments,[owner.node,owner.entrypoint])&&plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG===configurationPath,'Original selected Pipeline service differs');
  const selectedOwner=()=>{const text=native('/bin/launchctl',['print','gui/'+device.uid+'/ai.aglit.pipeline.service']);need(Number(text.match(/^\s*pid = (\d+)\s*$/m)?.[1])===e.pid,'Original loaded Pipeline service owner changed');};selectedOwner();
  const hw=()=>{const value=/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/.exec(native('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],undefined,1048576))?.[1];need(value&&value.toUpperCase()===device.hardwareUuid.toUpperCase(),'Original allocation hardware changed');return value.toUpperCase();};const hardwareUuid=hw();
  const file=path.join(base,'transfers',a.epoch,'controller.sqlite');files.canonical(file);const before=fs.lstatSync(file,{bigint:true});
  need(before.isFile()&&!before.isSymbolicLink()&&before.uid===BigInt(device.uid)&&before.nlink===1n&&!(before.mode&0o077n),'Original local Pipeline namespace custody required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);handles.push(fd);const databaseIdentity=identity(before);
  const verifyDatabase=()=>need(equal(identity(fs.fstatSync(fd,{bigint:true})),databaseIdentity)&&equal(identity(fs.lstatSync(file,{bigint:true})),databaseIdentity)&&fs.realpathSync(file)===file,'Original named and held Pipeline namespace changed');verifyDatabase();
  const {DatabaseSync}=require('node:sqlite');db=new DatabaseSync(file,{readOnly:true});verifyDatabase();db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');
  const engineRow=db.prepare("SELECT value FROM _pipeline_values WHERE key='__device_engine'").get();let engine;
  if(engineRow){engine=JSON.parse(engineRow.value);need(keys(engine,'root,source,sha256')&&typeof engine.root==='string'&&path.isAbsolute(engine.root),'Original current Pipeline engine record schema required');}else{engine=installed;}
  need(engine&&SOURCE.test(engine.source)&&engine.source===e.source&&SHA.test(engine.sha256),'Original current Pipeline engine binding required');need(engine.source!==installed.source||engine.sha256===installed.sha256,'Original installed Pipeline engine binding changed');
  const engineRoot=engine.root??entryRoot;files.directory(engineRoot);
  const bundle=held(path.join(base,'engines',engine.source+'.cjs'),4*1024*1024,handles);need(bundle.sha256===engine.sha256,'Original current Pipeline engine bytes changed');
  const nativeModule={exports:{}};vm.runInNewContext(bundle.bytes.toString()+'\nmodule.exports.__retentionConfiguredDeviceIds=()=>pipelineTargets().flatMap(t=>t.devices.map(d=>d.deviceId));',{module:nativeModule,exports:nativeModule.exports,require:Module.createRequire(bundle.file),process,console,Buffer,crypto:crypto.webcrypto,TextEncoder,TextDecoder,URL,Request,Response,Headers,performance,setTimeout,clearTimeout},{filename:bundle.file,timeout:3000});
  const ids=nativeModule.exports.__retentionConfiguredDeviceIds(),controller=nativeModule.exports.pipelineController;
  need(Array.isArray(ids)&&ids.length<=64&&ids.every(id=>/^[a-f0-9]{16}$/.test(id))&&nativeModule.exports.pipelineControllerId===e.deviceId,'Original actual Pipeline device configuration unavailable');
  const registry=held(path.join(engineRoot,'packages/pipeline-app/data/managed-device-registry.json'),3*1024*1024,handles,{privateOnly:false}),rows=JSON.parse(registry.bytes),matches=Array.isArray(rows)?rows.filter(row=>row.deviceId===e.deviceId):[];
  need(matches.length===1&&config.devices?.[e.deviceId]?.transport==='local'&&config.devices[e.deviceId].physicalHost===matches[0].rolloutHostDns&&config.privateOrigin===controller?.origin,'Original configured Pipeline controller differs');
  const publicIdentitySha256=publicControllerIdentity({...controller,deviceId:nativeModule.exports.pipelineControllerId},matches[0]);
  const queries=[];const storage={sql:{exec(query,...bindings){need(typeof query==='string'&&/^SELECT\b/.test(query)&&queries.length<8192,'Bounded readonly original Pipeline SELECT required');queries.push(hash(query));const rows=db.prepare(query).all(...bindings);return {toArray:()=>rows,[Symbol.iterator]:()=>rows[Symbol.iterator]()};}}};
  const {readPipelineRetentionInputs}=require('../../packages/pipeline-app/src/pipeline-retention-inputs.cjs');
  const graph=await readPipelineRetentionInputs(storage,ids);need(graph.complete===true,'Original bounded Pipeline input graph incomplete');
  verifyDatabase();for(const record of [configuration,authority,endpoint,installation,entry,selector,bundle,registry])record.verify();need(sameService(owner,serviceOccurrence(e.pid)),'Original local Pipeline native owner changed');selectedOwner();hw();db.exec('COMMIT');verifyDatabase();db.close();db=undefined;verifyDatabase();for(const record of [configuration,authority,endpoint,installation,entry,selector,bundle,registry])record.verify();need(sameService(owner,serviceOccurrence(e.pid)),'Original local Pipeline native owner changed after transaction');selectedOwner();hw();verifyDatabase();
  const immutableDatabase=Object.fromEntries(['dev','ino','mode','uid','gid','nlink','birthtimeNs'].map(key=>[key,databaseIdentity[key]]));
  for(const record of [configuration,authority,endpoint,installation,entry,selector,bundle,registry])controls.push({path:record.file,sha256:record.sha256});
  return {kind:'aglit-original-local-pipeline-inputs-v1',version:1,sourceKind:'original-local-sqlite',graph,binding:{configurationPath,deviceId:e.deviceId,physicalHost:controller.physicalHost,uid:device.uid,hardwareUuid,authorityEpoch:a.epoch,owner:owner.owner,entrypoint:owner.entrypoint,entrypointSha256:entry.sha256,installedSource:installed.source,engineRoot,engineSource:engine.source,engineSha256:bundle.sha256,publicIdentitySha256,database:file,databaseIdentity:immutableDatabase,controls,configuredDeviceIdsSha256:hash(JSON.stringify([...new Set(ids)].sort())),queryCount:queries.length,queryFootprintSha256:hash(JSON.stringify(queries)),namedAndHeldDatabaseVerified:true,queryOnly:true,networkHandlerAdopted:false}};
 }finally{try{db?.close();}finally{for(const fd of handles.reverse())fs.closeSync(fd);}}
}
async function main(){
 let bytes=Buffer.alloc(0);for await(const part of process.stdin){bytes=Buffer.concat([bytes,part]);need(bytes.length<=16384,'Bounded local input observation required');}
 const input=JSON.parse(bytes);need(keys(input,'configurationPath,home,device'),'Exact original local Pipeline input request required');
 const result=await readLocalPipelineInputs(input),encoded=JSON.stringify(result);need(Buffer.byteLength(encoded)<=16*1024*1024,'Bounded local Pipeline input response required');process.stdout.write(encoded+'\n');
}
if(require.main===module)main().catch(()=>{process.stderr.write('Original local Pipeline readonly input authority unavailable; preserve output.\n');process.exitCode=1;});
module.exports={readLocalPipelineInputs};
