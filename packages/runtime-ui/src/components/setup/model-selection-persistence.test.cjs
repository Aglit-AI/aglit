const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const source=ts.transpileModule(fs.readFileSync(require('node:path').join(__dirname,'model-selection-persistence.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({failure,settings,readFailure,savedSelection}={}) {
  const calls=[], module={exports:{}};
  const requireMock=id=>id==='./model-proxy-action'?{modelProxyAction:async(...args)=>{calls.push(['write',...args]);if(failure)throw failure;return {success:true,saved_selection:savedSelection};}}:
    id==='../settings/agent-settings-action'?{agentSettingsAction:async(...args)=>{calls.push(['read',...args]);if(readFailure)throw readFailure;return {agent:{providerSettings:settings??{chatProvider:'grok',chatModel:'grok-4.7',useModelProxy:true,chatEndpointId:'original'}}};}}:require(id);
  vm.runInNewContext(source,{module,exports:module.exports,require:requireMock});
  return {save:()=>module.exports.saveModelSelection('employee',{provider:'grok',model:'grok-4.7',useModelProxy:true,connectionId:'original'},'device'),calls};
}
test('save confirms original employee and device without account discovery',async()=>{
 const f=fixture();await f.save();assert.deepEqual(f.calls.map(x=>x[0]),['write','read']);assert.equal(f.calls[0][2],'device');assert.deepEqual(f.calls[1].slice(1),['overview','employee',undefined,'device']);
});
test('a transport error after persistence is confirmed without a second write',async()=>{
 const f=fixture({failure:new Error('transport interrupted')});await f.save();assert.equal(f.calls.filter(x=>x[0]==='write').length,1);
});
test('an interrupted save with another account still selected remains a failure',async()=>{
 const failure=new Error('transport interrupted'), f=fixture({failure,settings:{chatProvider:'grok',chatModel:'grok-4.7',useModelProxy:true,chatEndpointId:'another-account'}});await assert.rejects(f.save(),e=>e===failure);assert.equal(f.calls.filter(x=>x[0]==='write').length,1);
});
test('successful transport never hides a mismatched provider or model',async()=>{
 for(const settings of [{chatProvider:'codex',chatModel:'grok-4.7'},{chatProvider:'grok',chatModel:'another-model'}])await assert.rejects(fixture({settings}).save(),/could not be confirmed/);
});
test('failed readback never reports success or replays the write',async()=>{
 const f=fixture({readFailure:new Error('owner changed')});await assert.rejects(f.save(),/owner changed/);assert.equal(f.calls.filter(x=>x[0]==='write').length,1);
});

test('a confirmed runtime save accepts the canonical account ID without a second read', async () => {
  const f = fixture({ savedSelection: { provider: 'grok', model: 'grok-4.7', useModelProxy: true, connectionId: 'canonical-account' } });
  await f.save();
  assert.deepEqual(f.calls.map(call => call[0]), ['write']);
});
