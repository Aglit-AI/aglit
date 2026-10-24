'use strict';
// Coordination only. This contract never grants GitHub or device authority.
const schema=require('./package-publication.schema.json');
const fail=()=>{throw Error('Invalid package publication coordination request');};
function object(value,required,allowed=required){
 if(!value||typeof value!=='object'||Array.isArray(value)||required.some(key=>!Object.hasOwn(value,key))||Object.keys(value).some(key=>!allowed.includes(key)))fail();
}
function fields(value,rule){
 object(value,rule.required);
 for(const [key,item]of Object.entries(value)){
  const field=rule.properties[key];
  if(field.enum&&!field.enum.includes(item)||field.type==='string'&&(typeof item!=='string'||field.maxLength&&item.length>field.maxLength||field.pattern&&!new RegExp(field.pattern).test(item)))fail();
 }
}
function parsePackagePublicationRequest(value){
 const action=value?.action;
 if(!schema.properties.action.enum.includes(action))fail();
 object(value,['action','binding','ownerNonce'],action==='package-publication-settle'?['action','binding','ownerNonce','settlement']:['action','binding','ownerNonce']);
 fields(value.binding,schema.$defs.binding);
 if(typeof value.ownerNonce!=='string'||!new RegExp(schema.properties.ownerNonce.pattern).test(value.ownerNonce))fail();
 if(action==='package-publication-settle'){
  const s=value.settlement;const abandoned=s?.outcome==='abandoned-incomplete-draft',unpublished=s?.outcome==='abandoned-unpublished';
  object(s,abandoned?[...schema.$defs.settlement.required,'incompleteDraft']:unpublished?[...schema.$defs.settlement.required,'unpublished']:schema.$defs.settlement.required);
  if(!schema.$defs.settlement.properties.outcome.enum.includes(s.outcome)||typeof s.nativeOwnerClosed!=='boolean'||s.publicSnapshotSha256!==null&&(typeof s.publicSnapshotSha256!=='string'||!/^[a-f0-9]{64}$/.test(s.publicSnapshotSha256)))fail();
  if(s.outcome==='verified'&&(!s.nativeOwnerClosed||s.publicSnapshotSha256===null)||s.outcome==='no-write'&&(!s.nativeOwnerClosed||s.publicSnapshotSha256!==null)||s.outcome==='uncertain'&&s.publicSnapshotSha256!==null||abandoned&&(!s.nativeOwnerClosed||s.publicSnapshotSha256!==null))fail();
  if(unpublished){object(s.unpublished,['snapshotSha256']);if(!s.nativeOwnerClosed||s.publicSnapshotSha256!==null||typeof s.unpublished.snapshotSha256!=='string'||!/^[a-f0-9]{64}$/.test(s.unpublished.snapshotSha256)||value.binding.packageName!=='desktop-app'||value.binding.platform!=='win'||value.binding.channel!=='canary')fail();}
  if(abandoned){object(s.incompleteDraft,['releaseId','snapshotSha256']);if(!Number.isSafeInteger(s.incompleteDraft.releaseId)||s.incompleteDraft.releaseId<1||typeof s.incompleteDraft.snapshotSha256!=='string'||!/^[a-f0-9]{64}$/.test(s.incompleteDraft.snapshotSha256))fail();}
 }
 // Canonical order makes persisted bindings independent of request key order.
 return Object.freeze({action,binding:Object.freeze(Object.fromEntries(schema.$defs.binding.required.map(key=>[key,value.binding[key]]))),ownerNonce:value.ownerNonce,
  ...(action==='package-publication-settle'?{settlement:Object.freeze({...value.settlement,...(value.settlement.unpublished?{unpublished:Object.freeze({...value.settlement.unpublished})}:{}),...(value.settlement.incompleteDraft?{incompleteDraft:Object.freeze({...value.settlement.incompleteDraft})}:{})})}:{})});
}
module.exports={parsePackagePublicationRequest};
