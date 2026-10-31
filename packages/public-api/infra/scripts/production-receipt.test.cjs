'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {inactiveOutput}=require('./production-receipt.cjs');
const proof=require('./production-evidence.cjs');
const args=['deploy','dist/bundle/public-api/public-api-worker.js','--no-bundle','--config','wrangler.toml'];
const message='A request to the Cloudflare API (/accounts/'+proof.accountId+'/workers/scripts/'+proof.bindings[0].name+'/assets-upload-session) failed.';
function records(){
 const now=Date.now();
 return [
  {type:'wrangler-session',version:1,wrangler_version:'4.113.0',command_line_args:args,log_file_path:'/private/fixture/wrangler.log',timestamp:new Date(now-1000).toISOString()},
  {type:'command-failed',version:1,code:10013,message,timestamp:new Date(now).toISOString()},
 ];
}
const held=rows=>({bytes:Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n')});
function preserved(rows){
 try{assert.equal(inactiveOutput(held(rows),args),null);}
 catch(error){if(error instanceof assert.AssertionError)throw error;}
}
test('classifies only the fixed first Worker asset-session failure as unchanged',()=>{
 assert.equal(inactiveOutput(held(records()),args),'unchanged');
 for(const change of [
  rows=>{rows[1].code=10000;},
  rows=>{rows[1].code='10013';},
  rows=>{rows[1].message=message.replace(proof.accountId,'0'.repeat(32));},
  rows=>{rows[1].message=message.replace(proof.bindings[0].name,proof.bindings[1].name);},
  rows=>{rows[1].message=message.replace('assets-upload-session','versions');},
  rows=>{rows[0].wrangler_version='4.155.0';},
  rows=>{rows[0].command_line_args=[...args,'--env','other'];},
  rows=>{rows[1].extra=true;},
  rows=>{rows.push({type:'deploy',version:1});},
 ]){const rows=records();change(rows);preserved(rows);}
});
test('retains existing validation rejection and transport-loss classifications',()=>{
 const rejected=records();rejected[1].code=10021;rejected[1].message='Validation rejected';
 assert.equal(inactiveOutput(held(rejected),args),'rejected');
 const transport=records();delete transport[1].code;transport[1].message='fetch failed';
 assert.equal(inactiveOutput(held(transport),args),'unchanged');
});
