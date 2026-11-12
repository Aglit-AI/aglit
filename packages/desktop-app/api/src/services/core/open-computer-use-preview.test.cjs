const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const {transformSync}=require('esbuild');
const filename=path.join(__dirname,'open-computer-use-service.ts');
const compiled=new Module(filename,module);
compiled.filename=filename;compiled.paths=module.paths;
compiled.require=name=>name==='./open-computer-use-worker'?{OPEN_COMPUTER_WORKER_SOURCE:''}:
  name==='./open-computer-use-peer'?{}:name==='./open-computer-use-native-lifecycle'?{}:
  name.endsWith('open-computer-use-release.json')?{files:{}}:require(name);
compiled._compile(transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs',target:'node20'}).code,filename);
const {OpenComputerUseService}=compiled.exports;

function fixture(action){
  const calls=[],audits=[];
  const service=new OpenComputerUseService({onNativeCall:async call=>audits.push(call)});
  const session={closed:false,queued:0,queue:Promise.resolve(),nativeQueue:Promise.resolve(),initialized:Promise.resolve(),
    peer:{request:async(method,params)=>{
      calls.push(params);
      return params.name==='get_app_state'?{content:[
        {type:'text',text:'App=com.example (pid 1)\nWindow: "Document", App: Example.'},
        {type:'image',data:Buffer.from('original-native-frame').toString('base64'),mimeType:'image/png'}
      ]}:{content:[{type:'text',text:'OK'}]};
    }} };
  session.worker={postMessage:()=>{
    Promise.resolve().then(()=>service.dispatch(session,session.active,'tools/call',action))
      .then(()=>session.active.resolve({content:[]}));
  }};
  service.sessions.set(JSON.stringify(['employee','session']),session);
  return {service,session,calls,audits};
}
async function execute(f){
  try{return await f.service.execute('employee','session','native action','Inspect app',undefined,false,async()=>{});}
  finally{clearTimeout(f.session.idle);}
}

test('app actions receive one genuine native frame without explicit screenshot code',async()=>{
  const f=fixture({name:'click',arguments:{app:'com.example',element_index:2}});
  const output=await execute(f);
  assert.equal(output.preview._meta['aglit/openAutomationCapture'].target.appId,'com.example');
  assert.equal(output.result.content.length,0);
  assert.deepEqual(f.calls.map(c=>c.name),['click','get_app_state']);
  assert.equal(f.calls[1].arguments.app,'com.example');
  const frame=f.audits[1].result._meta['aglit/openAutomationCapture'];
  assert.equal(frame.target.appId,'com.example');
  assert.equal(frame.target.windowName,'Document');
});
test('an explicit native snapshot is not captured twice',async()=>{
  const f=fixture({name:'get_app_state',arguments:{app:'com.example'}});
  await execute(f);
  assert.equal(f.calls.length,1);
});
test('listing applications never captures an arbitrary app or desktop',async()=>{
  const f=fixture({name:'list_apps',arguments:{}});
  await execute(f);
  assert.equal(f.calls.length,1);
  assert.equal(f.audits[0].target,undefined);
});
