const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { transformSync } = require('esbuild');
const source = transformSync(fs.readFileSync(path.join(__dirname,'CompanyEmailLoginDialog.tsx'),'utf8'), {
  loader:'tsx', format:'cjs', jsx:'automatic', define:{'import.meta.env':'{}'},
}).code;
function fixture(native) {
  const web = [], module = {exports:{}};
  const window = { electronAPI: native ? {devEmailSignIn:native} : undefined,
    location:{hostname:'dev.aglit.ai',origin:'https://dev.aglit.ai',pathname:'/',search:''} };
  const config = {getRemoteDeviceId:()=>null,getRemoteSessionClientId:()=> 'client',
    setPublicChatAuthSessionId:()=>{},setRemoteUserEmail:()=>{}};
  const modules = {
    react:{memo:f=>f,useMemo:f=>f(),useCallback:f=>f,useRef:value=>({current:value})},
    'react/jsx-runtime':require('react/jsx-runtime'),
    '../../../types/src/private-dev-account':{privateDevAccountValue:()=>''},
    '@aglit-ai/public-api-client':{createPublicApiClient:()=>({invoke:async(route)=>{web.push(route);return {};}})},
    '@aglit-ai/shared-ui':{CompanyEmailLoginDialog:()=>null},
    '@aglit-ai/types':{isLocalDevHostname:()=>false,getProductionAppOrigin:()=> 'https://dev.aglit.ai',getLocalPublicApiOrigin:()=>null},
    '../analytics':{default:{trackEvent:()=>{}}},'../api/runtime-api':{runtimeAPI:{}},
    '../config/api':config,'../stores/remoteResolvedContextStore':{},'../utils/remoteSurfaceAuthApi':{},
  };
  vm.runInNewContext(source,{module,exports:module.exports,window,URL,Error,require:name=>{
    if (!(name in modules)) throw Error('Unexpected import '+name);
    return modules[name];
  }});
  const element = module.exports.CompanyEmailLoginDialog({isOpen:true,onSuccess:()=>{}});
  return {props:element.props,web};
}
test('native email login uses the same protected bridge for request and verification',async()=>{
  const calls=[];
  const f=fixture(async input=>{calls.push(input);return {available:true,ok:true};});
  assert.equal((await f.props.onRequestCode('allen@aglit.ai')).ok,true);
  const result=await f.props.onVerifyCode('allen@aglit.ai','123456');
  assert.equal(result.ok,true);
  assert.equal(result.payload.authenticated,false,'account login must not claim device pairing');
  assert.deepEqual(calls.map(x=>x===null?'probe':x.code?'verify':'request'),['probe','request','verify']);
  assert.deepEqual(f.web,[]);
});
test('native denial never replays the code against browser authentication',async()=>{
  const f=fixture(async input=>{if(input?.code)throw Error('Original frame required');return {available:true,ok:true};});
  await f.props.onRequestCode('allen@aglit.ai');
  const result=await f.props.onVerifyCode('allen@aglit.ai','123456');
  assert.equal(result.ok,false);
  assert.match(result.message,/Original frame required/);
  assert.deepEqual(f.web,[]);
});
test('ordinary browser login retains its existing public request transport',async()=>{
  const f=fixture();
  assert.equal((await f.props.onRequestCode('allen@aglit.ai')).ok,true);
  assert.deepEqual(f.web,['/auth/email/request-code']);
});
