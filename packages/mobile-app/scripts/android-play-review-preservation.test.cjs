'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync(require.resolve('./deploy-android.js'),'utf8');
const start=source.indexOf('async function submitToGooglePlay('),end=source.indexOf('\nfunction commitAndTag(',start);
async function exercise({sendForReview=false,rejectFlag=false,reviewHold=false,timingWriteFails=false}={}){
 const requests=[],timings=[],bytes=Buffer.from('fixture-signed-bundle'),sha=crypto.createHash('sha256').update(bytes).digest('hex');
 const context={fetch(){},URL,process:{env:{}},fs:{existsSync:()=>true,readFileSync:()=>bytes},crypto,
 log(){},success(){},securityScanReleaseArtifact(){},getAndroidPackageName:()=>'ai.aglit.mobile',getCurrentVersion:()=>'1.4.34343',
 startStage:(product,stage)=>status=>{
  timings.push({product,stage,status});
  if(timingWriteFails)throw Error('Timing output unavailable');
 },
 resolveGooglePlayAccessToken:async()=>'fixture-token',isPlayConsoleReviewAutomationEnabled:()=>false,
 verifiedBundleCode:(value,digest)=>{assert.equal(value.sha256,digest);return String(value.versionCode);},
 googlePlayRequest:async(url,token,options)=>{
  assert.equal(token,'fixture-token');requests.push({url,method:options.method});
  if(url.endsWith('/edits'))return {id:'original-edit'};
  if(url.includes('/bundles?'))return {versionCode:146,sha256:sha};
  if(url.endsWith('/tracks/internal'))return options.method==='GET'?{track:'internal',releases:[{versionCodes:['146']}]}:{};
  if(url.includes(':commit')){
   assert.equal(new URL(url).searchParams.get('changesInReviewBehavior'),'ERROR_IF_IN_REVIEW');
   if(reviewHold)throw Error('CHANGES_ALREADY_IN_REVIEW');
   if(rejectFlag&&url.includes('changesNotSentForReview'))throw Error('changesNotSentForReview must not be set');
   return {id:'original-edit'};
  }
  throw Error('Unexpected request '+url);
 }};
 vm.createContext(context);vm.runInContext(source.slice(start,end)+'\nthis.submit=submitToGooglePlay;',context);
 let error;try{await context.submit('/fixture/app.aab','internal',{sendForReview,consoleAutomation:false});}catch(e){error=e;}
 return {requests,timings,error};
}
test('internal upload preserves review on the normal and flag-rejection commit paths',async()=>{
 for(const rejectFlag of [false,true]){
  const result=await exercise({rejectFlag});assert.equal(result.error,undefined);
  const commits=result.requests.filter(r=>r.url.includes(':commit'));assert.equal(commits.length,rejectFlag?2:1);
  assert.equal(result.requests.filter(r=>r.url.includes('/bundles?')).length,1);
  assert.deepEqual(result.timings,[{product:'mobile-android',stage:'play-upload',status:'succeeded'}]);
 }
});
test('explicit review submission also preserves another review and never retries its rejection',async()=>{
 const result=await exercise({sendForReview:true,reviewHold:true});
 assert.match(result.error.message,/CHANGES_ALREADY_IN_REVIEW/);
 assert.equal(result.requests.filter(r=>r.url.includes(':commit')).length,1);
 assert.equal(result.requests.filter(r=>r.url.includes('/bundles?')).length,1);
});
test('a timing write failure preserves the acknowledged upload and commits its edit',async()=>{
 const result=await exercise({timingWriteFails:true});
 assert.equal(result.error,undefined);
 assert.equal(result.requests.filter(r=>r.url.includes('/bundles?')).length,1);
 assert.equal(result.requests.filter(r=>r.url.includes(':commit')).length,1);
});
