'use strict';
// The existing publisher owns this native guardian. Python never selects Node,
// an engine path or a proof receipt. Fixed source buffers cross private pipes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../..'),SELF='scripts/deploy/windows-release-inspector.cjs';
const need=v=>{if(!v)throw Error('Owned Windows release inspection unavailable');};
const closed=(v,keys)=>need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(','));
// One closed source/member diagnostic, never arbitrary subprocess stderr.
function memberRejectionDiagnostic(line,category){
 const start='Release member rejection: ';need(line.startsWith(start)&&Buffer.byteLength(line+'\n')<=1024);
 const raw=line.slice(start.length),row=JSON.parse(raw);
 closed(row,['kind','category','memberNameSha256','memberBytes','sourceFile','line','offset']);
 need(JSON.stringify(row)===raw&&row.kind==='aglit-release-member-rejection-v1'&&row.category===category);
 need(['email-address','private-key','access-token','credential-url','private-network','developer-profile','private-identity'].includes(category));
 need(typeof row.memberNameSha256==='string'&&/^[a-f0-9]{64}$/.test(row.memberNameSha256)&&Number.isSafeInteger(row.memberBytes)&&row.memberBytes>=0&&row.memberBytes<=2*1024**3);
 need(row.sourceFile==='scan-github-release.py'&&Number.isSafeInteger(row.line)&&row.line>0&&row.line<=1000000&&row.offset===null);
 return start+JSON.stringify({kind:row.kind,category:row.category,memberNameSha256:row.memberNameSha256,memberBytes:row.memberBytes,sourceFile:row.sourceFile,line:row.line,offset:null})+'\n';
}
function windowsElectronFailureDiagnostic(line,category){
 const start='Windows Electron proof failure: ';
 need(['windows-electron-provenance-unavailable','inspection-incomplete'].includes(category)&&line.startsWith(start)&&Buffer.byteLength(line+'\n')<=768);
 const raw=line.slice(start.length),row=JSON.parse(raw);
 closed(row,['kind','phase','errorClass','sourceFile','sourceLine']);
 need(JSON.stringify(row)===raw&&row.kind==='aglit-windows-electron-failure-v1');
 need(['candidate-capture','asar-header','container-verify','channel-hello','channel-proof','public-inputs','request-prepare','request-frames'].includes(row.phase));
 need(['ElectronProofUnavailable','Rejected','OSError','HTTPError','URLError','TimeoutError','BrokenPipeError','ConnectionError','ConnectionResetError','FileNotFoundError','PermissionError','ValueError','TypeError','KeyError','JSONDecodeError','EOFError','RuntimeError','MemoryError','Other'].includes(row.errorClass));
 need(['windows_electron_inspection.py','public_electron_windows_sources.py'].includes(row.sourceFile)&&Number.isSafeInteger(row.sourceLine)&&row.sourceLine>0&&row.sourceLine<=1000000);
 return start+JSON.stringify(row)+'\n';
}
const guardianPhases=['bootstrap','runtime-admission','python-launch','hello','request-header','request-custody','engine-launch','engine-input','engine-close','engine-response','engine-output-bound','engine-error-bound','engine-deadline','python-close','parent-watchdog','guardian-deadline','python-output-bound','python-error-bound','final-runtime-custody','final-stderr'];
const guardianSignals=['SIGTERM','SIGINT','SIGKILL','SIGABRT','SIGSEGV','SIGBREAK'];
function guardianFailureDiagnostic(line,category){
 const start='Windows guardian failure: ';need(category==='windows-electron-provenance-unavailable'&&line.startsWith(start)&&Buffer.byteLength(line+'\n')<=1024);
 const raw=line.slice(start.length),row=JSON.parse(raw);closed(row,['kind','phase','sequence','requestBytes','errorClass','exitCode','signal']);
 need(JSON.stringify(row)===raw&&row.kind==='aglit-windows-guardian-failure-v1'&&guardianPhases.includes(row.phase));
 need(Number.isSafeInteger(row.sequence)&&row.sequence>=0&&row.sequence<=17&&Number.isSafeInteger(row.requestBytes)&&row.requestBytes>=0&&row.requestBytes<=536870912);
 need(['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError','Other'].includes(row.errorClass));
 need(row.exitCode===null||Number.isSafeInteger(row.exitCode)&&row.exitCode>=-2147483648&&row.exitCode<=4294967295);
 need(row.signal===null||guardianSignals.includes(row.signal));return start+JSON.stringify(row)+'\n';
}
const closePhases=['close-source-head','close-source-clean','close-source-batch','close-source-bytes','close-runtime-proof','close-source-fd','close-source-path','close-runtime-fd','close-runtime-path','close-fd'];
const custodyCodes=['ETIMEDOUT','ENOENT','EACCES','EPERM','ENOBUFS','EBADF','EIO','EBUSY','native-exit'];
const custodyStages=['request','parent-identity','native-compiler','native-file','native-public-git-directories','native-private-child-file','native-private-child-files','native-files','native-artifact-files','native-empty-files','native-create-directory','native-write-private-file','native-queues','queue-interpreter','queue-ancestor','queue-wrapper','queue-completeness'];
function inspectionFailureDiagnostic(line,category,prefix='GitHub release rejected',depth=0){
 const start='Release inspection failure: ';need(category==='inspection-incomplete'&&line.startsWith(start)&&Buffer.byteLength(line+'\n')<=3584);
 const raw=line.slice(start.length),row=JSON.parse(raw);
 const detail=['nativeCode','custodyStage','primaryFailure'].some(key=>Object.hasOwn(row,key));
 const coordinate=Object.hasOwn(row,'scannerLine');
 closed(row,['kind','operation','phase','errorClass',...(detail?['nativeCode','custodyStage','primaryFailure']:[]),...(coordinate?['scannerLine']:[])]);need(JSON.stringify(row)===raw&&row.kind==='aglit-release-inspection-failure-v1');
 if(coordinate)need(!detail&&row.operation==='python-scanner'&&Number.isSafeInteger(row.scannerLine)&&row.scannerLine>0&&row.scannerLine<=1000000);
 need(detail?depth===0&&row.operation==='source-custody'&&closePhases.includes(row.phase):Buffer.byteLength(line+'\n')<=1024);
 const python=['OSError','FileNotFoundError','PermissionError','ValueError','TypeError','KeyError','IndexError','RuntimeError','TimeoutError','ConnectionError','ConnectionResetError','EOFError','UnicodeDecodeError','MemoryError','OverflowError','StructError','BadZipFile','BadGzipFile','JSONDecodeError','TimeoutExpired','CalledProcessError','AttributeError','AssertionError','NameError','UnboundLocalError','Other'];
 const native=['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError','Other'];
 if(row.operation==='python-scanner')need(['arguments','source-configuration','zip-inspection','package-binding','installer-inspection','native-elicitation','asset-hash','blockmap-inspection','receipt'].includes(row.phase)&&python.includes(row.errorClass));
 else need((row.operation==='source-custody'&&['prepare','close',...closePhases].includes(row.phase)||row.operation==='guardian-process'&&['launch','execution'].includes(row.phase))&&native.includes(row.errorClass));
 if(detail){
  need((row.nativeCode===null||custodyCodes.includes(row.nativeCode))&&(row.custodyStage===null||custodyStages.includes(row.custodyStage)));
  if(row.primaryFailure!==null){need(typeof row.primaryFailure==='string'&&Buffer.byteLength(row.primaryFailure)<=2048);const primary=primaryInspectionFailure(row.primaryFailure,prefix);need(primary&&primary.stderr===row.primaryFailure);}
 }
 return start+JSON.stringify({kind:row.kind,operation:row.operation,phase:row.phase,errorClass:row.errorClass,...(detail?{nativeCode:row.nativeCode,custodyStage:row.custodyStage,primaryFailure:row.primaryFailure}:{}),...(coordinate?{scannerLine:row.scannerLine}:{})})+'\n';
}
function annotateInspectionFailure(error,script,operation,phase,cause=error,primaryFailure=null){
 try{
  const known=['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError'];
  const name=cause?.name,errorClass=known.includes(name)?name:'Other';
  const detail=operation==='source-custody'&&closePhases.includes(phase),prefix=script==='scan-public-native-guest.py'?'Native guest privacy rejected':'GitHub release rejected';
  const match=/^Native Windows build custody unavailable \((ETIMEDOUT|ENOENT|EACCES|EPERM|ENOBUFS|native-exit)(?:: ([a-z-]+))?\)$/.exec(typeof cause?.message==='string'?cause.message:'');
  const nativeCode=match?match[1]:custodyCodes.includes(cause?.code)?cause.code:null,custodyStage=match&&custodyStages.includes(match[2])?match[2]:null;
  const primary=primaryFailure&&primaryInspectionFailure(primaryFailure.stderr,prefix);
  const line='Release inspection failure: '+JSON.stringify({kind:'aglit-release-inspection-failure-v1',operation,phase,errorClass,...(detail?{nativeCode,custodyStage,primaryFailure:primary&&Buffer.byteLength(primary.stderr)<=2048?primary.stderr:null}:{})});
  const diagnostic=inspectionFailureDiagnostic(line,'inspection-incomplete',prefix);
  const stderr=Buffer.from(diagnostic+prefix+': inspection-incomplete\n');need(stderr.length<=4096);
  Object.defineProperty(error,'stderr',{value:stderr,writable:true,configurable:true});
 }catch{/* Diagnostics cannot replace the original exception. */}
}
function primaryInspectionFailure(stderr,prefix){
 const primary=parseInspectionFailure(stderr,prefix,1);if(!primary)return null;
 if(primary.diagnostic?.startsWith('Release inspection failure: ')){
  const row=JSON.parse(primary.diagnostic.slice('Release inspection failure: '.length));if(row.operation==='source-custody')return null;
 }
 return primary;
}
function parseInspectionFailure(stderr,prefix='GitHub release rejected',depth=0){
 try{
  need(['GitHub release rejected','Native guest privacy rejected'].includes(prefix));
  const text=Buffer.isBuffer(stderr)?stderr.toString('utf8'):stderr;need(typeof text==='string'&&Buffer.byteLength(text)<=4096);
  const lines=text.trimEnd().split(/\r?\n/),last=lines.pop(),match=new RegExp('^'+prefix+': ([a-z0-9-]{1,64})$').exec(last);need(match&&lines.length<=2);
  const category=match[1];let diagnostic=null;
  const electron=lines[0]?.startsWith('Windows Electron proof failure: ')?windowsElectronFailureDiagnostic(lines.shift(),category):null;need(lines.length<=1);
  if(lines.length&&lines[0].startsWith('Windows guardian failure: ')){
   diagnostic=guardianFailureDiagnostic(lines[0],category);
  }else if(lines.length&&lines[0].startsWith('Release member rejection: ')){
   diagnostic=memberRejectionDiagnostic(lines[0],category);
  }else if(lines.length&&lines[0].startsWith('Release inspection failure: ')){
   diagnostic=inspectionFailureDiagnostic(lines[0],category,prefix,depth);
  }else if(lines.length){
   const start='Public npm source failure: ';need(category==='public-npm-proof-unavailable'&&lines[0].startsWith(start));
   const raw=lines[0].slice(start.length);need(Buffer.byteLength(lines[0]+'\n')<=1024);const row=JSON.parse(raw);
   closed(row,['kind','package','version','line','errorClass','causeClass','httpStatus','fetches','fetchedBytes','expandedBytes','entries','deadlineExpired']);
   need(JSON.stringify(row)===raw&&row.kind==='aglit-public-npm-source-failure-v1');
   const classes=new Set(['ProofUnavailable','HTTPError','URLError','TimeoutError','ConnectionError','ConnectionResetError','OSError','SSLError','SSLCertVerificationError','ReadError','CompressionError','EOFError','UnicodeDecodeError','ValueError','KeyError','Other']);
   need(classes.has(row.errorClass)&&(row.causeClass===null||classes.has(row.causeClass)));
   need(row.package===null&&row.version===null||typeof row.package==='string'&&/^(?:@[a-z0-9][a-z0-9._-]{0,127}\/)?[a-z0-9][a-z0-9._-]{0,127}$/.test(row.package)&&typeof row.version==='string'&&row.version.length<=128&&/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(row.version));
   const bounded=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
   need(bounded(row.line,1000000)&&bounded(row.fetches,1024)&&bounded(row.fetchedBytes,2*1024**3+1024**2)&&bounded(row.expandedBytes,10*1024**3)&&bounded(row.entries,150001)&&typeof row.deadlineExpired==='boolean');
   need(row.httpStatus===null||row.errorClass==='HTTPError'&&Number.isSafeInteger(row.httpStatus)&&row.httpStatus>=100&&row.httpStatus<=599);
   diagnostic=start+JSON.stringify({kind:row.kind,package:row.package,version:row.version,line:row.line,errorClass:row.errorClass,causeClass:row.causeClass,httpStatus:row.httpStatus,fetches:row.fetches,fetchedBytes:row.fetchedBytes,expandedBytes:row.expandedBytes,entries:row.entries,deadlineExpired:row.deadlineExpired})+'\n';
  }
  const combined=(electron||'')+(diagnostic||'');return{category,diagnostic:combined||null,stderr:combined+prefix+': '+category+'\n'};
 }catch{return null;}
}
const sourceNames=[SELF,'scripts/deploy/package-release-inputs.cjs','scripts/deploy/public-electron-windows-provenance.cjs','scripts/deploy/public-electron-windows-provenance.json',
 'scripts/deploy/customer-controller-windows-custody.cjs','scripts/deploy/customer-controller-windows-custody.schema.json',
 'scripts/deploy/pipeline-resource-windows-occurrence.cjs','scripts/deploy/windows-electron-inspection.schema.json',
 'scripts/deploy/windows_electron_inspection.py','scripts/deploy/public_electron_windows_sources.py',
 'scripts/deploy/scan-github-release.py','scripts/deploy/scan-public-native-guest.py','scripts/deploy/inspect-shared-release-zip.py',
 'scripts/deploy/asar-closed-inventory.py','scripts/deploy/public_vendor_provenance.py','scripts/deploy/public_node_provenance.py',
 'scripts/deploy/public-vendor-provenance-windows.json','scripts/deploy/public-anthropic-windows-provenance.json','scripts/deploy/public_zip_envelope.py',
 'scripts/deploy/public_windows_runtime_provenance.py','scripts/deploy/public-windows-runtime-provenance.json',
 'scripts/deploy/public_nsis_windows_provenance.py','scripts/deploy/public-nsis-windows-provenance.json',
 'scripts/deploy/public_sdk_source_provenance.py','scripts/deploy/public-sdk-source-provenance.json',
 'scripts/deploy/public_dotnet_component_provenance.py','scripts/deploy/public-dotnet-component-provenance-windows.json',
 'scripts/deploy/public_codex_windows_provenance.py','scripts/deploy/public-codex-windows-provenance.json',
 'scripts/deploy/public_renderer_literal_provenance.py','scripts/deploy/public_owned_source_occurrences.py','scripts/deploy/public-owned-source-occurrences.json',
 'scripts/deploy/native_elicitation_contract.py','scripts/deploy/verify-native-elicitation.cjs',
 'scripts/deploy/public_technical_literal_provenance.py','scripts/deploy/public-technical-literal-provenance.json',
 'scripts/deploy/public_api_route_provenance.py','scripts/deploy/public_npm_provenance.py'];
require('./package-release-inputs.cjs').assertWindowsToolInputCoverage(sourceNames);
function checkedArgs(script,args){
 need(process.platform==='win32'&&Array.isArray(args)&&args.every(v=>typeof v==='string'&&v.length<=4096&&!/[\x00-\x1f\x7f]/.test(v)));
 if(script==='scan-github-release.py')need((args.length===5||args.length===6&&args[5]==='--allow-unsigned-windows')&&path.isAbsolute(args[0])&&['desktop-app','host-app'].includes(args[1])&&args[2]==='win'&&/^\d+\.\d+\.\d+$/.test(args[3])&&/^[a-f0-9]{40}$/.test(args[4]));
 else need(script==='scan-public-native-guest.py'&&args.length===3&&path.isAbsolute(args[0])&&args[1]==='win'&&/^[a-f0-9]{40}$/.test(args[2]));
 return args[script==='scan-github-release.py'?4:2];
}
const environment=given=>{
 const env=Object.fromEntries(['PATH','SystemRoot','ProgramFiles','TEMP','TMP','TMPDIR','LANG','LC_ALL','AGLIT_NATIVE_ELICITATION_TYPESCRIPT'].filter(k=>given[k]!==undefined).map(k=>[k,given[k]]));
 env.PATH=path.dirname(process.execPath)+path.delimiter+(env.PATH||'');return env;
};
// Import only the original verifier tool and its pinned parser here. No
// artifact/app methods run; the final source-bound 27-case gate stays mandatory.
function elicitationPrerequisite(script,env){
 const code='try{require(process.argv[1])}catch{process.exitCode=3}';let result,node;
 // Match the final Python gate's clean-PATH interpreter selection, rather than
 // assuming the publisher's own Node executable is the selected verifier Node.
 try{
  const selected=spawnSync('python',['-I','-B','-c',"import json,shutil;print(json.dumps(shutil.which('node')))"],{cwd:ROOT,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:15000,maxBuffer:4096});
  need(!selected.error&&selected.status===0&&!selected.signal&&!selected.stderr&&typeof selected.stdout==='string'&&Buffer.byteLength(selected.stdout)<=4096);
  node=JSON.parse(selected.stdout);need(typeof node==='string'&&path.isAbsolute(node));
 }catch(cause){const error=Error('Native elicitation verifier interpreter unavailable');annotateInspectionFailure(error,script,'guardian-process','execution',cause);throw error;}
 try{result=spawnSync(node,['--max-old-space-size=128','-e',code,path.join(ROOT,'scripts/deploy/verify-native-elicitation.cjs')],{cwd:ROOT,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:15000,maxBuffer:4096});}
 catch(cause){const error=Error('Native elicitation verifier prerequisite unavailable');annotateInspectionFailure(error,script,'guardian-process','launch',cause);throw error;}
 if(!result.error&&result.status===0&&!result.signal&&!result.stdout&&!result.stderr)return;
 const error=Error('Native elicitation verifier prerequisite unavailable');
 if(!result.error&&result.status===3&&!result.signal&&!result.stdout&&!result.stderr){
  Object.defineProperty(error,'stderr',{value:Buffer.from('GitHub release rejected: native-elicitation-verifier\n'),writable:true,configurable:true});
 }else annotateInspectionFailure(error,script,'guardian-process','execution',result.error||error);
 throw error;
}
// Match the scanner's existing full-7-Zip availability requirement before the
// expensive ZIP pass. This is not an installer/payload proof or a tool substitute.
function archivePrerequisite(script,args,options){
 if(script!=='scan-github-release.py')return;
 checkedArgs(script,args);need(options&&Object.keys(options).every(key=>['env','input'].includes(key)));
 const env=environment(options.env||process.env);
 const code="import os,pathlib,shutil,sys; program=shutil.which('7z') or str(pathlib.Path(os.environ.get('ProgramFiles','C:/Program Files'),'7-Zip/7z.exe')); sys.exit(0 if pathlib.Path(program).is_file() else 3)";
 let result;
 try{result=spawnSync('python',['-I','-B','-c',code],{cwd:ROOT,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:30000,maxBuffer:4096});}
 catch(cause){const error=Error('Native Windows archive prerequisite unavailable');annotateInspectionFailure(error,script,'guardian-process','launch',cause);throw error;}
 if(!result.error&&result.status===0&&!result.signal&&!result.stdout&&!result.stderr)return;
 const error=Error('Native Windows archive prerequisite unavailable');
 if(!result.error&&result.status===3&&!result.signal&&!result.stdout&&!result.stderr){
  Object.defineProperty(error,'stderr',{value:Buffer.from('GitHub release rejected: native-7zip-required\n'),writable:true,configurable:true});
 }else annotateInspectionFailure(error,script,'guardian-process','execution',result.error||error);
 throw error;
}
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':');
function prepareOriginal(script,args,options){
 checkedArgs(script,args);need(options&&Object.keys(options).every(key=>['env','input'].includes(key))&&Buffer.byteLength(options.input||'')<=16*1024**2);
 const custody=require('./customer-controller-windows-custody.cjs');
 const gitArgs={cwd:ROOT,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:8*1024**2};
 const git=args=>execFileSync('git',['--no-replace-objects',...args],gitArgs);
 const source=git(['rev-parse','HEAD']).toString().trim();need(/^[a-f0-9]{40}$/.test(source));
 const status=()=>git(['status','--porcelain','--untracked-files=no']).toString();
 const originalStatus=status(),changed=git(['diff','--name-only','-z','HEAD']).toString().split('\0').filter(Boolean);
 let publicationSource;
 if(originalStatus.trim()){
  // Only a real pre-build staging selection may reuse newer, committed
  // publication tools. The shared admission checks every changed path and byte
  // against pushed dev-swarm, retaining the original product HEAD and held snapshots.
  const publication=require('./npm-desktop-runtime-release.cjs');
  const selection=publication.stagingSelection(source);selection.assertUnchanged();
  const unchanged=publication.capturePublicationSource(ROOT,source,ROOT,true);
  publicationSource=()=>{selection.assertUnchanged();unchanged();need(status()===originalStatus);};
  publicationSource();
 }
 const common=git(['rev-parse','--path-format=absolute','--git-common-dir']).toString().trim();need(!fs.existsSync(path.join(common,'info/grafts')));
 const names=sourceNames.map(name=>path.join(ROOT,name)),bytes=custody.heldPublicWindowsBatch(names,1048576),files={};
 for(const [index,name]of sourceNames.entries()){if(!publicationSource||!changed.includes(name))need(bytes[index].equals(git(['show',source+':'+name])));files[name]=bytes[index];}
 const runtime=custody.admitWindowsArtifactFiles([process.execPath])[0];need(runtime.bytes>0&&runtime.bytes<=134217728);
 const held=[];
 try{
 for(const name of [...names,process.execPath]){const before=fs.lstatSync(name);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1);const fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);held.push({name,before,fd});need(stamp(fs.fstatSync(fd))===stamp(before));}
 let closePhase='close-source-head';
 const recheck=()=>{
  closePhase='close-source-head';need(git(['rev-parse','HEAD']).toString().trim()===source);
  closePhase='close-source-clean';if(publicationSource)publicationSource();else need(!status().trim());
  closePhase='close-source-batch';const actual=custody.heldPublicWindowsBatch(names,1048576);
  closePhase='close-source-bytes';for(let i=0;i<actual.length;i++)need(actual[i].equals(bytes[i]));
  closePhase='close-runtime-proof';need(JSON.stringify(custody.admitWindowsArtifactFiles([process.execPath])[0])===JSON.stringify(runtime));
  for(const row of held){
   closePhase=row.name===process.execPath?'close-runtime-fd':'close-source-fd';need(stamp(fs.fstatSync(row.fd))===stamp(row.before));
   closePhase=row.name===process.execPath?'close-runtime-path':'close-source-path';need(stamp(fs.lstatSync(row.name))===stamp(row.before));
  }
 };
 let closed=false;const close=()=>{if(closed)return;closed=true;let failure;try{recheck();}catch(error){error.inspectionClosePhase=closePhase;failure=error;}finally{for(const row of held)try{fs.closeSync(row.fd);}catch(error){if(!failure){error.inspectionClosePhase='close-fd';failure=error;}}}if(failure)throw failure;};
 const data={kind:'aglit-windows-release-inspector-bootstrap-v1',root:ROOT,script,args,input:Buffer.from(options.input||'').toString('base64'),files:Object.fromEntries(Object.entries(files).map(([name,body])=>[name,body.toString('base64')]))};
 const input=Buffer.from(JSON.stringify(data));need(input.length<=24*1024**2);
 const env=environment(options.env||process.env);
 if(script==='scan-github-release.py'&&args[1]==='desktop-app'&&process.env.AGLIT_PIPELINE_RUN_ID)
  env.AGLIT_INSPECTION_RESERVE_BYTES=String(require('./pipeline-disk-budget.cjs').RUNNING_RESERVE_BYTES);
 return {input,env,close};
 }catch(error){for(const row of held)fs.closeSync(row.fd);throw error;}
}
function prepare(script,args,options){
 archivePrerequisite(script,args,options);let owned;
 try{owned=prepareOriginal(script,args,options);}
 catch(error){annotateInspectionFailure(error,script,'source-custody','prepare');throw error;}
 try{
  if(script==='scan-github-release.py'&&args[1]==='desktop-app')elicitationPrerequisite(script,environment(owned.env));
 }catch(error){
  try{owned.close();}catch(cause){annotateInspectionFailure(cause,script,'source-custody',closePhases.includes(cause.inspectionClosePhase)?cause.inspectionClosePhase:'close',cause,error);throw cause;}
  throw error;
 }
 return {...owned,close(){try{return owned.close();}catch(error){annotateInspectionFailure(error,script,'source-custody',closePhases.includes(error.inspectionClosePhase)?error.inspectionClosePhase:'close');throw error;}}};
}
// This bootstrap executes the exact admitted guardian/custody buffers. It reads
// no module or packet source by reopening a candidate or caller-selected path.
const BOOTSTRAP=String.raw`const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');let n=0,chunks=[],b=Buffer.alloc(65536),c;while((c=fs.readSync(0,b,0,b.length,null))){n+=c;if(n>25165824)throw Error('bound');chunks.push(Buffer.from(b.subarray(0,c)));}const v=JSON.parse(Buffer.concat(chunks).toString());if(v.kind!=='aglit-windows-release-inspector-bootstrap-v1'||!path.isAbsolute(v.root))throw Error('frame');const cache=new Map(),core=new Set(['node:fs','node:path','node:os','node:crypto','node:child_process','node:events','node:vm']);function load(id){if(cache.has(id))return cache.get(id).exports;const text=v.files[id];if(typeof text!=='string')throw Error('source');const bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)throw Error('source');const m={exports:{}};cache.set(id,m);if(id.endsWith('.json'))m.exports=JSON.parse(bytes);else{const r=name=>{if(core.has(name))return require(name);if(!name.startsWith('./'))throw Error('module');return load(path.posix.normalize(path.posix.join(path.posix.dirname(id),name)));};vm.runInThisContext('(function(module,exports,require,__filename,__dirname){'+bytes.toString('utf8')+'\n})',{filename:id})(m,m.exports,r,path.join(v.root,id),path.dirname(path.join(v.root,id)));}return m.exports;}load('scripts/deploy/windows-release-inspector.cjs').guardian(v).catch(()=>{process.stderr.write((v.script==='scan-public-native-guest.py'?'Native guest privacy rejected: ':'GitHub release rejected: ')+'windows-electron-provenance-unavailable'+String.fromCharCode(10));process.exitCode=1;});`;
// Full Windows release inspection scans both ZIP and extracted NSIS payload.
// The measured first pass took 42m40s; budget both complete passes plus custody
// and extraction, without skipping any bytes. ZIP-only guest inspection retains
// its existing 60-minute outer / 59-minute guardian bounds.
const FULL_SCAN_TIMEOUT_MS=7200000, ZIP_SCAN_TIMEOUT_MS=3600000;
function inspectSync(script,args,options={}){
 const owned=prepare(script,args,options);let result,failure;
 try{
  result=spawnSync(process.execPath,['-e',BOOTSTRAP],{cwd:ROOT,env:owned.env,input:owned.input,encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:script==='scan-github-release.py'?FULL_SCAN_TIMEOUT_MS:ZIP_SCAN_TIMEOUT_MS,maxBuffer:4*1024**2});
  if(result.error||result.status!==0){failure=Error('Native Windows release inspection rejected');failure.stderr=Buffer.from(result.stderr||'');if(result.error)annotateInspectionFailure(failure,script,'guardian-process','execution',result.error);}
 }catch(error){annotateInspectionFailure(error,script,'guardian-process','launch');failure=error;}
 try{owned.close();}catch(error){annotateInspectionFailure(error,script,'source-custody',closePhases.includes(error.inspectionClosePhase)?error.inspectionClosePhase:'close',error,failure);throw error;}
 if(failure)throw failure;
 need(!result.stderr);return result.stdout;
}
function spawnInspector(script,args,options={}){
 const owned=prepare(script,args,options);let child;
 try{child=spawn(process.execPath,['-e',BOOTSTRAP],{cwd:ROOT,env:owned.env,stdio:['pipe','pipe','pipe'],windowsHide:true});child.once('error',()=>{});child.stdin.on('error',()=>{});child.stdin.end(owned.input);}
 catch(error){annotateInspectionFailure(error,script,'guardian-process','launch');owned.close();throw error;}
 return {child,close:owned.close};
}
class Reader{
 constructor(stream){this.stream=stream;this.iterator=stream[Symbol.asyncIterator]();this.pending=Buffer.alloc(0);}
 async read(size,eof=false){need(Number.isSafeInteger(size)&&size>=0&&size<=65536);const chunks=[];let left=size;while(left){if(!this.pending.length){const next=await this.iterator.next();if(next.done){need(eof&&left===size);return null;}this.pending=next.value;}const take=Math.min(left,this.pending.length);chunks.push(this.pending.subarray(0,take));this.pending=this.pending.subarray(take);left-=take;}return Buffer.concat(chunks,size);}
}
async function write(stream,bytes){
 need(!stream.destroyed&&!stream.errored&&!stream.writableEnded&&!stream.writableFinished);
 await new Promise((resolve,reject)=>{let settled=false;const finish=error=>{if(settled)return;settled=true;stream.removeListener('error',onError);stream.removeListener('close',onClose);error?reject(error):resolve();};const onError=()=>finish(Error('Owned inspection pipe failed'));const onClose=()=>finish(Error('Owned inspection pipe closed'));stream.once('error',onError);stream.once('close',onClose);try{stream.write(bytes,error=>finish(error));}catch(error){finish(error);}});
 need(!stream.destroyed&&!stream.errored);
}
async function jsonFrame(stream,value){const body=Buffer.from(JSON.stringify(value));need(body.length<=65536);const size=Buffer.alloc(4);size.writeUInt32LE(body.length);await write(stream,size);await write(stream,body);}
const ENGINE_BOOTSTRAP=String.raw`const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const source=fs.readFileSync(3),packet=fs.readFileSync(4);if(source.length>1048576||packet.length>65536)throw Error('bound');process.argv=[process.execPath,'admitted-windows-electron-engine'];const directory='public-proof',m={exports:{}};const r=name=>{if(name==='node:fs')return{readFileSync:p=>{if(p!==path.join(directory,'public-electron-windows-provenance.json'))throw Error('packet');return packet;}};if(['node:path','node:crypto','node:vm'].includes(name))return require(name);throw Error('module');};r.main=m;vm.runInThisContext('(function(module,exports,require,__dirname){'+source.toString('utf8')+'\n})',{filename:'admitted-windows-electron-engine'})(m,m.exports,r,directory);`;
async function guardian(value){
 const state={phase:'bootstrap',sequence:0,requestBytes:0,first:null};
 state.fail=(phase,error=null,end=null)=>{if(!state.first){const known=['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError'];state.first={kind:'aglit-windows-guardian-failure-v1',phase,sequence:state.sequence,requestBytes:state.requestBytes,errorClass:known.includes(error?.name)?error.name:'Other',exitCode:Number.isSafeInteger(end?.code)&&end.code>=-2147483648&&end.code<=4294967295?end.code:null,signal:guardianSignals.includes(end?.signal)?end.signal:null};}};
 try{return await runGuardian(value,state);}catch(error){
  state.fail(state.phase,error);
  try{process.stderr.write(guardianFailureDiagnostic('Windows guardian failure: '+JSON.stringify(state.first),'windows-electron-provenance-unavailable'));}catch{/* Preserve the original failure. */}
  throw error;
 }
}
async function runGuardian(value,state){
 closed(value,['kind','root','script','args','input','files']);need(value.kind==='aglit-windows-release-inspector-bootstrap-v1'&&value.root===ROOT);const source=checkedArgs(value.script,value.args);
 closed(value.files,sourceNames);const files=Object.fromEntries(Object.entries(value.files).map(([name,text])=>{need(typeof text==='string');const bytes=Buffer.from(text,'base64');need(bytes.length>0&&bytes.length<=1048576&&bytes.toString('base64')===text);return[name,bytes];}));
 const protocol=JSON.parse(files['scripts/deploy/windows-electron-inspection.schema.json']).properties;
 const policy=Object.fromEntries(Object.entries(protocol).map(([name,rule])=>[name,rule.const]));
 const custody=require('./customer-controller-windows-custody.cjs'),occurrence=require('./pipeline-resource-windows-occurrence.cjs');
 state.phase='runtime-admission';
 const runtime=custody.admitWindowsArtifactFiles([process.execPath])[0],parent=occurrence.identity(process.ppid);
 const env=environment(process.env),nonce=crypto.randomBytes(32).toString('hex');let python,engine,pythonClosed,engineClosed,failed=false,finished=false,timer,watchdog;
 const stop=(phase=state.phase,error=null,end=null)=>{state.fail(phase,error,end);failed=true;if(engine&&!engine.killed)engine.kill();if(python&&!python.killed)python.kill();};
 const input=Buffer.from(value.input,'base64');need(input.length<=16*1024**2&&input.toString('base64')===value.input);
 try{
  state.phase='python-launch';
  const reserve=process.env.AGLIT_INSPECTION_RESERVE_BYTES;
  if(reserve!==undefined){need(/^[1-9][0-9]{0,15}$/.test(reserve));env.AGLIT_INSPECTION_RESERVE_BYTES=reserve;}
  python=spawn('python',['-I','-B',path.join(ROOT,'scripts/deploy',value.script),...value.args],{cwd:ROOT,env,stdio:['pipe','pipe','pipe','pipe','pipe'],windowsHide:true});
  let output=[],errors=[],outputBytes=0,errorBytes=0;
  python.stdout.on('data',chunk=>{outputBytes+=chunk.length;if(outputBytes>4*1024**2)stop('python-output-bound');else output.push(chunk);});
  python.stderr.on('data',chunk=>{errorBytes+=chunk.length;if(errorBytes>4096)stop('python-error-bound');else errors.push(chunk);});
  python.stdin.on('error',()=>{});python.stdio[4].on('error',()=>{});python.stdin.end(input);
  const closure=pythonClosed=new Promise(resolve=>{python.once('error',error=>{state.fail('python-launch',error);failed=true;});python.once('close',(code,signal)=>resolve({code,signal}));});
  timer=setTimeout(()=>stop('guardian-deadline'),(value.script==='scan-github-release.py'?FULL_SCAN_TIMEOUT_MS:ZIP_SCAN_TIMEOUT_MS)-60000);
  watchdog=setInterval(()=>{try{need(JSON.stringify(occurrence.identity(process.ppid))===JSON.stringify(parent));}catch(error){stop('parent-watchdog',error);}},15000);
  const onSignal=()=>stop(state.phase);process.once('SIGTERM',onSignal);process.once('SIGINT',onSignal);
  state.phase='hello';
  await jsonFrame(python.stdio[4],{kind:policy.helloKind,sourceCommit:source,nonce,guardianPid:process.pid,scannerPid:python.pid});
  const requests=(async()=>{const reader=new Reader(python.stdio[3]);for(let sequence=1;sequence<=policy.maximumRequests+1;sequence++){
   state.phase='request-header';state.sequence=sequence;state.requestBytes=0;
   const size=await reader.read(4,true);if(size===null)return;need(sequence<=policy.maximumRequests);const headerSize=size.readUInt32LE();need(headerSize>0&&headerSize<=policy.maximumHeaderBytes);
   const header=JSON.parse((await reader.read(headerSize)).toString('utf8'));closed(header,['kind','sequence','nonce','bytes']);need(header.kind===policy.requestKind&&header.sequence===sequence&&header.nonce===nonce&&Number.isSafeInteger(header.bytes)&&header.bytes>0&&header.bytes<=policy.maximumFrameBytes);
   state.requestBytes=header.bytes;state.phase='request-custody';
   need(!failed&&JSON.stringify(custody.admitWindowsArtifactFiles([process.execPath])[0])===JSON.stringify(runtime));
   state.phase='engine-launch';
   engine=spawn(process.execPath,['--max-old-space-size=2048','-e',ENGINE_BOOTSTRAP],{cwd:ROOT,env,stdio:['pipe','pipe','pipe','pipe','pipe'],windowsHide:true});
   engine.stdin.on('error',()=>{});engine.stdio[3].on('error',()=>{});engine.stdio[4].on('error',()=>{});engine.stdio[3].end(files['scripts/deploy/public-electron-windows-provenance.cjs']);engine.stdio[4].end(files['scripts/deploy/public-electron-windows-provenance.json']);
   let result=[],stderr=[],bytes=0,errBytes=0,bad=false;
   engine.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>policy.maximumResponseBytes){state.fail('engine-output-bound');bad=true;engine.kill();}else result.push(chunk);});
   engine.stderr.on('data',chunk=>{errBytes+=chunk.length;if(errBytes>4096){state.fail('engine-error-bound');bad=true;engine.kill();}else stderr.push(chunk);});
   const actual=engine,closedChild=engineClosed=new Promise(resolve=>{actual.once('error',error=>{state.fail('engine-launch',error);bad=true;});actual.once('close',(code,signal)=>resolve({code,signal}));});
   const deadline=setTimeout(()=>{state.fail('engine-deadline');bad=true;actual.kill();},180000);
   try{state.phase='engine-input';let remaining=header.bytes;while(remaining){const chunk=await reader.read(Math.min(65536,remaining));await write(actual.stdin,chunk);remaining-=chunk.length;}actual.stdin.end();state.phase='engine-close';const end=await closedChild;if(bad||failed||end.code!==0||end.signal||bytes<=0||errBytes!==0)state.fail('engine-close',null,end);need(!bad&&!failed&&end.code===0&&!end.signal&&bytes>0&&errBytes===0);state.phase='engine-response';const proof=JSON.parse(Buffer.concat(result).toString('utf8'));await jsonFrame(python.stdio[4],{kind:policy.responseKind,sequence,nonce,proof});}
   finally{clearTimeout(deadline);if(actual.exitCode===null&&!actual.signalCode){actual.kill();await closedChild;}engine=undefined;engineClosed=undefined;}
  }})();
  requests.catch(error=>stop(state.phase,error));
  const end=await closure;await requests;state.phase='python-close';if(failed||end.signal)state.fail('python-close',null,end);need(!failed&&!end.signal);
  if(end.code!==0){const failure=parseInspectionFailure(Buffer.concat(errors),value.script==='scan-public-native-guest.py'?'Native guest privacy rejected':'GitHub release rejected');need(failure);process.stderr.write(failure.stderr);process.exitCode=1;finished=true;return;}
  state.phase='final-runtime-custody';
  need(JSON.stringify(custody.admitWindowsArtifactFiles([process.execPath])[0])===JSON.stringify(runtime));
  state.phase='final-stderr';need(errorBytes===0);process.stdout.write(Buffer.concat(output));finished=true;
 }catch(error){state.fail(state.phase,error);throw error;}finally{clearTimeout(timer);clearInterval(watchdog);if(!finished)stop();await Promise.allSettled([pythonClosed,engineClosed].filter(Boolean));}
}
module.exports={inspectSync,spawnInspector,guardian,parseInspectionFailure};
