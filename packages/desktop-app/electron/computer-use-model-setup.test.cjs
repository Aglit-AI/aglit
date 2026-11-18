const {test}=require('node:test'),assert=require('node:assert/strict');
const {setupComputerUseModel}=require('./computer-use-model-setup.cjs');
test('native model setup persists actual provider/model and proxy preference, including legacy CLI input',async()=>{
 let writes=[],selected='local:team-pool:shared';const snapshot=()=>({revision:3,connections:[{id:selected,available:true,models:[{provider:'codex',id:'gpt-current'}]}],selection:{status:'selected',connection_id:selected}});
 const service={snapshot:async()=>snapshot(),prefer:async id=>{assert.equal(id,selected);return snapshot()},assertCurrentOwner:async()=>{}};
 const settings={getSettings:async()=>({providerSettings:{chatProvider:'aglit'}}),updateSettings:async value=>{writes.push(value)}};
 const result=await setupComputerUseModel(service,settings,selected,'aglit');
 assert.deepEqual(writes,[{providerSettings:{chatProvider:'codex',chatModel:'gpt-current',useModelProxy:true}}]);assert.equal(result.provider,'codex');
 await assert.rejects(setupComputerUseModel(service,settings,'remote:missing'),/available/);assert.equal(writes.length,1);
 service.assertCurrentOwner=async()=>{throw Error('Owner changed')};await assert.rejects(setupComputerUseModel(service,settings,selected),/Owner changed/);assert.equal(writes.length,1);
});
