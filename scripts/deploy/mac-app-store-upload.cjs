'use strict';
// Exact native MAS upload only. No version PATCH, build attachment, review or release.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const appId='6754395814',bundleId='ai.aglit.mobile';
const need=value=>{if(!value)throw Error('Exact Mac App Store upload is unconfirmed; preserve original artifacts and inspect Apple processing');};
const id=value=>typeof value==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(value);
async function observeBuild(request,candidate){
 const query=new URLSearchParams({'filter[app]':appId,'filter[version]':candidate.build,'filter[preReleaseVersion.platform]':'MAC_OS',include:'preReleaseVersion','fields[builds]':'version,processingState,expired,preReleaseVersion','fields[preReleaseVersions]':'version,platform',limit:'200'});
 const result=await request('/v1/builds?'+query);
 need(Array.isArray(result?.data)&&result.data.length<=200&&!result.links?.next&&(!result.meta?.paging||result.meta.paging.total===result.data.length));
 const rows=result.data.filter(row=>row?.attributes?.version===candidate.build);
 need(rows.length===result.data.length&&rows.length<=1);
 if(!rows.length)return null;
 const row=rows[0],pre=row.relationships?.preReleaseVersion?.data;
 const version=(result.included||[]).filter(value=>value.type==='preReleaseVersions'&&value.id===pre?.id);
 need(row.type==='builds'&&id(row.id)&&pre?.type==='preReleaseVersions'&&version.length===1&&version[0].attributes?.platform==='MAC_OS'&&version[0].attributes.version===candidate.version&&row.attributes.expired===false&&['PROCESSING','VALID','FAILED','INVALID'].includes(row.attributes.processingState));
 return {buildId:row.id,processingState:row.attributes.processingState};
}
async function admitApp(request){
 const app=(await request('/v1/apps/'+appId+'?fields[apps]=bundleId')).data;
 need(app?.type==='apps'&&app.id===appId&&app.attributes?.bundleId===bundleId);
}
async function admitStore(request,candidate,releaseTypes=['MANUAL','AFTER_APPROVAL']){
 need(Array.isArray(releaseTypes)&&releaseTypes.length>0&&releaseTypes.length<=2&&releaseTypes.every(value=>['MANUAL','AFTER_APPROVAL'].includes(value)));
 await admitApp(request);
 const query=new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,'fields[appStoreVersions]':'versionString,platform,releaseType',limit:'200'});
 const result=await request('/v1/apps/'+appId+'/appStoreVersions?'+query);
 need(Array.isArray(result?.data)&&result.data.length===1&&!result.links?.next);
 const version=result.data[0];need(version.type==='appStoreVersions'&&id(version.id)&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&releaseTypes.includes(version.attributes.releaseType));
}

// Version creation is metadata preparation only. Never attach a build, submit
// review or change an existing publication hold. An intent is a no-replay fence.
// The device-owned Pipeline admits the upload command. Its private source,
// native-input and signed-artifact custody is checked by verify before every
// request; the retired cloud resource lease is not a second command authority.
async function prepareStoreVersion({candidate,directory,account,request,verify}){
 need(candidate&&Object.keys(candidate).sort().join(',')==='appId,build,bundleId,file,sha256,sourceCommit,version'&&candidate.appId===appId&&candidate.bundleId===bundleId&&/^[a-f0-9]{40}$/.test(candidate.sourceCommit)&&/^[a-f0-9]{64}$/.test(candidate.sha256)&&/^\d+\.\d+\.\d+$/.test(candidate.version)&&/^[1-9][0-9]{0,3}$/.test(candidate.build)&&path.isAbsolute(candidate.file)&&candidate.file.endsWith('.pkg'));
 need(account&&Object.keys(account).sort().join(',')==='issuerId,keyId'&&/^[a-f0-9-]{36}$/i.test(account.issuerId)&&/^[A-Z0-9]{10}$/.test(account.keyId)&&typeof verify==='function'&&typeof request==='function');
 files.directory(directory,true);
 const intentFile=path.join(directory,'version-create-intent.json'),receiptFile=path.join(directory,'version-prepared.json');
 const binding={kind:'aglit-mac-store-version-preparation-v1',candidate,account,platform:'MAC_OS',releaseType:'MANUAL'};
 const bytes=Buffer.from(JSON.stringify(binding)+'\n'),intent=files.read(intentFile),receipt=files.read(receiptFile);
 if(intent)need(intent.bytes.equals(bytes));
 if(receipt)need(intent&&JSON.parse(receipt.bytes).binding&&JSON.stringify(JSON.parse(receipt.bytes).binding)===JSON.stringify(binding));
 const observe=async()=>{
  await verify();
  const app=(await request('/v1/apps/'+appId+'?fields[apps]=bundleId')).data;
  need(app?.type==='apps'&&app.id===appId&&app.attributes?.bundleId===bundleId);
  const result=await request('/v1/apps/'+appId+'/appStoreVersions?'+new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,'fields[appStoreVersions]':'versionString,platform,releaseType',limit:'200'}));
  need(Array.isArray(result?.data)&&result.data.length<=1&&!result.links?.next&&(!result.meta?.paging||result.meta.paging.total===result.data.length));
  const row=result.data[0];
  if(row)need(row.type==='appStoreVersions'&&id(row.id)&&row.attributes?.platform==='MAC_OS'&&row.attributes.versionString===candidate.version&&['MANUAL','AFTER_APPROVAL'].includes(row.attributes.releaseType));
  await verify();return row;
 };
 const finish=row=>{
  need(row&&row.attributes.releaseType==='MANUAL');
  const complete=Buffer.from(JSON.stringify({binding,versionId:row.id})+'\n');
  if(receipt)need(receipt.bytes.equals(complete));else files.exclusive(receiptFile,complete);
  return {versionId:row.id,releaseType:'MANUAL'};
 };
 let row=await observe();
 if(row){if(intent)return finish(row);need(!receipt);return {versionId:row.id,releaseType:row.attributes.releaseType,reused:true};}
 need(!intent&&!receipt); // Unknown previous POST is status-only, never replayed.
 const uploadIntent=files.read(path.join(directory,'upload-intent.json'));
 if(uploadIntent){
  need(uploadIntent.bytes.equals(Buffer.from(JSON.stringify(candidate)+'\n')));
  const receipt=files.read(path.join(directory,'uploaded-build.json'));
  const uploaded=receipt&&JSON.parse(receipt.bytes);
  need(uploaded?.kind==='aglit-mac-store-uploaded-build-v1'&&JSON.stringify(uploaded.candidate)===JSON.stringify(candidate)&&uploaded.processingState==='VALID');
  const beta=await observeBuild(request,candidate);
  need(beta?.processingState==='VALID'&&beta.buildId===uploaded.buildId);
 }
 // Apple permits a new Store version after the current version is available
 // for distribution. Leave the original submission and mutation receipts intact.
 const blockingStates=['WAITING_FOR_REVIEW','IN_REVIEW','PENDING_APPLE_RELEASE','PENDING_DEVELOPER_RELEASE','PROCESSING_FOR_APP_STORE'];
 await verify();
 const query=new URLSearchParams({'filter[platform]':'MAC_OS','filter[appStoreState]':blockingStates.join(','),
  'fields[appStoreVersions]':'versionString,platform,appStoreState',limit:'2'});
 const inventory=await request('/v1/apps/'+appId+'/appStoreVersions?'+query);
 await verify();
 need(Array.isArray(inventory?.data)&&inventory.data.length<=1&&!inventory.links?.next);
 const current=inventory.data[0];
 if(current){
  const attributes=current.attributes;
  need(current.type==='appStoreVersions'&&id(current.id)&&attributes?.platform==='MAC_OS'&&
   /^\d+(?:\.\d+){0,2}$/.test(attributes.versionString)&&blockingStates.includes(attributes.appStoreState));
  if(attributes.versionString!==candidate.version){
   const message='Mac App Store '+attributes.versionString+' is '+attributes.appStoreState+'. Waiting to prepare '+candidate.version+'.';
   throw Object.assign(Error(message),{code:'MAC_STORE_VERSION_PENDING'});
  }
 }
 row=await observe(); // Fresh zero rows and artifact custody before intent.
 if(row)return {versionId:row.id,releaseType:row.attributes.releaseType,reused:true};
 await verify();
 files.exclusive(intentFile,bytes); // fsync before the only external POST.
 const heldIntent=files.read(intentFile);need(heldIntent?.bytes.equals(bytes));
 try{
  await verify();files.unchanged(intentFile,heldIntent);
  await request('/v1/appStoreVersions',{method:'POST',body:JSON.stringify({data:{type:'appStoreVersions',attributes:{platform:'MAC_OS',versionString:candidate.version,releaseType:'MANUAL'},relationships:{app:{data:{type:'apps',id:appId}}}}})});
 }catch{throw Error('Mac Store version creation unconfirmed; preserve intent and inspect Apple, never replay POST');}
 row=await observe();
 return finish(row);
}

function altoolArguments(candidate,credential,validate=false){
 need(candidate.appId===appId&&candidate.bundleId===bundleId&&typeof candidate.file==='string'&&path.isAbsolute(candidate.file)&&candidate.file.endsWith('.pkg')&&/^\d+\.\d+\.\d+$/.test(candidate.version)&&/^[1-9][0-9]{0,3}$/.test(candidate.build));
 need(typeof credential.keyId==='string'&&/^[A-Z0-9]{10}$/.test(credential.keyId)&&typeof credential.issuerId==='string'&&/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(credential.issuerId)&&path.basename(credential.keyPath)==='AuthKey_'+credential.keyId+'.p8');
 return ['altool',...(validate?['--validate-app','--file',candidate.file,'-t','macos']:['--upload-package',candidate.file,'--type','macos','--apple-id',appId,'--bundle-id',bundleId,'--bundle-version',candidate.build,'--bundle-short-version-string',candidate.version]),'--apiKey',credential.keyId,'--apiIssuer',credential.issuerId,'--output-format','json'];
}
function resolveAltool(){
 const candidates=[];
 try{candidates.push(execFileSync('/usr/bin/xcrun',['--find','altool'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000,maxBuffer:4096}).trim());}catch{/* Command Line Tools may omit this standalone Apple upload client. */}
 for(const root of ['/Applications/Xcode.app',path.join(os.homedir(),'Applications/Xcode.app')])for(const leaf of ['ContentDeliveryServices.framework/Versions/A/Frameworks/AppStoreService.framework/Versions/A/Support/altool','ContentDelivery.framework/Versions/A/Resources/altool'])candidates.push(path.join(root,'Contents/SharedFrameworks',leaf));
 const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.mtimeNs,s.ctimeNs].map(String).join(':');
 for(const candidate of candidates){try{
  const executable=fs.realpathSync(candidate),before=fs.lstatSync(executable,{bigint:true});
  need(path.basename(executable)==='altool'&&before.isFile()&&before.nlink===1n&&before.size>32n&&before.size<33554432n&&[0n,BigInt(process.getuid())].includes(before.uid)&&!(before.mode&0o022n));
  execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple',executable],{stdio:['ignore','ignore','ignore'],timeout:120000});
  const verify=()=>{need(fs.realpathSync(candidate)===executable&&stamp(fs.lstatSync(executable,{bigint:true}))===stamp(before));};verify();return{executable,verify};
 }catch{/* Never pass credentials to an absent, changed or non-Apple client. */}}
 throw Error('Apple-signed altool is unavailable on the original runner');
}
function runAltool(candidate,credential,validate=false){
 need(process.platform==='darwin');
 const args=altoolArguments(candidate,credential,validate),client=resolveAltool();
 return new Promise((resolve,reject)=>{
  // Upload is outside the build lease. Own its complete native group and reuse
  // the canonical orphan watchdog; neither a signal nor leader exit is closure.
  const child=spawn(client.executable,args.slice(1),{detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,API_PRIVATE_KEYS_DIR:path.dirname(credential.keyPath)}});
  let bytes=0,stdout='',stderr='',stopped=false,killTimer,noticeTimer,watchdog,watchdogClosed=true,closed=false,groupClosed=!child.pid,settled=false,status,signal;
  const signals=['SIGINT','SIGTERM'];
  const alive=()=>{if(groupClosed)return false;try{process.kill(-child.pid,0);return true;}catch(error){if(error.code==='ESRCH'){groupClosed=true;return false;}return true;}};
  const signalGroup=name=>{if(!alive())return;try{process.kill(-child.pid,name);}catch{/* Keep custody until native absence is confirmed. */}};
  const failure=()=>Error('Apple native validation/upload did not confirm success; preserve its original intent');
  const stop=()=>{if(stopped)return;stopped=true;signalGroup('SIGTERM');killTimer=setTimeout(()=>signalGroup('SIGKILL'),5000);
   noticeTimer=setTimeout(()=>{if(alive())console.error('Apple native command closure is unconfirmed; its original owner is retained for native inspection.');},10000);
  };
  const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);clearTimeout(noticeTimer);clearInterval(poll);for(const name of signals)process.off(name,stop);child.off('error',stop);for(const [stream,handler]of consumers)stream.off('data',handler);};
  const finish=()=>{
   if(settled||!closed)return;
   if(alive()){stop();return;}
   // A live watchdog is also owned work. Let its normal group-absent poll close
   // it, then join its close event before this command can finish.
   if(!watchdogClosed)return;
   settled=true;cleanup();
   if(stopped||signal||!altoolSucceeded(status,stdout,stderr))reject(failure());else resolve();
  };
  const timer=setTimeout(stop,20*60*1000),poll=setInterval(finish,100);for(const name of signals)process.once(name,stop);
  const consumers=[[child.stdout,'stdout'],[child.stderr,'stderr']].map(([stream,name])=>{const consume=chunk=>{bytes+=chunk.length;if(bytes>1048576)stop();else if(!stopped){if(name==='stdout')stdout+=chunk.toString('utf8');else stderr+=chunk.toString('utf8');}};stream.on('data',consume);return [stream,consume];});
  child.once('error',stop);
  child.once('close',(code,reason)=>{closed=true;status=code;signal=reason;finish();});
  if(child.pid){
   try{
    watchdogClosed=false;
    watchdog=spawn(process.execPath,[path.join(__dirname,'../dev/process-owner-watchdog.js'),String(process.pid),String(child.pid)],{stdio:'ignore',detached:true});
    watchdog.once('error',stop);
    watchdog.once('close',(code,reason)=>{watchdogClosed=true;watchdog.off('error',stop);if(code!==0||reason)stop();finish();});
   }catch{watchdogClosed=true;stop();}
  }
 }).finally(()=>client.verify());
}
function altoolSucceeded(status,stdout,stderr){
 let parsed;try{parsed=JSON.parse(stdout);}catch{return false;}
 return status===0&&parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&typeof parsed['success-message']==='string'&&parsed['success-message'].length>0&&
  (!Object.hasOwn(parsed,'product-errors')||Array.isArray(parsed['product-errors'])&&parsed['product-errors'].length===0)&&
  (!Object.hasOwn(parsed,'errors')||Array.isArray(parsed.errors)&&parsed.errors.length===0)&&!/\bERROR:|UPLOAD FAILED/i.test(stdout+stderr);
}
async function upload({candidate,directory,verify,request,command,onObservation=()=>{},wait=()=>new Promise(resolve=>setTimeout(resolve,15000)),attempts=40}){
 need(candidate&&Object.keys(candidate).sort().join(',')==='appId,build,bundleId,file,sha256,sourceCommit,version'&&candidate.appId===appId&&candidate.bundleId===bundleId&&/^[a-f0-9]{40}$/.test(candidate.sourceCommit)&&/^[a-f0-9]{64}$/.test(candidate.sha256)&&Number.isInteger(attempts)&&attempts>0&&attempts<=80);
 const intentFile=path.join(directory,'upload-intent.json'),existing=files.read(intentFile),binding=JSON.stringify(candidate)+'\n';
 if(existing)need(existing.bytes.equals(Buffer.from(binding)));
 await verify();await admitApp(request);
 const initial=await observeBuild(request,candidate);
 if(!existing){
  need(initial===null);await command(true);await verify();await admitApp(request);
  need(await observeBuild(request,candidate)===null);
  files.exclusive(intentFile,binding); // Durable no-replay boundary, before provider mutation.
  try{await verify();await command(false);}catch{files.exclusive(path.join(directory,'upload-unconfirmed.json'),JSON.stringify({checkedAt:Date.now(),state:'unknown'})+'\n');throw Error('Mac App Store upload outcome is unknown; status-only inspection is required');}
 }
 for(let attempt=0;attempt<attempts;attempt++){
  await verify();const observed=attempt===0&&initial?initial:await observeBuild(request,candidate);
  files.exclusive(path.join(directory,'processing-'+require('node:crypto').randomUUID()+'.json'),JSON.stringify({checkedAt:Date.now(),...observed,processingState:observed?.processingState??'NOT_YET_VISIBLE'})+'\n');
  onObservation({store:'mac-app-store',version:candidate.version,build:candidate.build,processingState:observed?.processingState??'NOT_YET_VISIBLE'});
  if(observed?.processingState==='VALID')return observed;
  need(!observed||observed.processingState==='PROCESSING');
  if(attempt+1<attempts)await wait();
 }
 throw Error('Mac App Store build is still processing or not yet visible; original upload is retained and will not be repeated');
}
module.exports={appId,bundleId,prepareStoreVersion,admitStore,observeBuild,altoolArguments,altoolSucceeded,resolveAltool,runAltool,upload};
