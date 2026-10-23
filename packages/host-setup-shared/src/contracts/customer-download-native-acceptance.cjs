'use strict';
// Source-owned observation contract. No parser outcome grants a user, guest,
// process, installer or publication authority; native callers supply custody.
const {createHash}=require('node:crypto');
const schema=require('./customer-download-native-acceptance.schema.json');
const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
function need(value){if(!value)throw Error('Original native customer product observation required');}
function matches(rule,value,root=rule){
 if(rule.$ref){const m=/^#\/\$defs\/([A-Za-z][A-Za-z0-9_-]*)$/.exec(rule.$ref);return Boolean(m&&root.$defs&&root.$defs[m[1]]&&matches(root.$defs[m[1]],value,root));}
 if(rule.oneOf)return rule.oneOf.filter(branch=>matches(branch,value,root)).length===1;
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))return false;
 if(rule.type==='null')return value===null;
 if(rule.type==='string')return typeof value==='string'&&value.length>=(rule.minLength??0)&&value.length<=(rule.maxLength??Infinity)&&(!rule.pattern||new RegExp(rule.pattern).test(value));
 if(rule.type==='boolean')return typeof value==='boolean';
 if(rule.type==='integer')return Number.isSafeInteger(value)&&value>=(rule.minimum??-Infinity)&&value<=(rule.maximum??Infinity);
 if(rule.type==='object')return value&&typeof value==='object'&&!Array.isArray(value)&&(rule.required??[]).every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>Object.hasOwn(rule.properties,key)&&matches(rule.properties[key],value[key],root));
 return !rule.type;
}
function event(value){
 need(schema.oneOf.filter(branch=>matches(branch,value,schema)).length===1);
 if(value.kind==='aglit-customer-native-product-event-v2')vendorGuest(value.payload);
 const {eventSha256,...observed}=value;need(hash(canonical(observed))===eventSha256);
 return Object.freeze(value);
}
function createEvent(name,payload,sequence,previousSha256){
 const observed={kind:name==='guest'&&payload.setupSource==='official-vendor-image'?'aglit-customer-native-product-event-v2':'aglit-customer-native-product-event-v1',event:name,sequence,previousSha256,observedAt:Date.now(),payload};
 return event({...observed,eventSha256:hash(canonical(observed))});
}
function vendorGuest(payload){
 const branch=schema.oneOf.find(value=>value.properties.kind.const==='aglit-customer-native-product-event-v2');
 need(matches(branch.properties.payload,payload,schema));
 let receipt;try{receipt=JSON.parse(payload.bootstrapReceiptJson);}catch{need(false);}
 need(matches(schema.$defs.vendorBootstrapReceipt,receipt,schema)&&JSON.stringify(receipt)===payload.bootstrapReceiptJson);
 // The exact source-owned serialized receipt is hashed before the event journal
 // canonicalizes objects. No reconstructed factory/IPSW receipt is accepted.
 const provenance=payload.vendorProvenance;
 need(hash(payload.bootstrapReceiptJson)===provenance.bootstrapReceiptSha256&&payload.vmId===provenance.vmId&&
  receipt.vmId===payload.vmId&&receipt.imageDigest===provenance.imageDigest&&receipt.actualGuestUuid===provenance.guestUuid&&
  receipt.actualMac===receipt.expectedMac&&receipt.actualSerial===receipt.expectedSerial);
 return{kind:'aglit-native-vendor-image-dependency-v1',setupSource:'official-vendor-image',
  repository:'ghcr.io/cirruslabs/macos-tahoe-base',imageDigest:provenance.imageDigest,
  provenanceSha256:hash(canonical(provenance)),bootstrapReceiptSha256:provenance.bootstrapReceiptSha256,
  guestUuid:receipt.actualGuestUuid,guestGeneratedUid:receipt.guestGeneratedUid,actualMac:receipt.actualMac,
  actualSerial:receipt.actualSerial,sshHostFingerprint:receipt.sshHostFingerprint};
}
function chain(values){
 need(Array.isArray(values)&&values.length>=1&&values.length<=256);let previous=null;
 for(const [index,value]of values.entries()){event(value);need(value.sequence===index&&value.previousSha256===previous&&(index===0||value.observedAt>=values[index-1].observedAt));previous=value.eventSha256;}
 const launches=values.filter(value=>value.event==='launch');need(launches.length>=1&&launches.length<=2);
 const first=launches[0].payload;need(first.phase==='first'&&values[0]===launches[0]);
 for(const launch of launches)for(const key of ['scopeId','sourceCommit','entrySha256','appAsarSha256','executableSha256','appPath','profileIdentitySha256','nativeOwnerSha256'])need(launch.payload[key]===first[key]);
 if(launches.length===2)need(launches[1].payload.phase==='reopen'&&launches[1].payload.birthDigest!==first.birthDigest);
 return values;
}
function complete(values){
 chain(values);const starts=values.flatMap((value,index)=>value.event==='launch'?[index]:[]);need(starts.length===2);
 let initial;
 for(let i=0;i<starts.length;i++){
  const run=values.slice(starts[i],starts[i+1]??values.length),get=name=>{const rows=run.filter(value=>value.event===name);need(rows.length===1);return rows[0];};
  const configured=get('configuration'),guest=get('guest'),runtime=get('runtime'),viewer=get('viewer'),input=get('input'),cleanup=get('cleanup');
  need(run.at(-1)===cleanup&&configured.observedAt<=runtime.observedAt&&guest.observedAt<=runtime.observedAt&&runtime.payload.validatedAt<=runtime.payload.guestReadCompletedAt&&runtime.payload.validatedAt+runtime.payload.hostReadStartedAt-runtime.payload.guestReadStartedAt>=run[0].payload.startedAt);
  need(viewer.payload.framesDecodedAfter>viewer.payload.framesDecodedBefore&&viewer.payload.firstFrameSha256!==viewer.payload.secondFrameSha256&&viewer.payload.firstDecodedFrameSha256!==viewer.payload.secondDecodedFrameSha256&&input.payload.sessionId===viewer.payload.chatSessionId&&input.payload.webRtcSessionId===viewer.payload.webRtcSessionId&&input.payload.streamId===viewer.payload.streamId&&input.payload.dispatchedAt>=viewer.payload.createdAt&&input.payload.dispatchedAt<=input.payload.guestReadCompletedAt&&input.payload.hostReadCompletedAt<=input.observedAt&&viewer.payload.connectedObservedAt>=run[0].payload.startedAt&&viewer.payload.connectedObservedAt<=viewer.observedAt);
  for(const value of [runtime,input]){const p=value.payload;need(p.hostReadStartedAt<=p.hostReadCompletedAt&&p.hostReadCompletedAt<=value.observedAt&&p.guestReadStartedAt<=p.guestReadCompletedAt&&p.hostReadCompletedAt-p.hostReadStartedAt<=120000&&p.guestReadCompletedAt-p.guestReadStartedAt<=120000);}
  need(runtime.payload.provider===configured.payload.provider&&runtime.payload.model===configured.payload.model);
  const vendor=guest.kind==='aglit-customer-native-product-event-v2';
  if(vendor)need(configured.payload.provider==='codex'&&runtime.payload.provider==='codex');
  const persistence=canonical({configuration:configured.payload,guest:Object.fromEntries(['vmId','guestIdentitySha256','providerIdentitySha256','guestSourceCommit','guestFingerprint','configurationSha256',...(vendor?['setupSource','vendorProvenance','bootstrapReceiptJson']:['factoryArchiveSha256','factoryCheckpointSha256'])].map(key=>[key,guest.payload[key]]))});if(initial===undefined)initial=persistence;else need(initial===persistence);
 }
 return values;
}
function completeFresh(values){
 complete(values);
 for(const runtime of values.filter(value=>value.event==='runtime')){
  const proof=runtime.payload.nativeToolChecks;
  need(matches(schema.$defs.freshNativeTools,proof,schema)&&runtime.payload.provider==='codex'&&proof.sessionId===runtime.payload.sessionId&&proof.terminal.nonceSha256===proof.nonceSha256&&new Set([proof.browser.executionId,proof.computer.executionId,proof.terminal.executionId]).size===3);
 }
 return values;
}
module.exports={schema,hash,canonical,matches,event,createEvent,chain,complete,completeFresh,vendorGuest};
