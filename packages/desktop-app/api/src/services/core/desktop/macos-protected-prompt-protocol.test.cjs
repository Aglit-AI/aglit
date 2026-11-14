'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const desktop=path.resolve(__dirname,'../../../../../');
const requireDesktop=createRequire(path.join(desktop,'package.json'));
const ts=requireDesktop('typescript');
function load(file,mocks={}){
 const fixture={exports:{}},local=createRequire(file);
 const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,experimentalDecorators:true}}).outputText;
 vm.runInNewContext(js,{module:fixture,exports:fixture.exports,require:name=>Object.hasOwn(mocks,name)?mocks[name]:local(name),
  process,Buffer,console,setTimeout,clearTimeout,__dirname:path.dirname(file),__filename:file});
 return fixture.exports;
}
const protocol=load(path.join(__dirname,'macos-protected-prompt-protocol.ts'));
const target={appId:'com.apple.Passwords',pid:1234,windowNumber:42,maxDepth:3};
const node=(extra={})=>({role:'AXWindow',subrole:'',title:'Passwords',identifier:'',children:[],...extra});
// Synthetic locked-dialog metadata only; no claim of original app observation.
const fixture=()=>({type:'system_prompt',requestId:'request1',appId:target.appId,pid:target.pid,windowId:target.windowNumber,
 tree:node({children:[node({role:'AXStaticText',title:'Passwords Is Locked'}),node({role:'AXTextField',subrole:'AXSecureTextField',title:'Password'})]}),
 readiness:{frontmostProcessMatches:true,focusedWindowMatches:true,secureFieldSystemFocused:true,secureFieldWindowMatches:true},
 localAccount:{username:'fixture-user',fullName:'Fixture User'}});
const validate=value=>protocol.validateProtectedPromptResponse(value,target,'request1');
test('synthetic bounded response preserves exact owner and nullable readiness',()=>{
 const result=validate(fixture());assert.equal(result.success,true);assert.equal(result.windowId,42);assert.equal(result.systemPromptReadiness.secureFieldHasValue,null);
});
test('PID/window/app/request swaps and arbitrary operations fail closed',()=>{
 for(const [key,value] of [['pid',1235],['windowId',43],['appId','com.example.Other'],['requestId','request2'],['type','ack']]){
  assert.throws(()=>validate({...fixture(),[key]:value}));
 }
 for(const change of [{pid:0},{pid:1},{pid:1.5},{windowNumber:0},{windowNumber:2**32},{maxDepth:0},{maxDepth:11},{appId:'com.example.Other'}])
  assert.throws(()=>protocol.validateProtectedPromptTarget({...target,...change}));
});
test('secret-bearing values and unknown response fields are rejected',()=>{
 for(const extra of [{value:'FORBIDDEN_SYNTHETIC_VALUE'},{description:'hidden'},{help:'hidden'}]){
  const value=fixture();value.tree.children[1]={...value.tree.children[1],...extra};assert.throws(()=>validate(value));
 }
 assert.throws(()=>validate({...fixture(),password:'FORBIDDEN_SYNTHETIC_VALUE'}));
 const nested=fixture();nested.tree.children[1].children=[node({role:'AXStaticText',title:'hidden'})];assert.throws(()=>validate(nested));
});
test('nonfinite geometry, unbounded trees, invalid readiness and account fail closed',()=>{
 for(const frame of [{x:0,y:0,width:NaN,height:1},{x:0,y:0,width:-1,height:1}]){
  const value=fixture();value.tree.frame=frame;assert.throws(()=>validate(value));
 }
 const wide=fixture();wide.tree.children=Array.from({length:41},()=>node());assert.throws(()=>validate(wide));
 const deep=fixture();deep.tree=node({children:[node({children:[node({children:[node()]})]})]});assert.throws(()=>validate(deep));
 const unsafe=fixture();unsafe.readiness.secureFieldHasValue=2;assert.throws(()=>validate(unsafe));
 const missing=fixture();missing.localAccount={username:'fixture-user'};assert.throws(()=>validate(missing));
});
test('protected Desktop observation/focus uses typed helper and never prewarms or invokes JXA',async()=>{
 const calls=[];
 const worker={inspectMacProtectedSystemPrompt:async(input,action='observe')=>{
  calls.push({input,action});return validate(fixture());
 }, dispatchMacWebRtcInput:async input=>calls.push({input,action:input.type})};
 const filename=path.resolve(__dirname,'../../tool/first-party-providers/desktop/platforms/macos/MacOSDesktopAutomation.ts');
 const {MacOSDesktopAutomation}=load(filename,{
  '../IDesktopAutomation':{AutomationMethod:{}},
  '../../constants':{ERROR_MESSAGES:{}},
  '../../../../../core/desktop/customer-native-automation-preparation':{prepareCustomerNativeAutomation:()=>{throw Error('Unexpected preparation');}},
  '../../../../../core/desktop/macos-webrtc-input-worker':worker,
  '../../../../../core/window':{enumerateWindows:()=>[]},
  '../../../../../../utils/permission-manager':{PermissionManager:{}},
  '../../../../../../utils/perf-log':{perfLog:()=>{}},
 });
 const app=new MacOSDesktopAutomation();
 app.prewarm=async()=>{throw Error('Unexpected host AX prewarm');};
 app.executeJXA=async()=>{throw Error('Unexpected JXA inspection');};
 assert.equal((await app.getAccessibilityTree({appId:target.appId,processId:target.pid,windowId:42,windowBounds:{x:0,y:0,width:600,height:400},systemPrompt:true,maxDepth:3})).success,true);
 assert.equal(await app.focusWindow(42,target.appId,undefined,target.pid),true);
 assert.equal((await app.inspectWindowFocus(42,target.appId,target.pid)).focused,true);
 assert.equal(calls.length,3);assert.equal(calls[1].action,'focus');assert.equal(calls[2].action,'observe');
 assert.equal((await app.getAccessibilityTree({appId:'com.example.Other',processId:target.pid,windowId:42,systemPrompt:true})).success,false);
 assert.equal(calls.length,3);

 const calculator = 'com.apple.calculator';
 app.getWindows = async () => [{id: 17, appId: calculator, ownerProcessId: 456}];
 assert.equal(await app.focusWindow(17, calculator, undefined, 457), false);
 assert.equal(await app.focusWindow(18, calculator), false);
 assert.equal(calls.length, 3);
 assert.equal(await app.focusWindow(17, calculator, undefined, 456), true);
 assert.equal(JSON.stringify(calls[3].input), JSON.stringify({
  type: 'focusWindow', appId: calculator, pid: 456, windowNumber: 17,
 }));
});
function workerFixture(version,mutate=value=>value){
 const {EventEmitter}=require('node:events'),child=new EventEmitter(),sent=[];
 child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.killed=false;
 child.stdin={writable:true,setDefaultEncoding(){},write(line,callback){
  const request=JSON.parse(line);sent.push(request);
  setImmediate(()=>child.stdout.emit('line',JSON.stringify(mutate({...fixture(),requestId:request.requestId}))));
  callback?.();return true;
 }};
 child.kill=()=>{child.killed=true;child.emit('exit',0,null);};
 const worker=load(path.join(__dirname,'macos-webrtc-input-worker.ts'),{
  child_process:{spawn:(_path,args)=>{assert.equal(args.join(' '),'--capture-connect input');setImmediate(()=>child.stdout.emit('line',JSON.stringify({type:'ready',credentialInputVersion:1,protectedPromptObservationVersion:version})));return child;}},
  fs:{existsSync:()=>true,mkdirSync(){}},
  readline:{createInterface:({input})=>input},
  '../../../utils/path-manager':{PathManager:{getScreenCaptureHelperCandidates:()=>['/fixture/helper'],getHelperLogDirectory:()=>'/fixture/logs'}},
  '../screen-control-native':{verifyScreenControlExecutable:value=>value},
  './macos-protected-prompt-protocol':protocol,
 });
 return {worker,sent};
}
test('old native capability fails closed before writing a protected request',async()=>{
 const {worker,sent}=workerFixture(undefined);
 await assert.rejects(worker.inspectMacProtectedSystemPrompt(target),/update Screen Control/);
 assert.equal(sent.length,0);await worker.shutdownMacWebRtcInputWorker();
});
test('native transport binds response request and target and rejects a changed window',async()=>{
 const valid=workerFixture(1);
 assert.equal((await valid.worker.inspectMacProtectedSystemPrompt(target)).success,true);
 assert.equal(valid.sent[0].type,'system_prompt');assert.equal(valid.sent[0].action,'observe');
 await valid.worker.shutdownMacWebRtcInputWorker();
 const changed=workerFixture(1,value=>({...value,windowId:43}));
 await assert.rejects(changed.worker.inspectMacProtectedSystemPrompt(target),/Invalid protected prompt observation/);
 await changed.worker.shutdownMacWebRtcInputWorker();
});










