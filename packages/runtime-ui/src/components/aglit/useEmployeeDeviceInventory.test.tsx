import { act, renderHook } from '@testing-library/react';
import { p1_employeeTools } from '../../generated/tool-client';
import { useEmployeeDeviceInventory } from './useEmployeeDeviceInventory';
let mockScope={cacheEpoch:0,authReady:true,activeContext:{deviceId:'host',resolvedEmployeeId:'employee'}};
jest.mock('../../stores/remoteScopeStore',()=>({useRemoteScopeStore:(selector:(state:unknown)=>unknown)=>selector(mockScope)}));
jest.mock('../../generated/tool-client',()=>({p1_employeeTools:{employee:jest.fn()}}));
jest.mock('./employee-settings-target',()=>({resolveEmployeeSettingsTarget:jest.fn(()=>{throw Error('Unexpected discovery');})}));
const execute=p1_employeeTools.employee as jest.Mock;
function value(host='host',employee='employee',peer=false) {
 return {success:true,action:'list_devices',employees:[
  {employee_id:employee,device_id:host,devices:[{deviceId:host+'-sim',displayName:'Saved simulator'}]},
  ...(peer?[{employee_id:'peer',device_id:'peer-host',devices:[{deviceId:'printer',displayName:'Bambu'}]}]:[]),
 ]};
}
beforeEach(()=>{
 jest.useFakeTimers();execute.mockReset();
 mockScope={cacheEpoch:0,authReady:true,activeContext:{deviceId:'host',resolvedEmployeeId:'employee'}};
 execute.mockImplementation(async args=>({success:true,data:value('host','employee',!args.employee_id)}));
});
afterEach(()=>jest.useRealTimers());
it('waits for authentication, then fetches self promptly and all rows through the selected host only',async()=>{
 mockScope.authReady=false;
 const view=renderHook(({open})=>useEmployeeDeviceInventory(open,'host'),{initialProps:{open:true}});
 expect(execute).not.toHaveBeenCalled();
 mockScope.authReady=true;
 await act(async()=>{view.rerender({open:true});});
 expect(execute).toHaveBeenCalledTimes(2);
 expect(execute.mock.calls[0][0]).toEqual({action:'list_devices',employee_id:'employee'});
 expect(execute.mock.calls[1][0]).toEqual({action:'list_devices'});
 for(const call of execute.mock.calls)expect(call[2]).toMatchObject({deviceId:'host',employeeId:'employee',persistExecution:false});
 expect((view.result.current.value as ReturnType<typeof value>).employees).toHaveLength(2);
 view.unmount();
});
it('never exposes a late inventory response after the selected owner changes',async()=>{
 let resolveOld!:(response:unknown)=>void;
 const old=new Promise(resolve=>{resolveOld=resolve;});
 execute.mockImplementation((_args,_reason,options)=>options.deviceId==='host'?old:Promise.resolve({
  success:true,data:value('new-host','new-employee'),
 }));
 const view=renderHook(({host})=>useEmployeeDeviceInventory(true,host),{initialProps:{host:'host'}});
 mockScope={cacheEpoch:1,authReady:true,activeContext:{deviceId:'new-host',resolvedEmployeeId:'new-employee'}};
 await act(async()=>{view.rerender({host:'new-host'});});
 await act(async()=>{resolveOld({success:true,data:value()});});
 expect((view.result.current.value as ReturnType<typeof value>).employees[0].device_id).toBe('new-host');
 expect(execute.mock.calls.filter(call=>call[2].deviceId==='host')).toHaveLength(1);
 view.unmount();
});
it('refreshes persisted assignments while open and stops polling when the menu closes',async()=>{
 const view=renderHook(({open})=>useEmployeeDeviceInventory(open,'host'),{initialProps:{open:true}});
 await act(async()=>{});
 expect(execute).toHaveBeenCalledTimes(2);
 await act(async()=>{jest.advanceTimersByTime(15000);});
 expect(execute).toHaveBeenCalledTimes(4);
 await act(async()=>{view.rerender({open:false});});
 await act(async()=>{jest.advanceTimersByTime(30000);});
 expect(execute).toHaveBeenCalledTimes(4);
 view.unmount();
});
