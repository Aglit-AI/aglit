'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),ts=require('typescript');
let calls=[],offline=false,wrongHost=false;
const local={employeeId:'employee-local',deviceId:'host-local',name:'Dev',local:true};
const peer={employeeId:'employee-peer',deviceId:'host-peer',name:'Other Dev',local:false,fingerprint:'a'.repeat(64)};
const localValue={success:true,action:'list_devices',employees:[{employee_id:local.employeeId,device_id:local.deviceId,devices:[{deviceId:'simulator',displayName:'Existing simulator'}]}]};
const context={employeeId:local.employeeId};
const sourcePath=require.resolve('./employee-device-inventory.ts');
const loaded=new Module(sourcePath,module);loaded.filename=sourcePath;loaded.paths=module.paths;
loaded.require=name=>{
 if(name==='tsyringe')return {container:{resolve:()=>({})}};
 if(name==='../core/file-storage-manager')return {FileStorageManager:class {}};
 if(name==='./employee-device-settings')return {employeeDeviceSettings:async args=>{calls.push(['local',args]);return localValue}};
 if(name==='./private-employee-tools')return {
  privateEmployeeRoster:async()=>{calls.push(['roster']);return {employees:[local,peer],unavailable:[]}},
  executePrivateEmployeeTool:async(_storage,owner,name,args,ctx)=>{
   calls.push(['peer',owner,name,args,Boolean(ctx.abortSignal)]);
   if(offline)throw Error('Offline');
   return {isError:false,_meta:{result:{success:true,action:'list_devices',employees:[{
    employee_id:owner.employeeId,device_id:wrongHost?'unrelated-host':owner.deviceId,
    devices:[{deviceId:'printer',displayName:'Paired printer'}]}]}}};
  }};
 return require(name);
};
loaded._compile(ts.transpileModule(fs.readFileSync(sourcePath,'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,sourcePath);
const {listEmployeeDevices,matchPrivateEmployeeDevices}=loaded.exports;
test('a self read uses saved assignments without waiting for the roster or contacting peers',async()=>{
 calls=[];const out=await listEmployeeDevices(context,local.employeeId);
 assert.deepEqual(out,localValue);assert.deepEqual(calls,[['local',{action:'list_devices'}]]);
});
test('all employee rows reuse the signed private tool path with exact peer ownership',async()=>{
 calls=[];offline=false;wrongHost=false;const out=await listEmployeeDevices(context);
 assert.equal(out.partial,false);assert.equal(out.employees.length,2);
 const request=calls.find(c=>c[0]==='peer');
 assert.equal(request[2],'p1_employee');assert.deepEqual(request[3],{action:'list_devices',employee_id:peer.employeeId});assert.equal(request[4],true);
 assert.equal(out.employees.find(e=>e.device_id===peer.deviceId).devices[0].displayName,'Paired printer');
});
test('an unavailable peer is explicit and never erases the local saved inventory',async()=>{
 offline=true;const out=await listEmployeeDevices(context);
 assert.equal(out.partial,true);assert.equal(out.employees.length,1);
 assert.equal(out.employees[0].devices[0].deviceId,'simulator');
 assert.equal(out.unavailable_devices[0].device_id,peer.deviceId);offline=false;
});
test('peer identity mismatches, duplicate responses and malformed devices are rejected',()=>{
 const valid={success:true,action:'list_devices',employees:[{employee_id:peer.employeeId,device_id:peer.deviceId,devices:[]}]};
 assert.equal(matchPrivateEmployeeDevices(valid,peer).device_id,peer.deviceId);
 for(const data of [null,{...valid,success:false},{...valid,employees:[...valid.employees,...valid.employees]},
  {...valid,employees:[{...valid.employees[0],device_id:'other-host'}]},
  {...valid,employees:[{...valid.employees[0],employee_id:'other-employee'}]},
  {...valid,employees:[{...valid.employees[0],devices:null}]}])
  assert.throws(()=>matchPrivateEmployeeDevices(data,peer));
});
test('a mismatched peer response remains unavailable rather than appearing as no devices',async()=>{
 wrongHost=true;const out=await listEmployeeDevices(context);
 assert.equal(out.partial,true);assert.equal(out.employees.length,1);assert.equal(out.unavailable_devices[0].employee_id,peer.employeeId);wrongHost=false;
});
