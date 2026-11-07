'use strict';
// Explicit native inspection closes custody only. It grants neither a same-
// source retry nor publication of an unsealed/failed package.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:same}=require('node:util'),{execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const schema=require('../../../scripts/deploy/package-cd-inspected-command-closure.schema.json');
const need=v=>{if(!v)throw Error('Original inspected native command closure required');};
const keys=(v,names)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===names.slice().sort().join(',');
const withoutGates=v=>Object.fromEntries(Object.entries(v).filter(([key])=>key!=='gateObservations'));
function parseReceipt(bytes){
 const text=bytes.toString('utf8'),v=JSON.parse(text);need(Buffer.from(text).equals(bytes)&&keys(v,schema.required));
 const properties=[...text.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)].map(m=>JSON.parse(m[1]));need(properties.length===schema.required.length&&new Set(properties).size===properties.length);
 for(const [key,r]of Object.entries(schema.properties)){const x=v[key];need((!Object.hasOwn(r,'const')||x===r.const)&&(r.type!=='string'||typeof x==='string')&&(!r.pattern||new RegExp(r.pattern).test(x))&&(!r.format||typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x));}
 return v;
}
function readInspectedCommandClosure(config,target,state,original){
 if(process.platform!=='darwin'||target.package!=='packages/desktop-app'||state.failureCommandClosed!==false||!['attention','build-failed'].includes(state.phase)||state.stage!=='build')return undefined;
 const root=path.join(config.stateDirectory,'package-dispatch/reconciliations');if(!fs.existsSync(root))return undefined;
 files.directory(root,true);const names=fs.readdirSync(root);need(names.length<=65536);
 let admitted;
 for(const name of names.filter(n=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-inspected-v1$/.test(n))){
  const directory=path.join(root,name);files.directory(directory,true);const receiptFile=path.join(directory,'receipt.json'),held=files.read(receiptFile);if(!held)continue;
  const r=parseReceipt(held.bytes);if(r.targetId!==target.id||r.sourceCommit!==state.sha)continue;
  const stateFile=path.join(directory,'original-state.json'),old=files.read(stateFile);need(old&&old.sha256===r.stateSha256);
  if(!same(withoutGates(JSON.parse(old.bytes)),withoutGates(state)))continue;
  need(!admitted&&original&&Buffer.isBuffer(original.bytes)&&files.hash(original.bytes)===original.sha256&&same(JSON.parse(original.bytes),state));
  require('../src/device-pipeline-local-execution.cjs').assertLocalPipelineExecutionConfigured();
  const configFile=path.join(directory,'original-config.json'),archivedConfig=files.read(configFile),bindingFile=path.join(directory,'binding.json'),binding=files.read(bindingFile),nativeFile=path.join(directory,'native-inspection.json'),native=files.read(nativeFile);
  need(archivedConfig&&archivedConfig.sha256===r.configSha256&&binding&&binding.sha256===r.bindingSha256&&native&&native.sha256===r.nativeInspectionSha256);
  const b=JSON.parse(binding.bytes),c=JSON.parse(archivedConfig.bytes),n=JSON.parse(native.bytes),a=b.attempt;
  need(keys(b,['kind','targetId','stateFile','sourceRoot','capsule','sourceCommit','stateSha256','configSha256','attempt','owner','events','capture','controls','pids','pgids','paths'])&&b.kind==='aglit-package-cd-inspected-command-binding-v1'&&b.targetId===target.id&&b.sourceCommit===state.sha&&b.stateSha256===r.stateSha256&&b.configSha256===r.configSha256&&a?.id===r.dispatchAttemptId&&name===a.id+'-inspected-v1'&&a.owner==='desktop-app'&&a.source_commit===state.sha&&a.status==='held'&&a.exit_code===1&&a.exit_signal===null&&b.owner?.active_id===a.id&&b.owner.owner==='desktop-app');
  need(b.stateFile===path.join(config.stateDirectory,'build-attempts',target.id,b.capture?.request_id,'state.json')&&b.sourceRoot===path.join(path.dirname(b.stateFile),'source')&&target.directory===b.sourceRoot&&b.capture.target_id===target.id);
  const oldTarget=c.targets?.filter(t=>t.id===target.id),currentTarget=config.targets?.filter(t=>t.id===target.id);
  need(c.stateDirectory===config.stateDirectory&&c.branch===config.branch&&oldTarget?.length===1&&currentTarget?.length===1&&oldTarget[0].package===target.package&&currentTarget[0].package===target.package&&oldTarget[0].directory===currentTarget[0].directory);
  need(Array.isArray(b.events)&&b.events.filter(e=>e.kind==='workflow-held').length===1&&b.events.some(e=>e.kind==='target-source-admitted:'+target.id&&e.source_commit===state.sha)&&b.events.every(e=>e.attempt_id===a.id&&e.owner===a.owner&&!e.kind.startsWith('worker-native-reconciled:')));
  need(keys(n,['kind','processSha256','pathsSha256','recordedGroupsClosed','nativeArgumentsCwdOpenMappedReferencesAbsent','guestUuid'])&&n.kind==='aglit-package-cd-native-inspection-v1'&&/^[a-f0-9]{64}$/.test(n.processSha256)&&n.pathsSha256===files.hash(JSON.stringify(b.paths)+'\n')&&n.recordedGroupsClosed===true&&n.nativeArgumentsCwdOpenMappedReferencesAbsent===true&&n.guestUuid==='A3563E4D-769F-501D-AE02-EB1E49615E00');
  need(Date.parse(a.created_at)<=Date.parse(state.failedAt)&&Date.parse(state.failedAt)<=Date.parse(a.finished_at)&&Date.parse(a.finished_at)<=Date.parse(r.inspectedAt)&&Date.parse(r.inspectedAt)<=Date.now());
  const repo=path.resolve(__dirname,'../../..'),git=args=>execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,...args],{stdio:['ignore','pipe','pipe'],timeout:5000,maxBuffer:65536,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}});
  need(git(['rev-parse',r.toolingSourceCommit+'^{commit}']).toString().trim()===r.toolingSourceCommit);git(['merge-base','--is-ancestor',r.toolingSourceCommit,'HEAD']);git(['cat-file','-e',r.toolingSourceCommit+':scripts/deploy/reconcile-package-cd-native-command.py']);
  const controls=[[receiptFile,held],[stateFile,old],[configFile,archivedConfig],[bindingFile,binding],[nativeFile,native]];
  need(b.capsule===path.join(path.dirname(path.dirname(config.stateDirectory)),'release-artifacts/.package-operations-desktop-app',path.basename(b.capsule))&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(path.basename(b.capsule))&&b.controls&&typeof b.controls==='object'&&!Array.isArray(b.controls));
  const nativeControls=new Map();
  for(const [relative,digest]of Object.entries(b.controls)){
   need(['original-operation.json','operation.json','allocation.json','native-execution/root.json'].includes(relative)||/^native-execution\/groups\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:admission|group|terminal)\.json$/.test(relative));
   const file=path.join(b.capsule,relative),heldControl=files.read(file);need(heldControl&&heldControl.sha256===digest);nativeControls.set(relative,heldControl);controls.push([file,heldControl]);
  }
  for(const name of ['original-operation.json','operation.json','allocation.json','native-execution/root.json'])need(nativeControls.has(name));
  const operation=JSON.parse(nativeControls.get('original-operation.json').bytes),execution=JSON.parse(nativeControls.get('native-execution/root.json').bytes);
  need(operation.id===path.basename(b.capsule)&&operation.packageName==='desktop-app'&&operation.platform==='mac'&&operation.sourceRoot===b.sourceRoot&&operation.source===state.sha&&operation.allocationSha256===nativeControls.get('allocation.json').sha256&&execution.reservationSha256===nativeControls.get('original-operation.json').sha256&&execution.source===state.sha&&execution.operationId===operation.id&&execution.state==='closed'&&execution.nativeRecordedProcessGroupsClosedVerified===true&&execution.nativeDescendantClosureVerified===false);
  admitted=previous=>{
   for(const [file,snapshot]of controls)files.unchanged(file,snapshot);
   need(previous.successor_source!==state.sha&&/^[a-f0-9]{40}$/.test(previous.successor_source||'')&&previous.native_command_closure_sha256===held.sha256);
   for(const [key,value]of Object.entries(a))need(same(previous[key],key==='status'?'closed':value));
  };
 }
 return admitted;
}
module.exports={parseReceipt,readInspectedCommandClosure};
