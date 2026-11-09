#!/usr/bin/env node
'use strict';
// Review is metadata-only: use the exact completed native upload, never rebuild.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const upload=require('../../../scripts/deploy/mac-app-store-upload.cjs');
const compliance=require('../../../scripts/deploy/apple-subscription-review.cjs');
const root=path.resolve(__dirname,'../../..');
const id=value=>typeof value==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(value);
const need=(value,message)=>{if(!value)throw Error(message);};
const state=row=>row?.attributes?.appVersionState??row?.attributes?.appStoreState;
const pending=new Set(['WAITING_FOR_REVIEW','IN_REVIEW','PENDING_DEVELOPER_RELEASE','PENDING_APPLE_RELEASE','PROCESSING_FOR_DISTRIBUTION','READY_FOR_DISTRIBUTION','READY_FOR_SALE']);
const editable=new Set(['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','DEVELOPER_REJECTED','REJECTED','METADATA_REJECTED']);

async function waitForCancellation(read,submissionId,versionId){
 // Apple can spend several minutes processing a withdrawal.
 for(let attempt=0;attempt<120;attempt++){
  const submission=(await read('/v1/reviewSubmissions/'+submissionId)).data;
  need(submission?.id===submissionId&&submission.attributes?.platform==='MAC_OS','Original Mac review cancellation is unconfirmed');
  // Apple reports a processed withdrawal as COMPLETE with a Developer Rejected version.
  const submissionState=submission.attributes.state;
  if(['CANCELED','COMPLETE'].includes(submissionState)){
   const version=(await read('/v1/appStoreVersions/'+versionId+'?include=build')).data;
   if(submissionState==='COMPLETE'){
    need(state(version)==='DEVELOPER_REJECTED','Completed Mac review does not confirm withdrawal');
    return version;
   }
   if(editable.has(state(version)))return version;
  }else need(['WAITING_FOR_REVIEW','CANCELING'].includes(submissionState),'Original Mac review cancellation is unconfirmed');
  if(attempt<119)await delay(5000);
 }
 throw Error('Mac review cancellation is still pending; reconcile the original submission before retrying');
}

async function review({request,candidate,buildId,verify=async()=>{},authorize=async()=>{},intent=()=>{},preview=false,automaticPublication=false}){
 need(candidate?.appId===upload.appId&&candidate.bundleId===upload.bundleId&&id(buildId),'Exact uploaded Host build required for review');
 need(typeof automaticPublication==='boolean','Explicit Host publication mode required');
 const releaseType=automaticPublication?'AFTER_APPROVAL':'MANUAL';
 const read=async route=>{await verify();const value=await request(route);await verify();return value;};
 const mutate=async(name,route,body)=>{
  await verify();const authorization=await authorize();
  need(authorization===undefined||authorization.authorized===true&&authorization.submitForReview===true&&authorization.compileOnly!==true,'Pipeline Host review authority required');
  if(name==='cancel-previous-review')need(authorization?.authorized===true,'Pipeline Host review authority required to replace a queued submission');
  if(automaticPublication)need(authorization===undefined||authorization.automaticPublication===true,'Automatic Host publication authority required');
  intent(name,body);
  // A failed response is uncertain. The durable intent prevents blind replay.
  let value;try{value=await request(route,{method:route==='/v1/reviewSubmissions'||route==='/v1/reviewSubmissionItems'?'POST':'PATCH',body:JSON.stringify(body)});}
  catch{throw Error('Host review operation unconfirmed; preserve its intent and reconcile Apple status before retrying');}
  await verify();return value;
 };
 await upload.admitStore(read,candidate,automaticPublication?['MANUAL','AFTER_APPROVAL']:['MANUAL']);
 const observed=await upload.observeBuild(read,candidate);
 need(observed?.processingState==='VALID'&&observed.buildId===buildId,'Exact processed Host upload unavailable; no review submitted');
 const versions=await read('/v1/apps/'+upload.appId+'/appStoreVersions?'+new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,include:'build',limit:'200'}));
 need(Array.isArray(versions.data)&&versions.data.length===1&&!versions.links?.next,'One exact Host Store version required');
 let version=versions.data[0];
 need(id(version.id)&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&['MANUAL',releaseType].includes(version.attributes.releaseType),'Exact Host version and publication mode required');
 const inventory=await read('/v1/apps/'+upload.appId+'/reviewSubmissions?filter[platform]=MAC_OS&limit=200');
 need(Array.isArray(inventory.data)&&!inventory.links?.next,'Complete Host review inventory required');
 const active=[];
 for(const row of inventory.data){
  if(['COMPLETE','CANCELED'].includes(row.attributes?.state))continue;
  // Apple retains uncancellable, unassigned empty drafts in platform queries.
  // They contain no release or subscription hold; leave them untouched.
  if(row.attributes?.platform===null&&row.attributes.state==='READY_FOR_REVIEW'&&row.attributes.submittedDate===null){
   need(id(row.id),'Exact unassigned review identity required');
   const items=await read('/v1/reviewSubmissions/'+row.id+'/items?limit=200');
   need(Array.isArray(items.data)&&!items.links?.next,'Complete unassigned review items required');
   if(items.data.length===0)continue;
  }
  active.push(row);
 }
 need(active.length<=1,'Multiple Host review submissions must be reconciled; existing reviews preserved');
 let submission=active[0];
 let required;
 if(submission){
  need(id(submission.id),'Exact Host review identity required');
  const items=await read('/v1/reviewSubmissions/'+submission.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
  need(Array.isArray(items.data)&&!items.links?.next,'Complete Host review items required');
  need(items.data.some(row=>row.relationships?.appStoreVersion?.data?.id===version.id),'Unrelated or incomplete Host review submission preserved');
  need(submission.attributes.state!=='UNRESOLVED_ISSUES','Host review has unresolved Apple issues; existing app and subscription items preserved');
  if(pending.has(state(version))&&version.relationships?.build?.data?.id===buildId){
   need(version.attributes.releaseType===releaseType,'Existing Host publication hold preserved');
   return {version:candidate.version,build:candidate.build,buildId,submissionId:submission.id,state:submission.attributes.state,submittedForReview:true,released:false,reused:true,releaseType};
  }
  const submissionState=submission.attributes.state;
  if(automaticPublication&&submission.attributes.platform==='MAC_OS'&&version.attributes.releaseType===releaseType&&
    (submissionState==='WAITING_FOR_REVIEW'&&state(version)==='WAITING_FOR_REVIEW'||
     submissionState==='CANCELING'&&(state(version)==='WAITING_FOR_REVIEW'||editable.has(state(version))))){
   const priorBuildId=version.relationships?.build?.data?.id;
   need(id(priorBuildId)&&priorBuildId!==buildId,'Exact previous Mac build required for replacement');
   const previous=(await read('/v1/builds/'+priorBuildId+'?include=preReleaseVersion'));
   const previousTrain=previous.included?.find(row=>row.type==='preReleaseVersions'&&row.id===previous.data?.relationships?.preReleaseVersion?.data?.id);
   const previousNumber=previous.data?.attributes?.version;
   need(previous.data?.id===priorBuildId&&previousTrain?.attributes?.platform==='MAC_OS'&&
     previousTrain.attributes.version===candidate.version&&/^[0-9]{1,9}$/.test(previousNumber??'')&&
     /^[0-9]{1,9}$/.test(candidate.build)&&Number(previousNumber)<Number(candidate.build),'Replacement must be newer than the exact queued Mac build');
   required=await compliance.subscriptionReviewPlan(read,upload.appId);
   compliance.assertReviewItems(items.data,version.id,required);
   if(preview)return {version:candidate.version,build:candidate.build,buildId,versionId:version.id,eligible:true,replacesSubmissionId:submission.id,submittedForReview:false,released:false};
   if(submissionState==='WAITING_FOR_REVIEW'){
    await mutate('cancel-previous-review','/v1/reviewSubmissions/'+submission.id,{data:{type:'reviewSubmissions',id:submission.id,attributes:{canceled:true}}});
   }
   const versionId=version.id;
   version=await waitForCancellation(read,submission.id,versionId);
   need(version?.id===versionId&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&
    version.attributes.releaseType===releaseType&&version.relationships?.build?.data?.id===priorBuildId,'Original Mac version or build changed during cancellation');
   submission=undefined;
  }else need(submissionState==='READY_FOR_REVIEW','Existing Host review must be preserved');
 }
 if(!submission&&pending.has(state(version))&&version.relationships?.build?.data?.id===buildId){
  need(version.attributes.releaseType===releaseType,'Existing Host publication hold preserved');
  return {version:candidate.version,build:candidate.build,buildId,versionId:version.id,state:state(version),submittedForReview:true,released:false,reused:true,releaseType};
 }
 need(editable.has(state(version)),'Host Store version is not editable; existing release preserved');
 required??=await compliance.subscriptionReviewPlan(read,upload.appId);
 if(submission){
  const items=await read('/v1/reviewSubmissions/'+submission.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
  compliance.assertReviewItems(items.data,version.id,required);
 }
 if(preview)return {version:candidate.version,build:candidate.build,buildId,versionId:version.id,eligible:true,submittedForReview:false,released:false};
 if(version.relationships?.build?.data?.id!==buildId){
  await mutate('attach-build','/v1/appStoreVersions/'+version.id+'/relationships/build',{data:{type:'builds',id:buildId}});
  version=(await read('/v1/appStoreVersions/'+version.id+'?include=build')).data;
 }
 need(version.relationships?.build?.data?.id===buildId,'Host build attachment was not confirmed');
 if(version.attributes.releaseType!==releaseType){
  await mutate('publication-mode','/v1/appStoreVersions/'+version.id,{data:{type:'appStoreVersions',id:version.id,attributes:{releaseType}}});
  version=(await read('/v1/appStoreVersions/'+version.id+'?include=build')).data;
 }
 need(version.relationships?.build?.data?.id===buildId&&version.attributes.releaseType===releaseType,'Exact Host publication mode was not confirmed');
 if(!submission){
  submission=(await mutate('create-submission','/v1/reviewSubmissions',{data:{type:'reviewSubmissions',attributes:{platform:'MAC_OS'},relationships:{app:{data:{type:'apps',id:upload.appId}}}}})).data;
  need(id(submission?.id),'Created Host review identity unconfirmed; preserve its intent');
  await mutate('attach-version','/v1/reviewSubmissionItems',{data:{type:'reviewSubmissionItems',relationships:{reviewSubmission:{data:{type:'reviewSubmissions',id:submission.id}},appStoreVersion:{data:{type:'appStoreVersions',id:version.id}}}}});
 }
 const guarded=async(route,init)=>{
  // Subscription helpers use the shared version-relative route convention.
  if(!init)return read(route.startsWith('/v1/')?route:'/v1'+route);
  const body=JSON.parse(init.body);
  return mutate('subscription-'+body.data.relationships.subscriptionVersion?.data?.id+'-'+body.data.relationships.subscriptionGroupVersion?.data?.id,route.startsWith('/v1/')?route:'/v1'+route,body);
 };
 await compliance.includeSubscriptions(guarded,submission.id,version.id,required);
 const finalVersion=(await read('/v1/appStoreVersions/'+version.id+'?include=build')).data;
 need(finalVersion?.relationships?.build?.data?.id===buildId&&finalVersion.attributes?.releaseType===releaseType,'Host Store version changed before review; pending inputs preserved');
 await mutate('submit-review','/v1/reviewSubmissions/'+submission.id,{data:{type:'reviewSubmissions',id:submission.id,attributes:{submitted:true}}});
 const confirmed=(await read('/v1/reviewSubmissions/'+submission.id)).data;
 need(['WAITING_FOR_REVIEW','IN_REVIEW','COMPLETE'].includes(confirmed?.attributes?.state),'Apple has not confirmed Host review submission; inspect its original intent');
 return {version:candidate.version,build:candidate.build,buildId,submissionId:submission.id,state:confirmed.attributes.state,submittedForReview:true,released:false,releaseType};
}

async function verifyPublication({request,candidate,buildId,verify=async()=>{}}){
 need(candidate?.appId===upload.appId&&candidate.bundleId===upload.bundleId&&id(buildId),'Exact uploaded Host build required for publication');
 await verify();
 await upload.admitStore(request,candidate,['MANUAL','AFTER_APPROVAL']);
 const observed=await upload.observeBuild(request,candidate);
 need(observed?.processingState==='VALID'&&observed.buildId===buildId,'Exact processed Host upload unavailable');
 const versions=await request('/v1/apps/'+upload.appId+'/appStoreVersions?'+new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,include:'build',limit:'200'}));
 need(Array.isArray(versions.data)&&versions.data.length===1&&!versions.links?.next,'One exact Host Store version required');
 const version=versions.data[0],current=state(version);
 need(id(version.id)&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&version.relationships?.build?.data?.id===buildId,'Exact Host Store build changed');
 need(version.attributes.releaseType==='AFTER_APPROVAL','Existing Host publication hold preserved');
 need(pending.has(current),'Host publication stopped in Apple state '+String(current));
 await verify();
 return {version:candidate.version,build:candidate.build,buildId,versionId:version.id,state:current,published:['READY_FOR_DISTRIBUTION','READY_FOR_SALE'].includes(current)};
}

function appleRequest(credential,key){
 const read=require('../../../scripts/deploy/pipeline-mobile-stores.cjs').createAppleApiClient({...credential,privateKey:key});
 return async(route,init)=>{
  if(!init)return read(route);
  const url=new URL(route,'https://api.appstoreconnect.apple.com/v1/');
  need(url.origin==='https://api.appstoreconnect.apple.com'&&url.pathname.startsWith('/v1/')&&!url.username&&!url.password&&!url.hash&&['POST','PATCH'].includes(init.method),'Fixed Apple review endpoint required');
  const now=Math.floor(Date.now()/1000),encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned=encode({alg:'ES256',kid:credential.keyId,typ:'JWT'})+'.'+encode({iss:credential.issuerId,iat:now,exp:now+300,aud:'appstoreconnect-v1'});
  const token=unsigned+'.'+crypto.sign('sha256',Buffer.from(unsigned),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const response=await fetch(url,{...init,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(20000)});
  const text=await response.text();need(text.length<=1048576,'Apple review response exceeds bound');
  need(response.ok,'Apple rejected Host review operation (HTTP '+response.status+'); inspect App Store Connect');
  if(response.status===204){need(text==='','Unexpected Apple no-content response');return null;}
  return JSON.parse(text);
 };
}

async function main({source,preview=false,verifyOnly=false}={}){
 need(process.platform==='darwin'&&process.arch==='arm64','Original Mac arm64 Store runner required');
 source??=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT;
 need(selector&&path.isAbsolute(selector),'Original pinned native Host input descriptor required');
 const original=files.read(selector);need(original,'Original Host descriptor unavailable');
 const native=require('./cd-native-inputs.cjs').parse(original.bytes),pin=native.macAppStore;
 need(pin,'Original pinned Mac Store descriptor required');
 const descriptor=files.read(pin.path);need(descriptor?.sha256===pin.sha256,'Pinned Mac Store descriptor changed');
 const value=require('./mac-store-release-inputs.cjs').parseRelease(JSON.parse(descriptor.bytes));
 const work=path.join(root,'.deploy-state/mac-app-store',value.marketingVersion+'-'+value.buildNumber);
 const snapshots=new Map([[selector,original],[pin.path,descriptor]]);
 const recordFile=path.join(work,'build-complete.json'),uploadedFile=path.join(work,'uploaded-build.json'),intentFile=path.join(work,'upload-intent.json');
 for(const file of [recordFile,uploadedFile,intentFile,value.appStoreConnect.keyPath]){const value=files.read(file);need(value,'Exact completed native Host upload required; no review submitted');snapshots.set(file,value);}
 const built=JSON.parse(snapshots.get(recordFile).bytes),uploaded=JSON.parse(snapshots.get(uploadedFile).bytes),candidate=built.candidate;
 need(built.source===source&&built.nativeBuildInputSha256===original.sha256&&built.descriptorSha256===descriptor.sha256&&candidate?.sourceCommit===source&&candidate.version===value.marketingVersion&&candidate.build===value.buildNumber&&/^[a-f0-9]{64}$/.test(candidate.sha256)&&uploaded.kind==='aglit-mac-store-uploaded-build-v1'&&uploaded.processingState==='VALID'&&id(uploaded.buildId)&&JSON.stringify(uploaded.candidate)===JSON.stringify(candidate)&&snapshots.get(intentFile).bytes.equals(Buffer.from(JSON.stringify(candidate)+'\n')),'Completed Host upload does not match original source and native inputs');
 const verify=async()=>{
  for(const [file,original]of snapshots)files.unchanged(file,original);
  need(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===source&&execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'}).trim()==='','Host review source changed');
 };
 const directory=path.join(os.homedir(),'.aglit-ai/pipelines/host-app/mac-store-review',candidate.version+'-'+candidate.build);
 if(!preview)await files.privateDirectory(directory,true);
 const intent=(name,operation)=>{
  const file=path.join(directory,name+'-intent.json');
  need(!files.read(file),'Host review operation already attempted; reconcile its original Apple status and intent');
  files.exclusive(file,JSON.stringify({candidate,buildId:uploaded.buildId,operation,createdAt:Date.now()})+'\n');
 };
 const authorize=async()=>{
  if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID&&!process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION)throw Error('Pipeline review authorization required');
  return require('../../../scripts/deploy/pipeline-release-authorize.cjs').authorizePipelineRelease();
 };
 const request=appleRequest(value.appStoreConnect,snapshots.get(value.appStoreConnect.keyPath).bytes);
 const continuous=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source;
 const result=verifyOnly?await verifyPublication({request,candidate,buildId:uploaded.buildId,verify}):await review({request,candidate,buildId:uploaded.buildId,verify,authorize,intent,preview,automaticPublication:continuous});
 if(verifyOnly){
  const file=process.env.AGLIT_PIPELINE_RESULT_FILE;
  need(typeof file==='string'&&path.isAbsolute(file)&&process.env.AGLIT_PIPELINE_PENDING_RESULT_VERSION==='1','Pipeline publication result path required');
  const bytes=JSON.stringify({version:1,pending:!result.published,message:'Mac App Store '+candidate.version+' ('+candidate.build+'): '+result.state})+'\n';
  const previous=files.read(file);if(previous)files.replace(file,bytes,previous);else files.exclusive(file,bytes);
 }
 console.log(JSON.stringify({store:'mac-app-store',...result}));
 return result;
}
module.exports={review,verifyPublication,appleRequest,main};
if(require.main===module){
 const args=process.argv.slice(2);
 if(args.length>1||args.length===1&&args[0]!=='--preview'){console.error('Use mac-store-review.cjs [--preview]');process.exitCode=1;}
 else void main({preview:args.includes('--preview')}).catch(error=>{console.error(error.message);process.exitCode=1;});
}
