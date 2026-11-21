const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
function harness({offline=false,changeAccount=false}={}) {
  let context={accountId:'owner',scopeId:'scope',deviceIds:['device'],runtimeBaseUrl:'https://example.test',sessions:{}};
  const calls=[],sessions=[];
  const imports={
    '../config/mobileRuntimeConfig':{getRemoteSurfaceHostUrl:()=>'https://console.example.test'},
    './projectSync':{createMobileProjectSync:()=>({})},'./mobileSsh':{createMobileSsh:()=>()=>{},mobileSshDescription:''},
    './mobileSharedCodexModels':{createMobileSharedCodexModels:()=>({})},
    './remoteManagerTasks':{createMobileRemoteManagerTasks:()=>({description:''})},
    './remoteManagerTerminal':{createMobileRemoteManagerTerminal:()=>({description:''})},
    '@aglit-ai/types/schema/mobile-native-employee-tool.schema.json':{},
    '@aglit-ai/types':{buildEmployeeChatPath:(id, options)=>'/chats?employeeId='+id+'&deviceId='+options.deviceId,createRuntimeApiClient:()=>({url:()=>'/tool'}),RuntimeApiEndpoint:{EXECUTE_TOOL_PUBLIC:'tool'}},
    './schemaValidation':{validateNativeInput:()=>{}},
    '../utils/verifiedMobileDeviceRequest':{performVerifiedMobileDeviceRequest:async(scope,device,request)=>{
      calls.push(request.body);
      if(offline)throw Error('offline');
      const action=request.body.params.arguments.action;
      const data=action==='get_device_metadata'?{deviceId:device,employeeId:'actual-employee'}:
        {success:true,employees:[{employee_id:'actual-employee',device_id:device,devices:[{deviceId:'phone',displayName:'iPhone',icon:'data:image/svg+xml,%3Csvg%2F%3E',capabilities:['screen_view']}]}]};
      if(changeAccount)context={...context,accountId:'another-owner'};
      return {result:{_meta:{result:data}}};
    }},
  };
  const module={exports:{}};
  const filename=path.join(__dirname,'employeeTool.ts');
  vm.runInNewContext(esbuild.transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs',target:'es2022'}).code,
    {module,exports:module.exports,require:name=>{if(Object.hasOwn(imports,name))return imports[name];throw Error(name);},AbortController,URL,setTimeout,clearTimeout,console}, {filename});
  const tool=module.exports.createMobileEmployeeTool(()=>context,()=>[{id:'device',name:'Eglit'},{id:'ungranted',name:'Other'}],async(...args)=>{sessions.push(args);});
  return {tool,calls,sessions};
}
test('automatic mobile inventory uses exact employee identity, noninteractive paired reads and no user impersonation',async()=>{
  const h=harness(),result=await h.tool.promptContext();
  assert.equal(result.partial,false);
  assert.equal(result.employees.length,1);
  assert.equal(result.employees[0].employee_id,'actual-employee');
  assert.equal(h.calls[1].params.arguments.employee_id,'actual-employee');
  assert.ok(h.sessions.every(call=>call[2]===false));
  assert.ok(h.calls.every(call=>call._meta.source==='agent'&&!('__userInitiated' in call.params.arguments)));
});
test('offline employees stay visible with unknown identity and partial inventory',async()=>{
  const result=await harness({offline:true}).tool.promptContext();
  assert.equal(result.partial,true);
  assert.equal(result.employees[0].name,'Eglit');
  assert.equal(result.unavailable_devices[0].device_id,'device');
  assert.equal(result.employees[0].employee_id,undefined);
});
test('account changes discard all prior owner names and device data',async()=>{
  const result=await harness({changeAccount:true}).tool.promptContext();
  assert.equal(result.partial,true);
  assert.equal(result.employees.length,0);
});

test('a peripheral fullscreen link keeps the owning computer in the path',async()=>{
  const {tool}=harness();
  const result=await tool.execute({action:'list_devices',employee_id:'device'});
  const url=new URL(result.devices[0].fullscreen_url);
  assert.equal(url.origin,'https://console.example.test');
  assert.equal(url.pathname,'/chats');
  assert.equal(url.searchParams.get('employeeId'),'actual-employee');
  assert.equal(url.searchParams.get('deviceId'),'phone');
  assert.equal(url.searchParams.get('desktopFullscreen'),'1');
  assert.equal(tool.devicePresentation('device','actual-employee','phone').name,'iPhone');
  assert.equal(tool.devicePresentation('device','wrong-employee','phone'),undefined);
});
