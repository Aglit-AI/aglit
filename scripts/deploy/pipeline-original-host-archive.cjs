'use strict';
// Historical manifests remain readable; this transport no longer admits I/O.
const schema=require('./pipeline-cold-archive.schema.json');
const need=(value,message)=>{if(!value)throw Error(message)};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function manifest(value){
 const rule=schema.properties.manifest;
 need(value&&typeof value==='object'&&!Array.isArray(value)&&same(Object.keys(value).sort(),rule.required.slice().sort()),'Closed cold-payload manifest required');
 const result={};
 for(const key of rule.required){
  const r=rule.properties[key],v=value[key];
  need(r.const===undefined||v===r.const,'Unknown cold-payload protocol');
  need(!r.enum||r.enum.includes(v),'Unknown cold-payload producer');
  if(r.pattern)need(typeof v==='string'&&new RegExp(r.pattern).test(v),'Original cold-payload digest/identity required');
  if(r.type==='integer')need(Number.isSafeInteger(v)&&v>=r.minimum&&v<=r.maximum,'Bounded cold-payload bytes required');
  if(r.type==='string')need(typeof v==='string'&&(r.minLength===undefined||v.length>=r.minLength)&&(r.maxLength===undefined||v.length<=r.maxLength),'Bounded original restore path required');
  result[key]=v;
 }
 need(!/[\0\r\n]/.test(result.restorePath)&&(/^(?:\/|[A-Za-z]:\\)/.test(result.restorePath)),'Absolute original restore path required');
 return Object.freeze(result);
}
async function retired(){throw Error('Original-host cold archive transport is retired; existing payloads and receipts are preserved')}
module.exports={archivePayload:retired,verifyArchive:retired,restorePayload:retired,validateManifest:manifest};
