'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {review,verifyPublication}=require('./mac-store-review.cjs');
const candidate={appId:'6754395814',bundleId:'ai.aglit.mobile',version:'5.0.101',build:'11',sourceCommit:'a'.repeat(40),sha256:'b'.repeat(64),file:'/owned/Aglit.pkg'};
function fixture({unresolved=false,deny=false,unknownCreate=false,queued=false,queuedState='WAITING_FOR_REVIEW',previousBuild='10',previousPlatform='MAC_OS',unknownCancel=false,withdrawnState='CANCELED'}={}){
 const version={type:'appStoreVersions',id:'version-1',attributes:{platform:'MAC_OS',versionString:candidate.version,releaseType:'MANUAL',appStoreState:'PREPARE_FOR_SUBMISSION'},relationships:{build:{data:null}}};
 let submission=unresolved?{type:'reviewSubmissions',id:'review-old',attributes:{state:'UNRESOLVED_ISSUES'}}:null;
 const items=unresolved?[{relationships:{appStoreVersion:{data:{id:version.id}}}},{relationships:{subscriptionVersion:{data:{id:'preserve-subscription'}}}}]:[];
 const oldReview={type:'reviewSubmissions',id:'review-old',attributes:{state:queuedState,platform:'MAC_OS'}};
 if(queued){
  submission=oldReview;
  Object.assign(version.attributes,{releaseType:'AFTER_APPROVAL',appStoreState:queuedState==='CANCELING'?'WAITING_FOR_REVIEW':queuedState});
  version.relationships.build.data={type:'builds',id:'build-old'};
  items.push({relationships:{appStoreVersion:{data:{id:version.id}}}});
 }
 const writes=[],intents=new Set();
 const request=async(route,init)=>{
  const url=new URL(route,'https://api.appstoreconnect.apple.com/v1/'),p=url.pathname,body=init?JSON.parse(init.body):null;
  assert(p.startsWith('/v1/'),'Review transport requires versioned Apple routes');
  if(init){
   writes.push({p,body});
   if(p==='/v1/appStoreVersions/version-1'){Object.assign(version.attributes,body.data.attributes);return {data:version};}
   if(p.endsWith('/relationships/build')){version.relationships.build.data=body.data;return {};}
   if(p==='/v1/reviewSubmissions'){submission={type:'reviewSubmissions',id:'review-new',attributes:{state:'READY_FOR_REVIEW'}};if(unknownCreate)throw Error('transport lost');return {data:submission};}
   if(p==='/v1/reviewSubmissionItems'){items.push({relationships:{appStoreVersion:{data:{id:version.id}}}});return {data:{id:'item-1'}};}
   if(p==='/v1/reviewSubmissions/review-old'&&body.data.attributes.canceled===true){
    oldReview.attributes.state=withdrawnState;
    version.attributes.appStoreState='DEVELOPER_REJECTED';
    items.length=0;
    if(unknownCancel)throw Error('transport lost');
    return {data:oldReview};
   }
   if(p==='/v1/reviewSubmissions/review-new'){submission.attributes.state='WAITING_FOR_REVIEW';version.attributes.appStoreState='WAITING_FOR_REVIEW';return {data:submission};}
   throw Error('Unexpected write '+p);
  }
  if(p==='/v1/apps/'+candidate.appId)return {data:{type:'apps',id:candidate.appId,attributes:{bundleId:candidate.bundleId}}};
  if(p==='/v1/builds')return {data:[{type:'builds',id:'build-11',attributes:{version:candidate.build,processingState:'VALID',expired:false},relationships:{preReleaseVersion:{data:{type:'preReleaseVersions',id:'train-1'}}}}],included:[{type:'preReleaseVersions',id:'train-1',attributes:{platform:'MAC_OS',version:candidate.version}}]};
  if(p==='/v1/builds/build-old')return {data:{type:'builds',id:'build-old',attributes:{version:previousBuild},relationships:{preReleaseVersion:{data:{type:'preReleaseVersions',id:'train-1'}}}},included:[{type:'preReleaseVersions',id:'train-1',attributes:{platform:previousPlatform,version:candidate.version}}]};
  if(p.endsWith('/appStoreVersions'))return {data:[version]};
  if(p==='/v1/appStoreVersions/version-1')return {data:version};
  if(p.endsWith('/reviewSubmissions'))return {data:submission?[submission]:[]};
  if(p.endsWith('/items'))return {data:items};
  if(p==='/v1/reviewSubmissions/review-new')return {data:submission};
  if(p==='/v1/reviewSubmissions/review-old')return {data:oldReview};
  throw Error('Unexpected read '+p);
 };
 return {request,candidate,buildId:'build-11',authorize:async()=>({authorized:!deny,submitForReview:!deny}),intent:name=>{assert(!intents.has(name),'No blind replay');intents.add(name);},writes,items,intents};
}
const approvedReplacement={automaticPublication:true,authorize:async()=>({authorized:true,submitForReview:true,automaticPublication:true})};
test('approved Mac pipeline cancels only the older queued review and confirms its replacement',async()=>{
 const f=fixture({queued:true});
 const preview=await review({...f,...approvedReplacement,preview:true});
 assert.equal(preview.replacesSubmissionId,'review-old');assert.equal(f.writes.length,0);
 const result=await review({...f,...approvedReplacement});
 assert.equal(result.build,candidate.build);assert.equal(result.state,'WAITING_FOR_REVIEW');assert.equal(result.releaseType,'AFTER_APPROVAL');
 assert.deepEqual(f.writes.map(x=>x.p),['/v1/reviewSubmissions/review-old','/v1/appStoreVersions/version-1/relationships/build','/v1/reviewSubmissions','/v1/reviewSubmissionItems','/v1/reviewSubmissions/review-new']);
 assert.equal((await review({...f,...approvedReplacement})).reused,true);
 assert.equal(f.writes.length,5);
});
test('Apple COMPLETE after withdrawal reopens the exact Mac version for replacement',async()=>{
 const f=fixture({queued:true,withdrawnState:'COMPLETE'});
 const result=await review({...f,...approvedReplacement});
 assert.equal(result.state,'WAITING_FOR_REVIEW');
 assert.equal(result.build,candidate.build);
 assert.deepEqual([...f.intents],['cancel-previous-review','attach-build','create-submission','attach-version','submit-review']);
});
test('replacement protects newer, other-platform, unrelated, and unauthorized reviews',async()=>{
 for(const [f,pattern,authorize] of [
  [fixture({queued:true,previousBuild:'12'}),/must be newer/],
  [fixture({queued:true,previousPlatform:'IOS'}),/must be newer/],
  [fixture({queued:true,queuedState:'IN_REVIEW'}),/Existing Host review must be preserved/],
  [fixture({queued:true}),/review authority/,async()=>undefined],
  [fixture({queued:true}),/review authority/,async()=>({authorized:false})],
 ]){
  await assert.rejects(review({...f,...approvedReplacement,...(authorize?{authorize}:{})}),pattern);
  assert.equal(f.writes.length,0);
 }
 const f=fixture({queued:true});
 f.items.push({relationships:{appStoreVersion:{data:{id:'other-version'}}}});
 await assert.rejects(review({...f,...approvedReplacement}),/unrelated review items/);
 assert.equal(f.writes.length,0);
});
test('retry after an uncertain cancel resumes from the observed Apple state',async()=>{
 const f=fixture({queued:true,unknownCancel:true});
 await assert.rejects(review({...f,...approvedReplacement}),/operation unconfirmed/);
 assert.equal(f.writes.length,1);
 const result=await review({...f,...approvedReplacement});
 assert.equal(result.state,'WAITING_FOR_REVIEW');
 assert.equal(f.writes.filter(x=>x.p==='/v1/reviewSubmissions/review-old').length,1);
});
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

test('CD sets and reads back after-approval mode; pending review is not published',async()=>{
 const f=fixture();f.automaticPublication=true;f.authorize=async()=>({authorized:true,submitForReview:true,automaticPublication:true});
 const submitted=await review(f);assert.equal(submitted.releaseType,'AFTER_APPROVAL');
 assert(f.writes.some(v=>v.body.data.attributes?.releaseType==='AFTER_APPROVAL'));
 const waiting=await verifyPublication(f);assert.equal(waiting.published,false);assert.equal(waiting.state,'WAITING_FOR_REVIEW');
 const count=f.writes.length;await review(f);assert.equal(f.writes.length,count);
 const request=async(route,init)=>{const v=await f.request(route,init);if(route.includes('/appStoreVersions?'))v.data[0].attributes.appStoreState='READY_FOR_DISTRIBUTION';return v;};
 assert.equal((await verifyPublication({...f,request})).published,true);
});
test('CD rejects denied automatic release and preserves existing manual hold',async()=>{
 const f=fixture();await assert.rejects(review({...f,automaticPublication:true}),/Automatic Host publication authority/);assert.equal(f.writes.length,0);
 await review(f);await assert.rejects(review({...f,automaticPublication:true}),/publication hold preserved/);
 await assert.rejects(verifyPublication(f),/publication hold preserved/);
});
test('publication verification rejects a substituted build',async()=>{
 const f=fixture();await assert.rejects(verifyPublication({...f,buildId:'other-build'}),/Exact processed Host/);
});

test('unassigned empty drafts are preserved while the exact Mac version proceeds',async()=>{
 const f=fixture(),drafts=['empty-1','empty-2','empty-3','empty-4'].map(id=>({id,attributes:{platform:null,state:'READY_FOR_REVIEW',submittedDate:null}}));
 const request=async(route,init)=>{
  if(!init&&route.includes('/reviewSubmissions?'))return {data:[...drafts,...(await f.request(route)).data]};
  if(!init&&/^\/v1\/reviewSubmissions\/empty-[1-4]\/items\?/.test(route))return {data:[]};
  return f.request(route,init);
 };
 const result=await review({...f,request});assert.equal(result.submittedForReview,true);
 assert(!f.writes.some(x=>drafts.some(d=>x.p.includes(d.id))));
});
test('nonempty or paginated unassigned drafts retain the review guard',async()=>{
 for(const items of [{data:[{id:'unknown-item'}]},{data:[],links:{next:'more'}}]){
  const f=fixture(),draft={id:'unassigned',attributes:{platform:null,state:'READY_FOR_REVIEW',submittedDate:null}};
  const request=async(route,init)=>!init&&route.includes('/reviewSubmissions?')?{data:[draft]}:!init&&route.includes('/unassigned/items?')?items:f.request(route,init);
  await assert.rejects(review({...f,request}),/incomplete Host review|Complete unassigned review/);assert.equal(f.writes.length,0);
 }
});

test('native review transport accepts Apple 204 but rejects empty 200 and foreign origins',async()=>{
 const {appleRequest}=require('./mac-store-review.cjs'),{privateKey}=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const request=appleRequest({issuerId:'11111111-1111-1111-1111-111111111111',keyId:'ABCDEFGHIJ'},privateKey);
 const saved=global.fetch;let calls=0,status=204,body='';
 global.fetch=async()=>{calls++;return {ok:true,status,text:async()=>body};};
 try{
  assert.equal(await request('/v1/appStoreVersions/version-1/relationships/build',{method:'PATCH',body:'{}'}),null);
  status=200;await assert.rejects(request('/v1/appStoreVersions/version-1',{method:'PATCH',body:'{}'}),SyntaxError);
  const before=calls;await assert.rejects(request('https://unrelated.example/v1/appStoreVersions/version-1',{method:'PATCH',body:'{}'}),/Fixed Apple review endpoint/);assert.equal(calls,before);
  status=204;body='unexpected';await assert.rejects(request('/v1/appStoreVersions/version-1',{method:'PATCH',body:'{}'}),/Unexpected Apple no-content/);
 }finally{global.fetch=saved;}
});
