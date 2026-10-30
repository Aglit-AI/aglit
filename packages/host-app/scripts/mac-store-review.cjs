#!/usr/bin/env node
'use strict';
// Review is metadata-only: use the exact completed native upload, never rebuild.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const upload=require('../../../scripts/deploy/mac-app-store-upload.cjs');
const compliance=require('../../../scripts/deploy/apple-subscription-review.cjs');
const root=path.resolve(__dirname,'../../..');
const id=value=>typeof value==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(value);
const need=(value,message)=>{if(!value)throw Error(message);};
const state=row=>row?.attributes?.appVersionState??row?.attributes?.appStoreState;
const pending=new Set(['WAITING_FOR_REVIEW','IN_REVIEW','PENDING_DEVELOPER_RELEASE','PENDING_APPLE_RELEASE','PROCESSING_FOR_DISTRIBUTION','READY_FOR_DISTRIBUTION','READY_FOR_SALE']);

async function review({request,candidate,buildId,verify=async()=>{},authorize=async()=>{},intent=()=>{},preview=false}){
 need(candidate?.appId===upload.appId&&candidate.bundleId===upload.bundleId&&id(buildId),'Exact uploaded Host build required for review');
 const read=async route=>{await verify();const value=await request(route);await verify();return value;};
 const mutate=async(name,route,body)=>{
  await verify();const authorization=await authorize();
  need(authorization===undefined||authorization.authorized===true&&authorization.submitForReview===true&&authorization.compileOnly!==true,'Pipeline Host review authority required');
  intent(name,body);
  // A failed response is uncertain. The durable intent prevents blind replay.
  let value;try{value=await request(route,{method:route==='/v1/reviewSubmissions'||route==='/v1/reviewSubmissionItems'?'POST':'PATCH',body:JSON.stringify(body)});}
  catch{throw Error('Host review operation unconfirmed; preserve its intent and reconcile Apple status before retrying');}
  await verify();return value;
 };
 await upload.admitStore(read,candidate);
 const observed=await upload.observeBuild(read,candidate);
 need(observed?.processingState==='VALID'&&observed.buildId===buildId,'Exact processed Host upload unavailable; no review submitted');
 const versions=await read('/v1/apps/'+upload.appId+'/appStoreVersions?'+new URLSearchParams({'filter[platform]':'MAC_OS','filter[versionString]':candidate.version,include:'build',limit:'200'}));
 need(Array.isArray(versions.data)&&versions.data.length===1&&!versions.links?.next,'One exact Host Store version required');
 let version=versions.data[0];
 need(id(version.id)&&version.attributes?.platform==='MAC_OS'&&version.attributes.versionString===candidate.version&&version.attributes.releaseType==='MANUAL','Exact manual-release Host version required');
 const inventory=await read('/v1/apps/'+upload.appId+'/reviewSubmissions?limit=200');
 need(Array.isArray(inventory.data)&&!inventory.links?.next,'Complete Host review inventory required');
 const active=inventory.data.filter(row=>!['COMPLETE','CANCELED'].includes(row.attributes?.state));
 need(active.length<=1,'Multiple Host review submissions must be reconciled; existing reviews preserved');
 let submission=active[0];
 if(submission){
  need(id(submission.id),'Exact Host review identity required');
  const items=await read('/v1/reviewSubmissions/'+submission.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
  need(Array.isArray(items.data)&&!items.links?.next,'Complete Host review items required');
  need(items.data.some(row=>row.relationships?.appStoreVersion?.data?.id===version.id),'Unrelated or incomplete Host review submission preserved');
  need(submission.attributes.state!=='UNRESOLVED_ISSUES','Host review has unresolved Apple issues; existing app and subscription items preserved');
  if(pending.has(state(version))&&version.relationships?.build?.data?.id===buildId)
   return {version:candidate.version,build:candidate.build,buildId,submissionId:submission.id,state:submission.attributes.state,submittedForReview:true,released:false,reused:true};
  need(submission.attributes.state==='READY_FOR_REVIEW','Existing Host review must be preserved');
 }
 need(['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','DEVELOPER_REJECTED','REJECTED','METADATA_REJECTED'].includes(state(version)),'Host Store version is not editable; existing release preserved');
 const required=await compliance.subscriptionReviewPlan(read,upload.appId);
 if(submission){
  const items=await read('/v1/reviewSubmissions/'+submission.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
  compliance.assertReviewItems(items.data,version.id,required);
 }
 if(preview)return {version:candidate.version,build:candidate.build,buildId,versionId:version.id,eligible:true,submittedForReview:false,released:false};
 if(version.relationships?.build?.data?.id!==buildId){
  await mutate('attach-build','/v1/appStoreVersions/'+version.id+'/relationships/build',{data:{type:'builds',id:buildId}});
  version=(await read('/v1/appStoreVersions/'+version.id+'?include=build')).data;
 }
 need(version.relationships?.build?.data?.id===buildId&&version.attributes?.releaseType==='MANUAL','Host build attachment and manual release were not confirmed');
 if(!submission){
  submission=(await mutate('create-submission','/v1/reviewSubmissions',{data:{type:'reviewSubmissions',attributes:{platform:'MAC_OS'},relationships:{app:{data:{type:'apps',id:upload.appId}}}}})).data;
  need(id(submission?.id),'Created Host review identity unconfirmed; preserve its intent');
  await mutate('attach-version','/v1/reviewSubmissionItems',{data:{type:'reviewSubmissionItems',relationships:{reviewSubmission:{data:{type:'reviewSubmissions',id:submission.id}},appStoreVersion:{data:{type:'appStoreVersions',id:version.id}}}}});
 }
 const guarded=async(route,init)=>{
  if(!init)return read(route);
  const body=JSON.parse(init.body);
  return mutate('subscription-'+body.data.relationships.subscriptionVersion?.data?.id+'-'+body.data.relationships.subscriptionGroupVersion?.data?.id,route.startsWith('/v1/')?route:'/v1'+route,body);
 };
 await compliance.includeSubscriptions(guarded,submission.id,version.id,required);
 const finalVersion=(await read('/v1/appStoreVersions/'+version.id+'?include=build')).data;
 need(finalVersion?.relationships?.build?.data?.id===buildId&&finalVersion.attributes?.releaseType==='MANUAL','Host Store version changed before review; pending inputs preserved');
 await mutate('submit-review','/v1/reviewSubmissions/'+submission.id,{data:{type:'reviewSubmissions',id:submission.id,attributes:{submitted:true}}});
 const confirmed=(await read('/v1/reviewSubmissions/'+submission.id)).data;
 need(['WAITING_FOR_REVIEW','IN_REVIEW','COMPLETE'].includes(confirmed?.attributes?.state),'Apple has not confirmed Host review submission; inspect its original intent');
 return {version:candidate.version,build:candidate.build,buildId,submissionId:submission.id,state:confirmed.attributes.state,submittedForReview:true,released:false};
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
  return JSON.parse(text);
 };
}

async function main({source,preview=false}={}){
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
 const result=await review({request:appleRequest(value.appStoreConnect,snapshots.get(value.appStoreConnect.keyPath).bytes),candidate,buildId:uploaded.buildId,verify,authorize,intent,preview});
 console.log(JSON.stringify({store:'mac-app-store',...result}));
 return result;
}
module.exports={review,main};
if(require.main===module){
 const args=process.argv.slice(2);
 if(args.length>1||args.length===1&&args[0]!=='--preview'){console.error('Use mac-store-review.cjs [--preview]');process.exitCode=1;}
 else void main({preview:args.includes('--preview')}).catch(error=>{console.error(error.message);process.exitCode=1;});
}
