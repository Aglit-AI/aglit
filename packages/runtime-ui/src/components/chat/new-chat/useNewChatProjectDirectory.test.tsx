import {act,renderHook,waitFor} from '@testing-library/react';
import {useNewChatProjectDirectory} from './useNewChatProjectDirectory';
import {p1_systemTools} from '../../../generated/tool-client';
jest.mock('../../../generated/tool-client',()=>({p1_systemTools:{system:jest.fn()}}));
jest.mock('./useProjectEmployeeIdentity',()=>({useProjectEmployeeIdentity:(employeeId:string)=>employeeId}));
const system=jest.mocked(p1_systemTools.system);
beforeEach(()=>{localStorage.clear();system.mockReset();});
const project = {id:'monorepo',name:'monorepo',path:'/work/monorepo',enabled:true};
const catalog = {success:true,data:{team_projects:[project]}} as Awaited<ReturnType<typeof system>>;

test('a new draft has no project even when prior and synced choices exist',async()=>{
 localStorage.setItem('aglit.new-chat.project:scope','/prior');
 system.mockResolvedValue(catalog);
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(view.result.current[2]).toEqual([project.path,'/prior']));
 expect(view.result.current[0]).toBeNull();
 expect(view.result.current[4]).toBeUndefined();
});
test('clearing a launched draft keeps the project in recents but not selected',async()=>{
 system.mockResolvedValue(catalog);
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(view.result.current[2]).toContain(project.path));
 act(()=>view.result.current[1](project.path));
 expect(view.result.current[0]).toBe(project.path);
 expect(view.result.current[4]).toBe(project.name);
 act(()=>view.result.current[5]());
 expect(view.result.current[0]).toBeNull();
 expect(view.result.current[4]).toBeUndefined();
 expect(view.result.current[2]).toContain(project.path);
});
test('a delayed catalog does not overwrite the explicit draft selection',async()=>{
 let finish!:(result:typeof catalog)=>void;
 system.mockImplementation(args=>args.action==='get_team_projects'?new Promise(resolve=>{finish=resolve;}):Promise.resolve(catalog));
 const view=renderHook(()=>useNewChatProjectDirectory('scope',{employeeId:'employee'}));
 await waitFor(()=>expect(typeof finish).toBe('function'));
 act(()=>view.result.current[1]('/chosen'));
 await act(async()=>finish(catalog));
 expect(view.result.current[0]).toBe('/chosen');
});

test('the Code page still restores its scoped review project',async()=>{
 localStorage.setItem('aglit.new-chat.project:code:scope',project.path);
 system.mockResolvedValue(catalog);
 const view=renderHook(()=>useNewChatProjectDirectory('code:scope',{employeeId:'employee',reviewOnly:true}));
 await waitFor(()=>expect(view.result.current[0]).toBe(project.path));
 act(()=>view.result.current[5]());
 expect(view.result.current[0]).toBe(project.path);
});
