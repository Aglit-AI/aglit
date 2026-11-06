import {act,renderHook,waitFor} from '@testing-library/react';
import {useNewChatProjectDirectory} from './useNewChatProjectDirectory';
import {p1_systemTools} from '../../../generated/tool-client';
jest.mock('../../../generated/tool-client',()=>({p1_systemTools:{system:jest.fn()}}));
const system=jest.mocked(p1_systemTools.system);
beforeEach(()=>{localStorage.clear();system.mockReset();});
test('a fresh client restores the last selected project from the canonical tool',async()=>{
 let saved=['/old'];
 system.mockImplementation(async(args:any)=>{if(args.action==='select_project')saved=[args.path,...saved.filter(p=>p!==args.path)];return {success:true,data:{projects:saved,selected:saved[0]}} as any;});
 const first=renderHook(()=>useNewChatProjectDirectory('account-device-team',{employeeId:'employee',teamId:'team'}));
 await waitFor(()=>expect(first.result.current[0]).toBe('/old'));
 act(()=>first.result.current[1]('/new'));
 await waitFor(()=>expect(system).toHaveBeenCalledWith(expect.objectContaining({action:'select_project',path:'/new',team_id:'team'}),expect.any(String),expect.any(Object)));
 first.unmount();localStorage.clear();
 const second=renderHook(()=>useNewChatProjectDirectory('account-device-team',{employeeId:'employee',teamId:'team'}));
 await waitFor(()=>expect(second.result.current[0]).toBe('/new'));
 expect(second.result.current[2]).toEqual(['/new','/old']);
});
test('a slow restore never overwrites a newer user selection',async()=>{
 let finish!:(v:any)=>void;
 system.mockImplementation((args:any)=>args.action==='get_project_preferences'?new Promise(resolve=>{finish=resolve;}):Promise.resolve({success:true} as any));
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(typeof finish).toBe('function'));
 act(()=>view.result.current[1]('/chosen'));
 await act(async()=>finish({success:true,data:{selected:'/stale',projects:['/stale']}}));
 expect(view.result.current[0]).toBe('/chosen');
});
test('unavailable account sync retains the local last choice and reports the limitation',async()=>{
 localStorage.setItem('aglit.new-chat.project:scope','/retained');system.mockRejectedValue(Error('offline'));
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(view.result.current[3]).toContain('temporarily unavailable'));
 expect(view.result.current[0]).toBe('/retained');
});

test('an unavailable shared project clears the old default rather than using a foreign path',async()=>{
 localStorage.setItem('aglit.new-chat.project:scope','/old');
 system.mockResolvedValue({success:true,data:{selected:null,projects:[],selection_unavailable:true}} as any);
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(view.result.current[3]).toContain('not available on this computer'));
 expect(view.result.current[0]).toBeNull();
});
