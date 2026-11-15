const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function initFixture(discoveryAvailable=true, denyCapture=false, {interactive=true, unavailablePreference=false} = {}){
 const actions=[],prompts=[],permissionSteps=[],steps=[],state={setupVersion:2,permissionStepsVersion:1,running:true,pid:123,email:'owner@example.test',name:'Saved name',provider:'codex',deviceId:'fixture-device',consoleUrl:'https://console.example.test/'};
 let selected='local:codex',configured;
 const view=()=>({connections:[{id:'local:codex',name:'Local',kind:'local',available:true,models:[{provider:'codex',id:'gpt-test'}]},{id:'remote:pool',name:'Shared pool',kind:'remote',available:true,models:[{provider:'codex',id:'gpt-test'}]}],preferred_connection_id:'local:codex',selection:unavailablePreference?{status:'preferred-unavailable',connection_id:null}:{status:'selected',connection_id:selected}});
 const control=async(_file,action,fields)=>{actions.push(action);switch(action){case 'status':return {...state};case 'models-list':if(!discoveryAvailable)throw Error('Missing model runtime');return view();case 'models-prefer':selected=fields.connection_id;return view();case 'configure':configured=fields;state.name=fields.name;selected=fields.model_connection_id||selected;return {...state};case 'permissions':permissionSteps.push(fields.permission);return{permissions:{supported:true,screenRecording:denyCapture?'denied':'granted',accessibility:'granted'}};case 'enable':return {};case 'window':assert.equal(fields.mode,'headed');return{mode:'headed',windowVisible:true};default:throw Error('Unexpected action '+action)}};
 const ui={step:async(label,fn)=>{steps.push(label);return fn()},account:async email=>{prompts.push(['account',email]);return'keep'},name:async name=>{prompts.push(['name',name]);return'Changed name'},modelConnection:async(_connections,preferred)=>{prompts.push(['provider',preferred]);return'remote:pool'},permissions:()=>{},anywhereAccess:async()=>false,info:()=>{},result:()=>{},finish:()=>{}};
 const installation={root:'/private/fixture',profile:'/private/fixture/profile',readInstallation:()=>({}),readUninstall:()=>null};
 const updates={delegate:()=>null,recoverActivation:async()=>({}),initialize:()=>{},rememberStatus:()=>{},ensureWorker:()=>{}};
 const moduleFixture={exports:{}};
 const imports={'../src/installation.cjs':installation,'../src/updates.cjs':updates,'../src/ui.cjs':{createUi:async()=>ui},'../src/control.cjs':{control},'../src/browser-setup.cjs':{setupOptionalBrowser:async()=>({enabled:true})}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../bin/aglit.cjs'),'utf8')+'\nmodule.exports.main=main;',{
  URL,module:moduleFixture,exports:moduleFixture.exports,__filename:path.join(__dirname,'../bin/aglit.cjs'),setTimeout,process:{argv:['node','aglit','init'],stdin:{isTTY:interactive},stderr:{isTTY:interactive,write(){}},stdout:{write(){}},env:{},platform:'darwin'},
  require(id){if(id in imports)return imports[id];if(id==='node:fs')return{existsSync:()=>true};if(id==='node:util')return{parseArgs:options=>require('node:util').parseArgs({...options,args:['init']})};if(id.startsWith('node:'))return require(id);return require(path.resolve(__dirname,'../bin',id))},
 });
 return{run:()=>moduleFixture.exports.main(),actions,prompts,permissionSteps,steps,get configured(){return configured}};
}
test('actual init entry revisits saved choices, grants permissions before enabling, then opens the UI',async()=>{
 const fixture=initFixture();await fixture.run();assert.deepEqual(fixture.prompts,[['account','owner@example.test'],['name','Saved name'],['provider','local:codex']]);
 assert.equal(fixture.configured.name,'Changed name');assert.equal(fixture.configured.model_connection_id,'remote:pool');assert.equal(fixture.configured.provider,undefined);
 assert(fixture.actions.indexOf('permissions')<fixture.actions.indexOf('window'));assert.equal(fixture.actions.at(-1),'models-list');assert(!fixture.actions.includes('login'));
});
test('actual init finishes computer setup without changing the provider when discovery is unavailable',async()=>{
 const fixture=initFixture(false);await fixture.run();
 assert.equal(fixture.configured.name,'Changed name');
 assert.equal(fixture.configured.model_connection_id,undefined);
 assert.equal(fixture.configured.provider,undefined);
 assert.deepEqual(fixture.permissionSteps,['screen-recording','accessibility']);
 assert(fixture.actions.includes('window'));
 assert.equal(fixture.actions.filter(action=>action==='models-list').length,1);
});





test('unattended init finishes setup with an unavailable saved account', async () => {
 const fixture=initFixture(true,false,{interactive:false,unavailablePreference:true});
 await fixture.run();
 assert.equal(fixture.configured.name,'Saved name');
 assert.equal(fixture.configured.model_connection_id,undefined);
 assert.equal(fixture.configured.provider,undefined);
 assert.deepEqual(fixture.permissionSteps,['screen-recording','accessibility']);
 assert(fixture.actions.includes('window'));
 assert.equal(fixture.actions.filter(action=>action==='models-list').length,1);
 assert(!fixture.actions.includes('models-register'));
});

test('actual init presents distinct capture and control steps in order',async()=>{
 const fixture=initFixture();await fixture.run();assert.deepEqual(fixture.permissionSteps,['screen-recording','accessibility']);
 assert(fixture.steps.includes('Step 1 of 2: Allow screen capture'));assert(fixture.steps.includes('Step 2 of 2: Allow screen control (keyboard and mouse)'));
});
test('actual init cannot advance to screen control before capture is detected',async()=>{
 const fixture=initFixture(true,true);await assert.rejects(fixture.run(),/Setup has not advanced/);
 assert.deepEqual(fixture.permissionSteps,['screen-recording']);assert(!fixture.actions.includes('enable'));assert(!fixture.actions.includes('window'));
});
