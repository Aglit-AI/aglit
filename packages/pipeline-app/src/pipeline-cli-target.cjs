'use strict';
const path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const schema=require('./pipeline-cli-target.schema.json');
const REGISTRY_PATH='packages/pipeline-app/data/managed-device-registry.json';
const need=value=>{if(!value)throw Error('Original physical Iris enrollment and key constraint unavailable');};
function fromRegistry(bytes,sourceCommit){
 need(typeof sourceCommit==='string'&&/^[a-f0-9]{40}$/.test(sourceCommit)&&Buffer.byteLength(bytes)<=262144);
 const text=Buffer.isBuffer(bytes)?bytes.toString('utf8'):bytes;need(typeof text==='string'&&(!Buffer.isBuffer(bytes)||Buffer.from(text).equals(bytes)));
 const tokens=text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g)||[],stack=[];
 for(const token of tokens){if(token==='{')stack.push({object:true,next:true,keys:new Set()});else if(token==='[')stack.push({});else if(token==='}'||token===']')stack.pop();else if(token===','){if(stack.at(-1)?.object)stack.at(-1).next=true;}else if(token.startsWith('"')&&stack.at(-1)?.object&&stack.at(-1).next){const owner=stack.at(-1),key=JSON.parse(token);need(!owner.keys.has(key));owner.keys.add(key);owner.next=false;}}
 const registry=JSON.parse(text);need(Array.isArray(registry)&&registry.length<=64);
 // The existing employee assignment identifies the original physical host;
 // the VM's identity is deliberately never substituted for its host.
 const original=registry.filter(row=>row&&row.runtimeTarget==='vm'&&row.platform==='win'&&Array.isArray(row.tags)&&row.tags.includes('iris'));
 need(original.length===1);const host=original[0].rolloutHostDns||original[0].dns;
 need(new RegExp(schema.properties.physicalHost.pattern).test(host||''));
 const physical=registry.filter(row=>row?.runtimeTarget==='host'&&row.platform==='win'&&row.dns===host&&(!row.rolloutHostDns||row.rolloutHostDns===host));need(physical.length===1);
 const row=physical[0],fingerprint=row.deviceIdentity?.publicKeyFingerprint;
 need(new RegExp(schema.properties.deviceId.pattern).test(row.deviceId||'')&&new RegExp(schema.properties.identityFingerprint.pattern).test(fingerprint||''));
 if(row.deviceIdentity.publicKey)need(crypto.createHash('sha256').update(crypto.createPublicKey(row.deviceIdentity.publicKey).export({type:'spki',format:'der'})).digest('hex')===fingerprint);
 return {kind:schema.properties.kind.const,target:'iris',sourceCommit,deviceId:row.deviceId,identityFingerprint:fingerprint,physicalHost:host};
}
function read(sourceRoot,sourceCommit){
 need(typeof sourceRoot==='string'&&path.isAbsolute(sourceRoot)&&/^[a-f0-9]{40}$/.test(sourceCommit||''));
 const bytes=execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-C',sourceRoot,'show',sourceCommit+':'+REGISTRY_PATH],{encoding:null,timeout:10000,maxBuffer:262144,stdio:['ignore','pipe','pipe'],env:{...require('../../../scripts/deploy/pipeline-session-environment.cjs').sessionCommandEnvironment({environment:process.env}),GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
 return fromRegistry(bytes,sourceCommit);
}
function assertBinding(constraint,binding){
 // This is an additional target/key restriction, never an execution grant.
 need(constraint?.target==='iris'&&binding?.scopeKind==='owner-account'&&binding.targetDeviceId===constraint.deviceId&&binding.targetKeyFingerprint===constraint.identityFingerprint);
 return constraint;
}
module.exports={REGISTRY_PATH,fromRegistry,read,assertBinding};
