'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript');
const filename=path.resolve(__dirname,'../../desktop-app/api/src/services/tool/first-party-providers/system/tools/pipeline-tool.ts');
function loadTs(file,imports={}) {
  const exports={};
  const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  vm.runInNewContext(compiled,{exports,require:name=>{assert.ok(name in imports,'Unexpected dependency '+name);return imports[name];}},{filename:file});
  return exports;
}
const generated=loadTs(path.resolve(__dirname,'../../types/src/generated/tool-schemas.ts'));
const validation=loadTs(path.resolve(__dirname,'../../desktop-app/api/src/services/tool/tool-input-schema-validation.ts'),{
  '@aglit-ai/types':generated,
  '@aglit-ai/runtime-api/provider/input-schema':require('../../runtime-api/provider/input-schema.cjs'),
});
function fixture(promoteRun,validate=validation.validateGeneratedToolInput) {
  const owner={ownerId:'owner',sessionId:'session',email:'owner@example.test'};
  let reads=0,changeAt=Infinity;
  const exports={};
  const imports={
    tsyringe:{container:{resolve:()=>({})}},
    '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>'controller'},
    '../../../tool-input-schema-validation':{validateGeneratedToolInput:validate},
    '../../base-tool':{BaseTool:class{createSuccessResult(value){return {success:true,value};}createErrorResult(message,details){return {success:false,message,details};}}},
    '../../../../provider/user-model-connections':{currentModelOwner:async()=>++reads>=changeAt?{...owner,ownerId:'changed'}:owner},
    '../../../../core/device-pipeline-runtime':{getDevicePipelineRuntime:()=>({promoteRun}),waitForDevicePipelineStartup:async()=>{}},
  };
  const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  vm.runInNewContext(compiled,{exports,require:name=>{assert.ok(name in imports,'Unexpected dependency '+name);return imports[name];}},{filename});
  return {tool:new exports.PipelineTool(),changeOwnerAt:n=>changeAt=n};
}
const release=id=>({pipeline_id:id,run_id:'run-'+id,source_commit:'a'.repeat(40),expected_revision:0});
const input={action:'promote',releases:[release('mobile'),release('host')],environment:'production',request_id:'4031846a-b12d-47d9-8f5c-167ffb45041e'};
const plain=value=>JSON.parse(JSON.stringify(value));
test('one canonical tool call promotes all selected exact candidates with the same request identity',async()=>{
  const calls=[],f=fixture(async(id,args)=>{calls.push({id,args});return {id};});
  const result=await f.tool.execute(input);assert.equal(result.success,true);assert.equal(result.value.approved,true);
  assert.deepEqual(calls.map(c=>c.id),['mobile','host']);
  assert.ok(calls.every(c=>c.args.requestId===input.request_id&&c.args.requestedBy==='owner@example.test'));
  assert.deepEqual(plain(result.value.releases).map(r=>r.status),['approved','approved']);
});
test('batch reports partial conflicts and uncertain results without replaying any candidate',async()=>{
  const calls=[],f=fixture(async id=>{calls.push(id);if(id==='host')throw Object.assign(Error('Pipeline candidate changed; refresh before promoting'),{code:'PIPELINE_CONFLICT'});if(id==='unknown')throw Error('private native detail');});
  const result=await f.tool.execute({...input,releases:[...input.releases,release('unknown')]});
  assert.equal(result.value.approved,false);assert.deepEqual(calls,['mobile','host','unknown']);
  assert.deepEqual(plain(result.value.releases).map(r=>r.status),['approved','blocked','unknown']);
  assert.ok(!JSON.stringify(result).includes('private native detail'));
});
test('duplicate pipelines are rejected before any side effect',async()=>{
  let calls=0;const f=fixture(async()=>calls++);
  const result=await f.tool.execute({...input,releases:[release('mobile'),release('mobile')]});
  assert.equal(result.success,false);assert.match(result.message,/Invalid duplicate/);assert.equal(calls,0);
});
test('an owner change stops the batch before mutating another candidate',async()=>{
  const calls=[],f=fixture(async id=>calls.push(id));f.changeOwnerAt(4);
  const result=await f.tool.execute(input);assert.equal(result.success,false);assert.deepEqual(calls,['mobile']);
  assert.match(result.message,/account or device changed/);
});
test('generated validation rejects incomplete, mixed and oversized batch inputs before mutation',async()=>{
  let calls=0;const f=fixture(async()=>calls++);
  for(const bad of [
    {...input,releases:[]},
    {...input,releases:Array(17).fill(release('mobile'))},
    {...input,releases:[{...release('mobile'),source_commit:'invalid'}]},
    {...input,releases:[{pipeline_id:'mobile'}]},
    {...input,pipeline_id:'mobile'},
  ])assert.equal((await f.tool.execute(bad)).success,false);
  assert.equal(calls,0);
});
test('legacy single-candidate output remains compatible',async()=>{
  const f=fixture(async id=>({id,run:'saved'}));
  const result=await f.tool.execute({action:'promote',...release('mobile'),environment:'production',request_id:input.request_id});
  assert.deepEqual(plain(result.value),{id:'mobile',run:'saved'});
});
