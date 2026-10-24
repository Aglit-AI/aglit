'use strict';
// Native installed-owner provenance only. Never a release/candidate receipt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const schema=require('./pipeline-installed-controller-baseline.schema.json');
const app='/Applications/Aglit AI.app',sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function need(value,message){if(!value)throw Error(message);}
function closed(value,keys){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(','),'Closed installed baseline contract required');}
function validateSchema(value,rule,root){
 if(rule.$ref){if(rule.$ref==='pipeline-installed-controller-baseline.schema.json')return validateSchema(value,schema,schema);const name=rule.$ref.match(/^#\/\$defs\/([a-zA-Z]+)$/);need(name&&root.$defs?.[name[1]],'Known provenance schema reference required');return validateSchema(value,root.$defs[name[1]],root);}
 if(Object.hasOwn(rule,'const'))need(value===rule.const,'Exact provenance schema constant required');
 if(rule.enum)need(rule.enum.includes(value),'Declared provenance value required');
 if(rule.type==='object'){need(value&&typeof value==='object'&&!Array.isArray(value),'Provenance object required');need(rule.required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>Object.hasOwn(rule.properties,k)),'Closed provenance schema required');for(const [key,child]of Object.entries(rule.properties))if(Object.hasOwn(value,key))validateSchema(value[key],child,root);}
 if(rule.type==='string')need(typeof value==='string'&&(!rule.pattern||new RegExp(rule.pattern).test(value))&&(rule.minLength===undefined||value.length>=rule.minLength)&&(rule.maxLength===undefined||value.length<=rule.maxLength),'Bounded provenance string required');
 if(rule.type==='integer')need(Number.isSafeInteger(value)&&(rule.minimum===undefined||value>=rule.minimum)&&(rule.maximum===undefined||value<=rule.maximum),'Bounded provenance integer required');
 if(rule.type==='boolean')need(typeof value==='boolean','Provenance boolean required');
 if(rule.type==='array'){need(Array.isArray(value)&&value.length>=rule.minItems&&value.length<=rule.maxItems,'Bounded provenance array required');for(const item of value)validateSchema(item,rule.items,root);}
 return value;
}
function parse(value){return validateSchema(value,schema,schema);}
function parseInstalledService(value){const serviceSchema=require('./pipeline-installed-controller-service.schema.json');return validateSchema(value,serviceSchema,serviceSchema);}

function held(file,max=65536,privateMode=true){
 need(path.isAbsolute(file)&&fs.realpathSync(file)===file,'Canonical private baseline path required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 try{
  const stat=fs.fstatSync(fd);need(stat.isFile()&&stat.nlink===1&&stat.uid===process.getuid()&&!(stat.mode&(privateMode?0o077:0o022))&&stat.size>0&&stat.size<=max,'Private bounded baseline file required');
  const bytes=Buffer.alloc(stat.size+1),count=fs.readSync(fd,bytes,0,bytes.length,0);need(count===stat.size,'Stable bounded baseline bytes required');
  const value=bytes.subarray(0,count),before=stamp(stat);
  const check=()=>{const next=Buffer.alloc(value.length+1),size=fs.readSync(fd,next,0,next.length,0);need(size===value.length&&next.subarray(0,size).equals(value)&&stamp(fs.fstatSync(fd))===before&&stamp(fs.lstatSync(file))===before&&fs.realpathSync(file)===file,'Installed baseline custody changed');};
  check();return {bytes:value,check,close:()=>fs.closeSync(fd)};
 }catch(error){fs.closeSync(fd);throw error;}
}
function nativeOwner(pid,executable=app+'/Contents/MacOS/Aglit AI'){
 const script="import importlib.util,json,os,sys\ns=importlib.util.spec_from_file_location('maintenance',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\np,e=m.occurrence(int(sys.argv[2]),os.getuid());assert e==sys.argv[3];print(json.dumps(p))";
 return JSON.parse(execFileSync('/usr/bin/python3',['-c',script,path.join(__dirname,'customer-qualification-maintenance-mac.py'),String(pid),executable],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:65536}));
}
function canonicalRegistration(file,sourceReference){
 need(file===path.join(os.homedir(),'.aglit-ai/pipeline/config.json'),'Original canonical operator registration required');
 const registration=held(file);
 try{
  const config=JSON.parse(registration.bytes);need(typeof config.repo==='string'&&path.isAbsolute(config.repo)&&fs.realpathSync(config.repo)===config.repo,'Original operator repository required');
  const git=args=>execFileSync('/usr/bin/git',['-c','core.fsmonitor=false','-c','credential.interactive=false',...args],{cwd:config.repo,encoding:'utf8',timeout:10000,maxBuffer:1048576,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'}});
  const head=git(['rev-parse','HEAD']).trim(),source=sourceReference||head;need(/^[a-f0-9]{40}$/.test(source)&&/^[a-f0-9]{40}$/.test(head),'Original registry source required');git(['merge-base','--is-ancestor',source,head]);
  const relative='packages/pipeline-app/data/managed-device-registry.json',registryFile=path.join(config.repo,relative),registry=held(registryFile,1048576,false);
  try{const bytes=registry.bytes;need(bytes.equals(Buffer.from(git(['show',source+':'+relative])))&&bytes.equals(Buffer.from(git(['show',head+':'+relative])))&&git(['rev-parse','HEAD']).trim()===head,'Committed original registry required');
   const devices=JSON.parse(bytes);need(Array.isArray(devices),'Canonical registry array required');registration.check();registry.check();
   return {config,registration:{file,sha256:sha(registration.bytes)},registry:{file:registryFile,source,sha256:sha(bytes)},devices};
  }finally{registry.close();}
 }finally{registration.close();}
}
function registeredDevice(registration,deviceId,identityFingerprint){
 const matches=registration.devices.filter(d=>d.deviceId===deviceId);need(matches.length===1,'Unique original registered device required');const d=matches[0];
 need(d.platform==='mac'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(d.vmName)&&/^[a-zA-Z0-9.-]+$/.test(d.rolloutHostDns)&&/^[a-zA-Z0-9.-]+$/.test(d.dns)&&d.deviceIdentity?.publicKeyFingerprint===identityFingerprint,'Original registered physical/VM/key binding required');
 need(sha(crypto.createPublicKey(d.deviceIdentity.publicKey).export({type:'spki',format:'der'}))===identityFingerprint,'Registered public key fingerprint changed');return d;
}
function guestHardwareUuid(){
 const model=execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:65536}).trim();need(model.startsWith('VirtualMac'),'Original managed guest required');
 const text=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:1048576}),values=[...text.matchAll(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/g)];need(values.length===1,'Native guest hardware UUID required');return values[0][1].toUpperCase();
}
function physicalBinding(device,guestUuid){
 const nonce=crypto.randomBytes(64),helper=path.join(__dirname,'customer-qualification-maintenance-mac.py'),worker=path.join(__dirname,'pipeline-installed-controller-physical.py'),source=fs.readFileSync(helper),script=fs.readFileSync(worker);
 const quote=v=>"'"+v.replace(/'/g,"'\\''")+"'";
 const payload={source:source.toString('utf8'),deviceId:device.deviceId,fingerprint:device.deviceIdentity.publicKeyFingerprint,vmId:device.vmName,nonce:nonce.toString('base64')};
 const response=JSON.parse(execFileSync('/usr/bin/ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',device.rolloutHostDns,'/usr/bin/python3 -c '+quote(script.toString('utf8'))],{input:JSON.stringify(payload),encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:120000,maxBuffer:1048576}));
 closed(response,['hardwareUuid','vmProofSha256','guestHardwareUuid','signature']);
 need(typeof response.signature==='string'&&response.signature.length<=12000&&response.guestHardwareUuid===guestUuid&&/^[A-F0-9-]{36}$/.test(response.hardwareUuid)&&/^[a-f0-9]{64}$/.test(response.vmProofSha256)&&fs.readFileSync(helper).equals(source)&&fs.readFileSync(worker).equals(script),'Fresh original physical custody proof required');
 need(crypto.verify('sha256',Buffer.concat([nonce,Buffer.from('\n'+guestUuid)]),device.deviceIdentity.publicKey,Buffer.from(response.signature,'base64')),'Original Tart-address guest RSA/hardware challenge failed');
 return {host:device.rolloutHostDns,vmId:device.vmName,hardwareUuid:response.hardwareUuid,vmProofSha256:response.vmProofSha256,helperSha256:sha(JSON.stringify([sha(source),sha(script)]))};
}

function assertInstalledRegistration(expected){
 parse(expected);need(guestHardwareUuid()===expected.guestHardwareUuid,'Original guest hardware changed');const registration=canonicalRegistration(expected.registration.file,expected.registry.source);
 need(JSON.stringify(registration.registration)===JSON.stringify(expected.registration)&&JSON.stringify(registration.registry)===JSON.stringify(expected.registry),'Original canonical registry changed');
 const target=registeredDevice(registration,expected.deviceId,expected.identityFingerprint),key=held(path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'));
 try{need(sha(crypto.createPublicKey(key.bytes).export({type:'spki',format:'der'}))===expected.identityFingerprint,'Original guest key changed');need(JSON.stringify(physicalBinding(target,expected.guestHardwareUuid))===JSON.stringify(expected.physical),'Original physical native VM custody changed');key.check();return target;}finally{key.close();}
}
async function qualifyInstalledBaseline(expected){
 parse(expected);need(guestHardwareUuid()===expected.guestHardwareUuid,'Original guest hardware changed');need(process.platform==='darwin'&&process.getuid()===expected.uid,'Original native Mac UID required');
 const registration=held(expected.registration.file),profile=path.join(os.homedir(),'Library/Application Support/Aglit AI');
 const sdk=held(path.join(profile,'ipc/sdk-ipc.json')),key=held(path.join(profile,'app-rsa-key.pem'));
 try{
  need(sha(registration.bytes)===expected.registration.sha256,'Original registration changed');
  const canonical=canonicalRegistration(expected.registration.file,expected.registry.source);
  need(JSON.stringify(canonical.registration)===JSON.stringify(expected.registration)&&JSON.stringify(canonical.registry)===JSON.stringify(expected.registry),'Original canonical registry changed');
  const target=registeredDevice(canonical,expected.deviceId,expected.identityFingerprint);
  need(sha(crypto.createPublicKey(key.bytes).export({type:'spki',format:'der'}))===expected.identityFingerprint,'Original managed key changed');
  need(JSON.stringify(physicalBinding(target,expected.guestHardwareUuid))===JSON.stringify(expected.physical),'Original physical native VM custody changed');
  const config=JSON.parse(sdk.bytes),origin=new URL(config.httpBaseUrl);need(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&typeof config.token==='string'&&config.token,'Existing authenticated local SDK required');
  const call=async route=>{const response=await fetch(new URL('/__aglit/deploy/'+route,origin),{headers:{'x-aglit-sdk-authorization':config.token,'Connection':'close'},signal:AbortSignal.timeout(15000)});need(response.ok,'Original native owner unavailable');return response.json();};
  const inspect=async()=>{
   need(JSON.stringify(nativeOwner(expected.owner.pid))===JSON.stringify(expected.owner),'Original native owner changed');
   const status=(await call('status')).supervisor,inventory=await call('inventory');
   need(inventory.deviceId===expected.deviceId&&inventory.supervisorPid===expected.owner.pid&&inventory.activeGenerationId===expected.activeGenerationId&&inventory.untrackedRuntimeCount===0&&status?.process?.pid===expected.owner.pid&&status.process.appPath===app&&status.activeGenerationId===expected.activeGenerationId&&status.process.buildInfo?.fingerprint===expected.fingerprint&&status.process.buildInfo?.supervisorFingerprint===expected.supervisorFingerprint&&status.capabilities?.controllerServiceAdoptionVersion===1,'Original installed owner binding changed');
   return {status,inventory};
  };
  const before=await inspect();
  const {runtimeRecord,verifyRuntimeArtifacts}=require('./pipeline-controller-artifacts.cjs'),{digestPath}=require('./pipeline-artifacts.cjs');
  need(fs.realpathSync(app)===app&&!fs.lstatSync(app).isSymbolicLink(),'Canonical installed app required');
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app],{stdio:'pipe',timeout:120000});
  const record=runtimeRecord(app),manifest=path.join(record.root,'build-info.json');
  need(record.info.gitCommit===expected.source&&record.info.fingerprint===expected.fingerprint&&record.info.supervisorFingerprint===expected.supervisorFingerprint&&sha(fs.readFileSync(manifest))===expected.manifestSha256,'Original installed manifest changed');
  // The old owner exposes cached aggregate/component identities, not its file list.
  // The native handoff separately checks its private loaded Electron/SQLite hashes.
  verifyRuntimeArtifacts(app,record.info.files);need(digestPath(app)===expected.appDigest,'Original installed app digest changed');
  const after=await inspect();const custody=v=>JSON.stringify(v.generations.map(g=>({id:g.id,pid:g.pid,status:g.status,live:g.live,gitCommit:g.gitCommit})).sort((a,b)=>a.id.localeCompare(b.id)));need(custody(before.inventory)===custody(after.inventory),'Original runtime changed during qualification');
  registration.check();sdk.check();key.check();
  need(JSON.stringify(canonicalRegistration(expected.registration.file,expected.registry.source).registry)===JSON.stringify(expected.registry),'Original committed registry changed during qualification');
  return {payload:{sourceApp:app},admission:expected};
 }finally{key.close();sdk.close();registration.close();}
}
function readInstalledBaselineReference(reference){
 closed(reference,['file','sha256']);need(/^[a-f0-9]{64}$/.test(reference.sha256),'Installed baseline reference digest required');
 const original=held(reference.file);
 try{need(sha(original.bytes)===reference.sha256,'Installed baseline reference changed');const value=parse(JSON.parse(original.bytes));original.check();return {admission:value,assertReferenceUnchanged:()=>{const current=held(reference.file);try{need(current.bytes.equals(original.bytes),'Installed baseline admission changed');current.check();}finally{current.close();}}};}finally{original.close();}
}
async function readInstalledBaseline(reference){
 const original=readInstalledBaselineReference(reference),result=await qualifyInstalledBaseline(original.admission);original.assertReferenceUnchanged();
 return {...result,dispose(){},assertUnchanged:async()=>{original.assertReferenceUnchanged();await qualifyInstalledBaseline(original.admission);original.assertReferenceUnchanged();}};
}
async function captureInstalledBaseline(options){
 closed(options,['registrationFile','deviceId']);need(process.platform==='darwin'&&/^[a-f0-9]{16}$/.test(options.deviceId),'Original Mac registration required');
 const profile=path.join(os.homedir(),'Library/Application Support/Aglit AI'),sdk=held(path.join(profile,'ipc/sdk-ipc.json')),key=held(path.join(profile,'app-rsa-key.pem')),registration=held(options.registrationFile);
 try{
  const config=JSON.parse(sdk.bytes),origin=new URL(config.httpBaseUrl);need(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&config.token,'Authenticated original local SDK required');
  const response=await fetch(new URL('/__aglit/deploy/status',origin),{headers:{'x-aglit-sdk-authorization':config.token,'Connection':'close'},signal:AbortSignal.timeout(15000)});need(response.ok,'Original native owner unavailable');const status=(await response.json()).supervisor;
  const {runtimeRecord}=require('./pipeline-controller-artifacts.cjs'),{digestPath}=require('./pipeline-artifacts.cjs'),record=runtimeRecord(app);
  const identityFingerprint=sha(crypto.createPublicKey(key.bytes).export({type:'spki',format:'der'})),guestUuid=guestHardwareUuid(),canonical=canonicalRegistration(options.registrationFile),target=registeredDevice(canonical,options.deviceId,identityFingerprint);
  const value={version:1,kind:schema.properties.kind.const,appPath:app,source:record.info.gitCommit,fingerprint:record.info.fingerprint,supervisorFingerprint:record.info.supervisorFingerprint,manifestSha256:sha(fs.readFileSync(path.join(record.root,'build-info.json'))),appDigest:digestPath(app),deviceId:options.deviceId,identityFingerprint,owner:nativeOwner(status.process.pid),activeGenerationId:status.activeGenerationId,uid:process.getuid(),registration:canonical.registration,registry:canonical.registry,physical:physicalBinding(target,guestUuid),guestHardwareUuid:guestUuid,createdAt:Date.now()};
  sdk.check();key.check();registration.check();await qualifyInstalledBaseline(value);return value;
 }finally{registration.close();key.close();sdk.close();}
}
module.exports={parse,parseInstalledService,qualifyInstalledBaseline,readInstalledBaseline,readInstalledBaselineReference,captureInstalledBaseline,nativeOwner,canonicalRegistration,registeredDevice,assertInstalledRegistration};
