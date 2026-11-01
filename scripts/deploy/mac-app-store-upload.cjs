'use strict';
// Exact native MAS upload only. No version PATCH, build attachment, review or release.
const path=require('node:path'),{spawn}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const appId='6826745396',bundleId='ai.aglit.desktop.store';
const need=value=>{if(!value)throw Error('Exact Mac App Store upload is unconfirmed; preserve original artifacts and inspect Apple processing');};
const id=value=>typeof value==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(value);
async function observeBuild(request,candidate){
 const query=new URLSearchParams({'filter[app]':appId,'filter[version]':candidate.build,include:'preReleaseVersion','fields[builds]':'version,processingState,expired,preReleaseVersion','fields[preReleaseVersions]':'version,platform',limit:'200'});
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
async function admitStore(request,candidate,releaseTypes=['MANUAL']){
 need(Array.isArray(releaseTypes)&&releaseTypes.length>0&&releaseTypes.length<=2&&releaseTypes.every(value=>['MANUAL','AFTER_APPROVAL'].includes(value)));
 const app=(await request('/v1/apps/'+appId+'?fields[apps]=bundleId')).data;
 need(app?.type==='apps'&&app.id===appId&&app.attributes?.bundleId===bundleId);
 const query=new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,'fields[appStoreVersions]':'versionString,platform,releaseType',limit:'200'});
 const result=await request('/v1/apps/'+appId+'/appStoreVersions?'+query);
 need(Array.isArray(result?.data)&&result.data.length===1&&!result.links?.next);
 const version=result.data[0];need(version.type==='appStoreVersions'&&id(version.id)&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&releaseTypes.includes(version.attributes.releaseType));
}
function altoolArguments(candidate,credential,validate=false){
 need(candidate.appId===appId&&candidate.bundleId===bundleId&&typeof candidate.file==='string'&&path.isAbsolute(candidate.file)&&candidate.file.endsWith('.pkg')&&/^\d+\.\d+\.\d+$/.test(candidate.version)&&/^[1-9][0-9]{0,3}$/.test(candidate.build));
 need(typeof credential.keyId==='string'&&/^[A-Z0-9]{10}$/.test(credential.keyId)&&typeof credential.issuerId==='string'&&/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(credential.issuerId)&&path.basename(credential.keyPath)==='AuthKey_'+credential.keyId+'.p8');
 return ['altool',...(validate?['--validate-app','--file',candidate.file,'-t','macos']:['--upload-package',candidate.file,'--platform','macos','--apple-id',appId,'--bundle-version',candidate.build,'--bundle-short-version-string',candidate.version]),'--apiKey',credential.keyId,'--apiIssuer',credential.issuerId,'--output-format','json'];
}
function runAltool(candidate,credential,validate=false){
 need(process.platform==='darwin');
 const args=altoolArguments(candidate,credential,validate);
 return new Promise((resolve,reject)=>{
  // Upload is outside the build lease. Own its complete native group and reuse
  // the canonical orphan watchdog; neither a signal nor leader exit is closure.
  const child=spawn('/usr/bin/xcrun',args,{detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,API_PRIVATE_KEYS_DIR:path.dirname(credential.keyPath)}});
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
 });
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
 await verify();await admitStore(request,candidate);
 const initial=await observeBuild(request,candidate);
 if(!existing){
  need(initial===null);await command(true);await verify();await admitStore(request,candidate);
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
module.exports={appId,bundleId,admitStore,observeBuild,altoolArguments,altoolSucceeded,runAltool,upload};
