'use strict';
// A fresh Store build at the SAME source, never resumption of the old output.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:same}=require('node:util');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const native=require('../../desktop-app/scripts/cd-native-inputs.cjs');
const store=require('../../desktop-app/scripts/mac-store-release-inputs.cjs');
const schema=require('./package-cd-host-native-input-cycle.schema.json');
const cycles=new WeakMap();
const need=value=>{if(!value)throw Error('Closed Host Mac Store native-input successor unavailable; preserve the original build');};
const signature=(config,target)=>require('./package-cd.cjs').releaseSignature(config,target);
function candidate(config,target,state,nextSource){
 if(process.platform!=='darwin'||process.arch!=='arm64'||config.branch!=='master'||target.id!=='host-mac-store'||target.package!=='packages/host-app'||target.platform!=='darwin'||target.buildScript!=='build:mac-app-store'||
  state.sha!==nextSource||!/^[a-f0-9]{40}$/.test(nextSource||'')||state.stage!=='build'||state.failureCommandClosed!==true||state.nativeClosureUnconfirmed===true||typeof state.signature!=='string'||state.signature===signature(config,target))return false;
 let old,current;try{old=JSON.parse(state.signature);current=JSON.parse(signature(config,target));}catch{return false;}
 const slot=value=>Array.isArray(value)?value.findIndex(item=>item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).length===1&&typeof item.nativeBuildInput==='string'):-1;
 const before=slot(old),after=slot(current);
 if(before<0||before!==after||old.length!==current.length||old[before].nativeBuildInput===current[after].nativeBuildInput)return false;
 const previousTarget={...target,nativeBuildInput:old[before].nativeBuildInput};
 const without=value=>value.filter((_item,index)=>index!==before);
 if(!same(without(old),without(current))||signature(config,previousTarget)!==state.signature)return false;
 native.setting(previousTarget);native.setting(target);return previousTarget;
}
const stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String).join(':');
function absent(file){
 files.canonical(file);
 try{fs.lstatSync(file);throw Error('New Store build output already exists; preserve both builds');}catch(error){if(error.code!=='ENOENT')throw error;}
}
async function prepare({config,target,state,stateFile,nextSource,assertCurrentTargetPreparation}){
 const previousTarget=candidate(config,target,state,nextSource);if(!previousTarget)return false;
 need(stateFile===path.join(config.stateDirectory,target.id+'.json')&&typeof assertCurrentTargetPreparation==='function');
 const held=[],admissions=[];let closed=false;
 const close=async()=>{if(!closed){
  closed=true;const failures=[];
  for(const admission of admissions)try{await admission.close();}catch(error){failures.push(error);}
  for(const row of held)try{fs.closeSync(row.fd);}catch(error){failures.push(error);}
  if(failures.length)throw Error('Host native-input reader custody did not fully close; preserve its registrations');
 }};
 const hold=file=>{
  if(held.some(row=>row.file===file))return;
  files.canonical(file);const before=fs.lstatSync(file,{bigint:true});
  need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.uid===BigInt(process.getuid())&&!(before.mode&0o022n)&&before.size>0n&&before.size<=2n*1024n**3n);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);held.push({file,fd,stamp:stamp(before)});
  need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before));
 };
 const heldUnchanged=()=>{need(!closed);for(const row of held)need(stamp(fs.fstatSync(row.fd,{bigint:true}))===row.stamp&&stamp(fs.lstatSync(row.file,{bigint:true}))===row.stamp);};
 try{
  const original=files.read(stateFile),currentSignature=signature(config,target);need(original&&same(JSON.parse(original.bytes),state));
  hold(previousTarget.nativeBuildInput);hold(target.nativeBuildInput);
  const oldInput=files.read(previousTarget.nativeBuildInput),input=files.read(target.nativeBuildInput);need(oldInput&&input);
  const before=native.parse(oldInput.bytes),after=native.parse(input.bytes);
  need(before.kind==='aglit-package-cd-mac-host-input-v2'&&after.kind===before.kind&&before.macAppStore&&after.macAppStore);
  const withoutRelease=value=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=='macAppStore'));
  need(same(withoutRelease(before),withoutRelease(after))&&before.macAppStore.path!==after.macAppStore.path);
  hold(before.macAppStore.path);hold(after.macAppStore.path);
  const oldRelease=files.read(before.macAppStore.path),release=files.read(after.macAppStore.path);
  need(oldRelease?.sha256===before.macAppStore.sha256&&release?.sha256===after.macAppStore.sha256);
  const previous=store.parseRelease(JSON.parse(oldRelease.bytes)),current=store.parseRelease(JSON.parse(release.bytes));
  const withoutBuild=value=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=='buildNumber'));
  need(same(withoutBuild(previous),withoutBuild(current))&&Number(current.buildNumber)>Number(previous.buildNumber));
  // Continuity with the exact original profile is not fresh CMS/signature
  // qualification; the existing company/distribution packaging checks still run.
  hold(current.profile.path);const profile=store.readProfile(current.profile);
  for(const pin of Object.values(after.inputs))hold(pin.path);
  const worker=assertCurrentTargetPreparation(target.id,nextSource);
  need(worker?.kind==='package-dispatch-current-host-preparation-v1'&&worker.owner==='host-app'&&worker.targetId===target.id&&worker.sourceCommit===nextSource&&worker.worker?.pid===process.pid&&typeof worker.worker.birth==='string'&&worker.worker.birth);
  // Both original selector/resource sets pass the EXISTING native producer
  // admission. No producer selection, vendor rebuild or source relabel occurs.
  admissions.push(await native.admit(previousTarget,undefined,{archivedStoreRelease:true}));admissions.push(await native.admit(target,undefined,{archivedStoreRelease:true}));
  need(admissions[0].identity===oldInput.sha256&&admissions[1].identity===input.sha256);
  const workDirectory=path.join(target.directory,'.deploy-state/mac-app-store',current.marketingVersion+'-'+current.buildNumber);
  const controllerDirectory=require('../../../scripts/deploy/controller-output-layout.cjs').controllerOutput(target.directory,nextSource,'mac-store-'+current.marketingVersion+'-'+current.buildNumber);
  const proof={kind:schema.properties.kind.const,targetId:target.id,package:target.package,sourceCommit:nextSource,stateSha256:original.sha256,
   previousSignatureSha256:files.hash(Buffer.from(state.signature)),signatureSha256:files.hash(Buffer.from(signature(config,target))),
   previousInput:{path:previousTarget.nativeBuildInput,sha256:oldInput.sha256},input:{path:target.nativeBuildInput,sha256:input.sha256},previousRelease:before.macAppStore,release:after.macAppStore,
   marketingVersion:current.marketingVersion,previousBuild:previous.buildNumber,build:current.buildNumber,workDirectory,controllerDirectory};
  // Exact constructed schema: fields are sourced only from the closed canonical
  // selector/release parsers above; no caller-supplied receipt grants admission.
  need(Object.keys(proof).sort().join(',')===schema.required.slice().sort().join(','));
  for(const pin of [proof.previousInput,proof.input,proof.previousRelease,proof.release])need(pin.path.length<=4096&&/^[a-f0-9]{64}$/.test(pin.sha256));
  need(workDirectory.length<=4096&&controllerDirectory.length<=4096);
  const assertUnchanged=()=>{
   need(signature(config,target)===currentSignature);heldUnchanged();files.unchanged(stateFile,original);files.unchanged(previousTarget.nativeBuildInput,oldInput);files.unchanged(target.nativeBuildInput,input);
   files.unchanged(before.macAppStore.path,oldRelease);files.unchanged(after.macAppStore.path,release);store.unchangedProfile(current.profile,profile);
   need(same(assertCurrentTargetPreparation(target.id,nextSource),worker));absent(workDirectory);absent(controllerDirectory);
  };
  assertUnchanged();
  const cycle={};cycles.set(cycle,{config,target,stateFile,previousTarget,proof,assertUnchanged});
  return{cycle,close,async verify(){assertUnchanged();for(const admission of admissions)await admission.verify();assertUnchanged();}};
 }catch(error){await close();throw error;}
}
function admission(cycle,{config,target,stateFile,nextSource}){
 const value=cycles.get(cycle);need(value&&value.config===config&&value.target===target&&value.stateFile===stateFile&&value.proof.sourceCommit===nextSource);
 value.assertUnchanged();return value;
}
module.exports={candidate,prepare,admission};
