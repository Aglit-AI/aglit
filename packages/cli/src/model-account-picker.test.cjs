const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createUi}=require('./ui.cjs');
function prompts(answers){const seen=[];return {seen,intro(){},isCancel:()=>false,select(value){seen.push(value);return Promise.resolve(answers.shift())}}}
const account=(id,kind,model='model')=>({id,name:'Account',kind,models:[{id:model,name:model,provider:'codex'}]});
test('CLI chooses provider, account and model directly across local and remote sources',async()=>{
 const p=prompts(['codex','account:shared','model']);const ui=await createUi(true,p);
 const selected=await ui.modelConnection([account('local:other','local'),account('account:shared','remote')],'account:shared');
 assert.deepEqual(selected,{connectionId:'account:shared',provider:'codex',modelId:'model'});
 assert.deepEqual(p.seen.map(value=>value.message),['Choose your AI provider','Choose your account','Choose your model']);
 assert.equal(p.seen[1].initialValue,'account:shared');
});
test('a single account skips the account prompt and adding remains available with no accounts',async()=>{
 const p=prompts(['codex','model']);const ui=await createUi(true,p);
 await ui.modelConnection([account('account:shared','remote')]);
 assert.deepEqual(p.seen.map(value=>value.message),['Choose your AI provider','Choose your model']);
 const add=prompts(['__add_account__']);const empty=await createUi(true,add);
 assert.deepEqual(await empty.modelConnection([]),{addLocal:true});
});

test('CLI defaults the Account step to the shared pool and preserves a saved account',async()=>{
 const pool={...account('remote:agle:pool','remote'),source_connection_id:'local:pool:codex',name:'Codex accounts'};
 const individual=account('local:b','local');
 for (const [preferred,expected] of [[null,pool.id],[individual.id,individual.id]]) {
  const p=prompts(['codex',expected,'model']); const ui=await createUi(true,p);
  const selected=await ui.modelConnection([individual,pool],preferred);
  assert.equal(p.seen[1].initialValue,expected);
  assert.equal(p.seen[1].options.find(option=>option.value===pool.id).label,'Pool (Rotate across accounts)');
  assert.equal(selected.connectionId,expected);
 }
});
