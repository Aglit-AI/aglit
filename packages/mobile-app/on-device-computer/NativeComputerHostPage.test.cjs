'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const esbuild=require('esbuild');
const directory=__dirname,shared=path.resolve(directory,'../../host-setup-shared/src/contracts');
function evaluate(file,imports,globals={}){
 const code=esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:file.endsWith('tsx')?'tsx':'ts',format:'cjs',jsx:'automatic',target:'es2022'}).code;
 const module={exports:{}};
 vm.runInNewContext(code,{module,exports:module.exports,require:name=>{if(Object.hasOwn(imports,name))return imports[name];throw Error('Unexpected dependency '+name);},AbortController,console,...globals},{filename:file});
 return module.exports;
}
function setupAdapter(){
 const contracts=evaluate(path.join(shared,'mobile-agent-setup.ts'),{}),defaults=evaluate(path.join(shared,'account-model-default.ts'),{});
 const validation={validateNativeInput(){throw Error('Test must not configure');}};
 const modelSelection=evaluate(path.join(directory,'mobileModelSelection.ts'),{
  '@aglit-ai/types/schema/mobile-model-selection.schema.json':{},'./schemaValidation':validation,
 });
 return evaluate(path.join(directory,'mobileSetup.ts'),{
  '../../host-setup-shared/src/contracts/mobile-agent-setup':contracts,'../../host-setup-shared/src/contracts/account-model-default':defaults,
  '@aglit-ai/types/generated/runtime-api-types':{RUNTIME_API_ROUTE_DEFS:{}},'./schemaValidation':validation,'./mobileModelSelection':modelSelection,
 }).createMobileAgentSetup;
}
function host({configured=false,recoveryNotice=''}={}){
 const createMobileAgentSetup=setupAdapter();
 const effects=[],choices=[];let closed=0,reviewedTerms=0,stopped=0,configuredWrites=0,providerAborted=false,noticeDismissed=0;
 const snapshot={configured,provider_connected:false,assistant_name:'Existing name',model:'',system_prompt:'Preserve instructions'};
 const computer={state:()=>snapshot,configuredProvider:'codex',selectProvider:provider=>choices.push(provider),
  stop:()=>stopped++,client:{execute(){configuredWrites++;throw Error('Cancellation must not save');}},
  connectChatGPT:async(_model,signal)=>new Promise((resolve,reject)=>{
   signal.addEventListener('abort',()=>{providerAborted=true;reject(Error('Sign-in cancelled'));},{once:true});
  }),
 };
 const bridge={invalidate(){},getConnectionState:async()=>({state:'setup'})};
 const jsx=(type,props)=>({type,props});
 let stateIndex=0;
 const values=[];
 const React={useState:value=>{const index=stateIndex++;if(!(index in values))values[index]=value;return [values[index],next=>{values[index]=typeof next==='function'?next(values[index]):next;if(index===0&&values[index]===true)reviewedTerms++;}];},useRef:current=>({current}),useEffect:effect=>effects.push(effect)};
 const {NativeComputerHostPage}=evaluate(path.join(directory,'NativeComputerHostPage.tsx'),{
  react:React,'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{findNodeHandle:()=>null,Platform:{OS:'ios'},StyleSheet:{create:value=>value,absoluteFill:{}},Pressable:'Pressable',SafeAreaView:'SafeAreaView',StatusBar:'StatusBar',Text:'Text',View:'View'},
  'react-native-svg':{default:'Svg',Circle:'Circle',Path:'Path'},
  './MobileComputerTermsGate':{MobileComputerTermsGate:'TermsGate'},'./mobileSetup':{createMobileAgentSetup},
  './localHost':{openLocalHost:async()=>({bridge,computer,storageRecoveryNotice:recoveryNotice,dismissStorageRecoveryNotice:()=>noticeDismissed++})},'./OnDeviceComputerPage':{ComputerDesktop:'ComputerDesktop'},
  './NativeRuntimeWebView':{NativeRuntimeWebView:'NativeRuntimeWebView'},'./DesktopInputSurface':{DesktopInputSurface:'DesktopInputSurface'},
  './styles':{computerStyles:{}},'./linuxPreviewDiagnostics':{linuxPreviewDiagnostic(){}},
  './taskNotifications':{consumeNativeTaskNotificationTarget:()=>null,subscribeNativeTaskNotificationTarget:()=>()=>{}},
 });
 function render(){stateIndex=0;const tree=NativeComputerHostPage({sourceUrl:'https://console.aglit.ai/setup/local-employee',onClose:()=>closed++});return tree.props.children.type(tree.props.children.props);}
 render();
 const cleanup=effects.map(effect=>effect());
 return {bridge,snapshot,choices,cleanup,render,get noticeDismissed(){return noticeDismissed;},get closed(){return closed;},get reviewedTerms(){return reviewedTerms;},get stopped(){return stopped;},get configuredWrites(){return configuredWrites;},get providerAborted(){return providerAborted;}};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('mobile setup offers an available team pool even if local provider readiness fails',async()=>{
 const accountId='local:team-pool:'+'a'.repeat(32),error=Error('Local provider account read failed');
 const model={id:'gpt-6-luna',name:'Luna'};
 let selected=false,poolAvailable=true,fail=true;
 const computer={configuredProvider:'codex',selectProvider(){},providerSupported:provider=>provider==='codex',
  providerStatus:async()=>{if(fail)throw error;return selected;},providerModels:async()=>[model],
  providerAccounts:async()=>poolAvailable?[{id:accountId,label:'Model Account Pool',selected}]:[],
  selectProviderAccount:async id=>{assert.equal(id,accountId);selected=true;},state:()=>({configured:false,assistant_name:'New employee'}),
 };
 const {adapter}=setupAdapter()(computer,{editing:()=>false,saved:async()=>{},cancelled(){}});
 const initial=await adapter.getState();
 assert.equal(initial.account.status,'sign-in-required');
 assert.equal(initial.accounts[0].id,accountId);
 await adapter.selectAccount({provider:'codex',accountId});
 await assert.rejects(adapter.getState(),failure=>failure===error);
 fail=false;
 const pooled=await adapter.getState();
 assert.equal(pooled.account.status,'connected');assert.equal(pooled.account.accountId,accountId);
 assert.equal(pooled.account.defaultModel,model.id);
 poolAvailable=false;selected=false;fail=true;
 await assert.rejects(adapter.getState(),failure=>failure===error);
});
test('Back from unconfigured native setup returns to terms without saving or disconnecting its computer',async()=>{
 const h=host();await flush();await h.bridge.setup.cancel();
 assert.equal(h.closed,0);assert.equal(h.reviewedTerms,1);assert.equal(h.configuredWrites,0);assert.equal(h.snapshot.configured,false);
 assert.equal(h.snapshot.assistant_name,'Existing name');assert.equal(h.snapshot.system_prompt,'Preserve instructions');
 h.cleanup.forEach(close=>close?.());assert.equal(h.stopped,1);
});
test('Back still closes configured setup and a disposed setup cannot close again',async()=>{
 const h=host({configured:true});await flush();await h.bridge.setup.cancel();assert.equal(h.closed,1);
 h.cleanup.forEach(close=>close?.());await assert.rejects(h.bridge.setup.cancel(),/Computer setup closed/);assert.equal(h.closed,1);
});
test('Back aborts the owned sign-in while preserving the original provider and configuration',async()=>{
 const h=host();await flush();const pending=h.bridge.setup.connectProvider({provider:'codex',source:'new-login'});
 const failure=assert.rejects(pending,/Sign-in cancelled/);await h.bridge.setup.cancel();await failure;
 assert.equal(h.closed,0);assert.equal(h.reviewedTerms,1);assert.equal(h.providerAborted,true);assert.equal(h.configuredWrites,0);
 assert(h.choices.every(provider=>provider==='codex'));assert.equal(h.snapshot.configured,false);
 h.cleanup.forEach(close=>close?.());
});

test('missing saved data notice keeps the configured employee open and can be dismissed without setup',async()=>{
 const notice='Saved chats weren’t found on this device. Your settings have been kept.';
 const h=host({configured:true,recoveryNotice:notice});await flush();
 const flatten=node=>Array.isArray(node)?node.flatMap(flatten):node&&typeof node==='object'?[node,...flatten(node.props?.children)]:[node];
 const nodes=flatten(h.render());assert(nodes.includes(notice));
 assert(nodes.some(node=>node?.type==='NativeRuntimeWebView'));assert(!nodes.includes('Unable to open computer'));
 const dismiss=nodes.find(node=>node?.props?.accessibilityLabel==='Dismiss missing saved data notice');assert(dismiss);
 dismiss.props.onPress();assert.equal(h.noticeDismissed,1);assert(!flatten(h.render()).includes(notice));
 assert.equal(h.snapshot.configured,true);assert.equal(h.configuredWrites,0);assert.equal(h.closed,0);
 h.cleanup.forEach(close=>close?.());
});

function approvalHarness(){
 let now=0;const timers=new Map(),listeners=new Set();
 class Clock extends Date {static now(){return now;}}
 const globals={Date:Clock,setTimeout:(fn,ms)=>{const id={};timers.set(id,{at:now+ms,fn});return id;},clearTimeout:id=>timers.delete(id)};
 const trust=evaluate(path.join(directory,'toolTrust.ts'),{'@aglit-ai/runtime-api/provider/prompt':require('../../runtime-api/provider/prompt.cjs'),'@aglit-ai/runtime-api/provider/approval-policy':require('../../runtime-api/provider/approval-policy.cjs')});
 const AppState={currentState:'active',addEventListener:(_event,listener)=>{listeners.add(listener);return {remove:()=>listeners.delete(listener)};}};
 const approval=evaluate(path.join(directory,'toolApproval.ts'),{'react-native':{AppState,Alert:{alert(){throw Error('Shared presenter must be used');}}},'./toolTrust':trust},globals);
 return {trust,approval,globals,advance(ms){now+=ms;for(const [id,timer] of timers)if(timer.at<=now){timers.delete(id);timer.fn();}},background(){AppState.currentState='background';for(const listener of [...listeners])listener('background');},get timers(){return timers.size;}};
}
test('shared mobile approval allows human review beyond 90 seconds and remains exact and one use',async()=>{
 const h=approvalHarness(),signal=new AbortController();let approve,seen,executions=0;
 const input={action:'terminal_execute',command:'echo original',content:'original'};
 const result=h.trust.executeApprovedMobileTool(input,signal.signal,(snapshot,abort)=>h.approval.requestMobileToolApproval(snapshot,abort,'Phone',(value)=>{seen=value;return new Promise(resolve=>{approve=resolve;});}),async value=>{executions++;return value.content;});
 input.content='changed';h.advance(120000);assert.equal(seen.content,'original');approve(true);
 assert.equal(await result,'original');assert.equal(executions,1);assert.equal(h.timers,0);
 const consume=await h.approval.requestMobileToolApproval({action:'files_write'},signal.signal,'Phone',async()=>true);
 assert.equal(consume(),true);assert.equal(consume(),false);
});
test('mobile approval still revokes on expiry, abort and background before execution',async()=>{
 for(const revoke of ['expiry','abort','background']){
  const h=approvalHarness(),signal=new AbortController();let decide;
  const pending=h.approval.requestMobileToolApproval({action:'files_write'},signal.signal,'Phone',()=>new Promise(resolve=>{decide=resolve;}));
  if(revoke==='expiry')h.advance(h.trust.MOBILE_TOOL_APPROVAL_TIMEOUT_MS);
  if(revoke==='abort')signal.abort();
  if(revoke==='background')h.background();
  decide(true);assert.equal((await pending)(),false);assert.equal(h.timers,0);
 }
 const h=approvalHarness(),signal=new AbortController();
 const consume=await h.approval.requestMobileToolApproval({action:'files_write'},signal.signal,'Phone',async()=>true);
 h.background();assert.equal(consume(),false);
});
test('shared chat approval uses the same human review deadline and rejects mismatched actions',async()=>{
 const h=approvalHarness();
 const {NativeSessionStore}=evaluate(path.join(directory,'sessionStore.ts'),{'@aglit-ai/types':{COMPUTER_TOOL_ICONS:{}},'./mobileTurnTiming':{startMobileTurnTiming(){}},'./nativeActivityStreams':{nativeActivityIdentity(){}},'./toolTrust':h.trust},h.globals);
 const store=await NativeSessionStore.open({employeeId:'phone',deviceId:'device',state:()=>({assistant_name:'Phone',model:'codex',provider_connected:true}),persistence:{load:async()=>null,save:async()=>{}},runner:()=>{},uuid:()=> 'chat'});
 const chat=await store.create(),input={action:'files_write',path:'/note.txt',content:'original'};
 store.sessions.get(chat.id).conversation.toolExecutions.push({id:'tool',arguments:input,toolName:'local_tool',presentation:{}});
 const abort=new AbortController();const pending=store.requestToolApproval(chat.id,'tool',input,abort.signal);await flush();
 h.advance(120000);store.decideToolApproval(chat.id,'tool',true);assert.equal(await pending,true);assert.equal(h.timers,0);
 await assert.rejects(store.requestToolApproval(chat.id,'other',{action:'files_write'},abort.signal),/does not match/);
 const expired=store.requestToolApproval(chat.id,'tool',input,abort.signal);await flush();h.advance(h.trust.MOBILE_TOOL_APPROVAL_TIMEOUT_MS);assert.equal(await expired,false);
});
test('mobile MCP call deadline includes human review plus tool execution',async()=>{
 const h=approvalHarness();let options;
 class Client {async connect(){} async callTool(_input,_schema,value){options=value;return {content:[{type:'text',text:'{}'}]};}}
 class Server {setRequestHandler(){} async connect(){}}
 const {MiniComputerMcp}=evaluate(path.join(directory,'mcp.ts'),{
  '@modelcontextprotocol/sdk/client/index.js':{Client},'@modelcontextprotocol/sdk/server/index.js':{Server},
  '@modelcontextprotocol/sdk/inMemory.js':{InMemoryTransport:{createLinkedPair:()=>[{},{}]}},
  '@modelcontextprotocol/sdk/types.js':{CallToolRequestSchema:{},ListToolsRequestSchema:{}},
  '@aglit-ai/types/generated/runtime-api-types':{RUNTIME_API_ROUTE_DEFS:{executeOnDeviceComputerTool:{requestBodySchema:{}}}},
  './schemaValidation':{validateNativeInput(){}},'./toolTrust':h.trust,'./toolApproval':h.approval,
 });
 const mcp=new MiniComputerMcp(async()=>({}));await mcp.call({action:'files_write'});
 assert.equal(options.timeout,h.trust.MOBILE_TOOL_APPROVAL_TIMEOUT_MS+120000);
});
test('native file activity claims modifications only after a successful mutation receipt',()=>{
 const {getSessionFileActivityItems,buildSessionFileActivityStream}=evaluate(path.resolve(directory,'../../runtime-ui/src/components/chat/live-stream/sessionFileActivityStream.ts'),{
  '@aglit-ai/types':{WELL_KNOWN_APP_IDS:{FILE:'file'}},
  '../../../stores/liveStreamStore':{getFileFrames:stream=>(stream.frames??[]).filter(frame=>frame.type==='file'),getVisualFrames:()=>[],isFileStream:stream=>stream.type==='file'},
 });
 const requested={streamId:'mini-files:receipt',sessionId:'chat',type:'file',appId:'file',windowId:'/home/mobile/test.txt',windowName:'test.txt',timestamp:1,status:'running',frames:[]};
 assert.equal(getSessionFileActivityItems([requested],'chat').length,0);
 assert.equal(buildSessionFileActivityStream('chat',[{...requested,status:'error'}]),null);
 const read={...requested,status:'ended',frames:[{type:'file',operation:'read',timestamp:2,after:'hello',metadata:{filePath:requested.windowId}}]};
 assert.equal(getSessionFileActivityItems([read],'chat').length,0);
 const completed={...read,frames:[{...read.frames[0],operation:'update'}]};
 assert.equal(getSessionFileActivityItems([completed],'chat').length,1);
 assert.equal(buildSessionFileActivityStream('chat',[completed]).status,'ended');
 // A later rejected request does not erase an earlier successful file change.
 assert.equal(getSessionFileActivityItems([{...completed,status:'error'}],'chat').length,1);
});
test('native chat approvals use scoped canonical endpoints once, never the desktop tool fallback',async()=>{
 const decisions=[];let fail=false;
 const api=evaluate(path.resolve(directory,'../../runtime-ui/src/utils/chatApprovalRequests.ts'),{
  '../api/runtime-api':{runtimeAPI:{getContext:()=> 'desktop',approvePendingTool:async(id,options)=>{decisions.push({action:'approve',id,options});if(fail)throw Error('Uncertain decision');return {success:true};},rejectPendingTool:async(id,options)=>{decisions.push({action:'reject',id,options});return {success:true};}}},
  '../config/remote-runtime':{getRemoteRuntime:()=>({enabled:false})},
  '../hooks/useToolsAPI':{executeTool:()=>{throw Error('Legacy desktop approval must not execute');}},
  '../api/private-native-runtime':{isPrivateNativeRuntimeView:()=>true},
 });
 await api.approvePendingToolRequest({toolExecutionId:'tool',employeeId:'phone',sessionId:'chat'});
 assert.equal(decisions.length,1);assert.equal(decisions[0].options.employeeId,'phone');assert.equal(decisions[0].options.sessionId,'chat');
 await api.rejectPendingToolRequest({toolExecutionId:'tool2',employeeId:'phone',sessionId:'chat',reason:'Rejected'});
 assert.equal(decisions.length,2);assert.equal(decisions[1].action,'reject');
 fail=true;await assert.rejects(api.approvePendingToolRequest({toolExecutionId:'tool3',employeeId:'phone',sessionId:'chat'}),/Uncertain decision/);
 assert.equal(decisions.length,3);
});
