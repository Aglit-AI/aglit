'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const esbuild=require('esbuild');
const directory=__dirname,shared=path.resolve(directory,'../../host-setup-shared/src/contracts');
function evaluate(file,imports){
 const code=esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:file.endsWith('tsx')?'tsx':'ts',format:'cjs',jsx:'automatic',target:'es2022'}).code;
 const module={exports:{}};
 vm.runInNewContext(code,{module,exports:module.exports,require:name=>{if(Object.hasOwn(imports,name))return imports[name];throw Error('Unexpected dependency '+name);},AbortController,console},{filename:file});
 return module.exports;
}
function host({configured=false}={}){
 const contracts=evaluate(path.join(shared,'mobile-agent-setup.ts'),{}),defaults=evaluate(path.join(shared,'account-model-default.ts'),{});
 const {createMobileAgentSetup}=evaluate(path.join(directory,'mobileSetup.ts'),{
  '../../host-setup-shared/src/contracts/mobile-agent-setup':contracts,'../../host-setup-shared/src/contracts/account-model-default':defaults,
  '@aglit-ai/types/generated/runtime-api-types':{RUNTIME_API_ROUTE_DEFS:{}},'./schemaValidation':{validateNativeInput(){throw Error('Cancellation must not configure');}},
 });
 const effects=[],choices=[];let closed=0,stopped=0,configuredWrites=0,providerAborted=false;
 const snapshot={configured,provider_connected:false,assistant_name:'Existing name',model:'',system_prompt:'Preserve instructions'};
 const computer={state:()=>snapshot,configuredProvider:'codex',selectProvider:provider=>choices.push(provider),
  stop:()=>stopped++,client:{execute(){configuredWrites++;throw Error('Cancellation must not save');}},
  connectChatGPT:async(_model,signal)=>new Promise((resolve,reject)=>{
   signal.addEventListener('abort',()=>{providerAborted=true;reject(Error('Sign-in cancelled'));},{once:true});
  }),
 };
 const bridge={invalidate(){},getConnectionState:async()=>({state:'setup'})};
 const jsx=(type,props)=>({type,props});
 const React={useState:value=>[value,()=>{}],useRef:current=>({current}),useEffect:effect=>effects.push(effect)};
 const {NativeComputerHostPage}=evaluate(path.join(directory,'NativeComputerHostPage.tsx'),{
  react:React,'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{findNodeHandle:()=>null,Platform:{OS:'ios'},StyleSheet:{create:value=>value,absoluteFill:{}},Pressable:'Pressable',SafeAreaView:'SafeAreaView',StatusBar:'StatusBar',Text:'Text',View:'View'},
  'react-native-svg':{default:'Svg',Circle:'Circle',Path:'Path'},
  './MobileComputerTermsGate':{MobileComputerTermsGate:'TermsGate'},'./mobileSetup':{createMobileAgentSetup},
  './localHost':{openLocalHost:async()=>({bridge,computer})},'./OnDeviceComputerPage':{ComputerDesktop:'ComputerDesktop'},
  './NativeRuntimeWebView':{NativeRuntimeWebView:'NativeRuntimeWebView'},'./DesktopInputSurface':{DesktopInputSurface:'DesktopInputSurface'},
  './styles':{computerStyles:{}},'./linuxPreviewDiagnostics':{linuxPreviewDiagnostic(){}},
 });
 const tree=NativeComputerHostPage({sourceUrl:'https://console.aglit.ai/setup/local-employee',onClose:()=>closed++});
 tree.props.children.type(tree.props.children.props);
 const cleanup=effects.map(effect=>effect());
 return {bridge,snapshot,choices,cleanup,get closed(){return closed;},get stopped(){return stopped;},get configuredWrites(){return configuredWrites;},get providerAborted(){return providerAborted;}};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('Back from unconfigured native setup closes without saving or disconnecting its computer',async()=>{
 const h=host();await flush();await h.bridge.setup.cancel();
 assert.equal(h.closed,1);assert.equal(h.configuredWrites,0);assert.equal(h.snapshot.configured,false);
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
 assert.equal(h.closed,1);assert.equal(h.providerAborted,true);assert.equal(h.configuredWrites,0);
 assert(h.choices.every(provider=>provider==='codex'));assert.equal(h.snapshot.configured,false);
 h.cleanup.forEach(close=>close?.());
});
