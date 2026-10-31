'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {review}=require('./mac-store-review.cjs');
const candidate={appId:'6826745396',bundleId:'ai.aglit.desktop.store',version:'5.0.101',build:'11',sourceCommit:'a'.repeat(40),sha256:'b'.repeat(64),file:'/owned/Aglit.pkg'};
function fixture({unresolved=false,deny=false,unknownCreate=false}={}){
 const version={type:'appStoreVersions',id:'version-1',attributes:{platform:'MAC_OS',versionString:candidate.version,releaseType:'MANUAL',appStoreState:'PREPARE_FOR_SUBMISSION'},relationships:{build:{data:null}}};
 let submission=unresolved?{type:'reviewSubmissions',id:'review-old',attributes:{state:'UNRESOLVED_ISSUES'}}:null;
 const items=unresolved?[{relationships:{appStoreVersion:{data:{id:version.id}}}},{relationships:{subscriptionVersion:{data:{id:'preserve-subscription'}}}}]:[];
 const writes=[],intents=new Set();
 const request=async(route,init)=>{
  const url=new URL(route,'https://api.appstoreconnect.apple.com/v1/'),p=url.pathname,body=init?JSON.parse(init.body):null;
  if(init){
   writes.push({p,body});
   if(p.endsWith('/relationships/build')){version.relationships.build.data=body.data;return {};}
   if(p==='/v1/reviewSubmissions'){submission={type:'reviewSubmissions',id:'review-new',attributes:{state:'READY_FOR_REVIEW'}};if(unknownCreate)throw Error('transport lost');return {data:submission};}
   if(p==='/v1/reviewSubmissionItems'){items.push({relationships:{appStoreVersion:{data:{id:version.id}}}});return {data:{id:'item-1'}};}
   if(p==='/v1/reviewSubmissions/review-new'){submission.attributes.state='WAITING_FOR_REVIEW';version.attributes.appStoreState='WAITING_FOR_REVIEW';return {data:submission};}
   throw Error('Unexpected write '+p);
  }
  if(p==='/v1/apps/'+candidate.appId)return {data:{type:'apps',id:candidate.appId,attributes:{bundleId:candidate.bundleId}}};
  if(p==='/v1/builds')return {data:[{type:'builds',id:'build-11',attributes:{version:candidate.build,processingState:'VALID',expired:false},relationships:{preReleaseVersion:{data:{type:'preReleaseVersions',id:'train-1'}}}}],included:[{type:'preReleaseVersions',id:'train-1',attributes:{platform:'MAC_OS',version:candidate.version}}]};
  if(p.endsWith('/appStoreVersions'))return {data:[version]};
  if(p==='/v1/appStoreVersions/version-1')return {data:version};
  if(p.endsWith('/reviewSubmissions'))return {data:submission?[submission]:[]};
  if(p.endsWith('/items'))return {data:items};
  if(p==='/v1/reviewSubmissions/review-new')return {data:submission};
  throw Error('Unexpected read '+p);
 };
 return {request,candidate,buildId:'build-11',authorize:async()=>({authorized:!deny,submitForReview:!deny}),intent:name=>{assert(!intents.has(name),'No blind replay');intents.add(name);},writes,items,intents};
}
test('exact completed upload reaches review and a retry reuses the provider record',async()=>{
 const f=fixture(),result=await review(f);assert.equal(result.submittedForReview,true);assert.equal(result.released,false);
 assert.equal(result.state,'WAITING_FOR_REVIEW');const count=f.writes.length;
 const again=await review(f);assert.equal(again.reused,true);assert.equal(f.writes.length,count);
});
test('another processed build cannot be submitted',async()=>{
 const f=fixture();await assert.rejects(review({...f,buildId:'another-build'}),/Exact processed Host upload/);assert.equal(f.writes.length,0);
});
test('unresolved app and subscription review items survive without mutations',async()=>{
 const f=fixture({unresolved:true}),before=JSON.stringify(f.items);
 await assert.rejects(review(f),/unresolved Apple issues/);assert.equal(f.writes.length,0);assert.equal(JSON.stringify(f.items),before);
});
test('review lease denial prevents even the build attachment',async()=>{
 const f=fixture({deny:true});await assert.rejects(review(f),/review authority/);assert.equal(f.writes.length,0);assert.equal(f.intents.size,0);
});
test('an uncertain create is preserved and is never replayed',async()=>{
 const f=fixture({unknownCreate:true});await assert.rejects(review(f),/operation unconfirmed/);
 const count=f.writes.length;await assert.rejects(review(f),/incomplete Host review submission preserved/);assert.equal(f.writes.length,count);
});
