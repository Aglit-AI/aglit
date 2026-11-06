'use strict';
const crypto=require('node:crypto');
const schema=require('./device-pipeline-resource-repair.schema.json');
const {stepRepair,isRepairActive}=require('./pipeline-automatic-repair.cjs');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),copy=value=>JSON.parse(JSON.stringify(value));
function validate(value,rule=schema){
 if(rule.$ref)rule=schema.$defs[rule.$ref.split('/').at(-1)];
 if(rule.const!==undefined&&value!==rule.const)throw Error('Invalid private resource blockage');
 if(rule.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid private resource blockage object');
  if(rule.required?.some(key=>!Object.hasOwn(value,key))||rule.additionalProperties===false&&Object.keys(value).some(key=>!Object.hasOwn(rule.properties,key)))throw Error('Invalid private resource blockage fields');
  for(const [key,child]of Object.entries(rule.properties||{}))if(Object.hasOwn(value,key))validate(value[key],child);
 }
 if(rule.type==='string'&&(typeof value!=='string'||value.length<(rule.minLength||0)||value.length>(rule.maxLength||Infinity)||rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.format==='date-time'&&!Number.isFinite(Date.parse(value))))throw Error('Invalid private resource blockage text');
 if(rule.type==='array'){
  if(!Array.isArray(value)||value.length<(rule.minItems||0)||value.length>(rule.maxItems||Infinity))throw Error('Invalid private resource blockage members');
  for(const child of value)validate(child,rule.items);
 }
}
function selector(context){const {pipelineId,runId,commandId,sourceCommit,configRevision,attemptId}=context;const value={pipelineId,runId,commandId,sourceCommit,configRevision,attemptId};validate(value,schema.$defs.selector);return value;}
function authenticatedScope(value){validate(value,schema.$defs.scope);if(value.ownerEmail!==value.ownerEmail.trim().toLowerCase())throw Error('Canonical authenticated resource owner required');return {deviceId:value.deviceId,employeeId:value.employeeId,ownerEmail:value.ownerEmail,...(value.workspaceId?{workspaceId:value.workspaceId}:{})};}
const keyFor=scope=>crypto.createHash('sha256').update(JSON.stringify({kind:'local-disk',scope})).digest('hex');
function groupFor(groups,reference){
 if(!reference)return;
 validate(reference,schema.$defs.reference);
 const group=groups?.[reference.key];if(!group||group.id!==reference.id)return;
 validate(group);if(keyFor(group.scope)!==reference.key)throw Error('Resource blockage owner binding changed');return group;
}
function active(groups,reference){return isRepairActive(groupFor(groups,reference)?.repair);}
function owners(groups){return Object.values(groups||{}).flatMap(group=>{validate(group);return isRepairActive(group.repair)?[{pipelineId:group.leader.pipelineId,runId:group.leader.runId,attemptId:group.repair.id,sourceCommit:group.leader.sourceCommit,configRevision:group.leader.configRevision,kind:'agent',reference:group.repair.task?{task:copy(group.repair.task)}:{heldUnknown:true,admissionKey:group.repair.id}}]:[];});}
/** One existing repair engine, held in this device's existing durable catalog.
 * A shared task diagnoses capacity; it never lends its source proof to waiters. */
async function step({groups,context,observedAt,policy,adapter,resolveContext,probe,archive,save,now=()=>new Date().toISOString()}){
 if(typeof adapter?.getRepairScope!=='function')return {active:false,reason:'Authenticated original-device disk repair scope unavailable'};
 const scope=authenticatedScope(await adapter.getRepairScope()),key=keyFor(scope),member=selector(context);
 let group=groups[key];
 if(group){validate(group);if(!same(group.scope,scope))throw Error('Resource blockage owner changed');}
 async function reobserveAll(){
  try{for(const selected of group.members){await resolveContext(selected);await probe(selected);}return true;}catch{return false;}
 }
 // Model completion never ends a capacity epoch. Only the normal native
 // capacity readers for every original member can positively clear it.
 if(group&&!group.clearedAt&&!isRepairActive(group.repair)&&(group.repair?.closedAt||group.repair?.phase==='blocked'&&!group.repair.task)&&await reobserveAll()){
  group.clearedAt=now();save();
 }
 if(group?.clearedAt){
  // Old waiting receipts cannot manufacture a fresh episode after recovery.
  if(!Number.isFinite(Date.parse(observedAt))||Date.parse(observedAt)<=Date.parse(group.clearedAt))return {active:false,reference:{key,id:group.id}};
  try{await probe(member);return {active:false,reference:{key,id:group.id}};}catch(error){if(error?.capacityReason!=='low-space')return {active:false,reference:{key,id:group.id},reason:'Original capacity reobservation unavailable'};}
  if(typeof archive!=='function')return {active:false,reason:'Original disk blockage audit unavailable'};archive(copy(group));
  group=undefined;
 }
 if(!group){group={version:1,id:crypto.randomUUID(),kind:'local-disk',scope,leader:member,members:[member]};groups[key]=group;save();}
 else if(!group.members.some(value=>same(value,member))){if(group.members.length>=512)return {active:false,reason:'Original disk blockage member limit reached'};group.members.push(member);save();}
 const leader={...await resolveContext(group.leader),resourceBlockage:{id:group.id,kind:group.kind,members:copy(group.members)}};
 const checkedAdapter={...adapter,start:async input=>{if(!same(authenticatedScope(await adapter.getRepairScope()),scope))throw Object.assign(Error('Resource owner changed before admission'),{pipelineAgentAdmissionNotStarted:true});return adapter.start(input);},poll:async reference=>{if(!same(authenticatedScope(await adapter.getRepairScope()),scope))throw Error('Original resource owner changed');return adapter.poll(reference);}};
 const result=await stepRepair({holder:group,policy,context:leader,adapter:checkedAdapter,save,now});
 // Deliberately discard result.retry: each pending member re-enters its own
 // ordinary native capacity/source admission. No follower receives leader proof.
 return {active:result.active,reference:{key,id:group.id}};
}
module.exports={step,active,owners,groupFor,selector,authenticatedScope};
