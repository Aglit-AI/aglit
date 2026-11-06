import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {ProjectDirectoryPicker} from './ProjectDirectoryPicker';
import {browseProject} from './projectDirectory';
jest.mock('../../../generated/tool-client',()=>({p1_fileTools:{file:jest.fn()}}));
jest.mock('../../../api/runtime-api',()=>({getRuntimeAPI:()=>({requestEndpoint:()=>Promise.resolve({folders:[]})})}));
jest.mock('../../../api/private-native-runtime',()=>({isMobileNativeRuntimeView:()=>false}));
jest.mock('../../Dialog',()=>({Dialog:({children,title}:any)=><div role="dialog"><h1>{title}</h1>{children}</div>}));
jest.mock('./projectDirectory',()=>({browseProject:jest.fn(),projectName:(p:string)=>p.split('/').pop(),projectSeparator:()=> '/',directoryCompletionQuery:()=>({})}));
const browse=jest.mocked(browseProject);
beforeEach(()=>{browse.mockReset();browse.mockResolvedValue({path:'/repo',parent:'/',directories:[]} as any);});
test('opens on recent projects without browsing folders; New project reveals the directory form',async()=>{
 render(<ProjectDirectoryPicker employeeId="employee" value="/repo" projects={['/repo']} supported onSelect={jest.fn()} onClose={jest.fn()}/>);
 expect(screen.getByText('Recent projects')).toBeTruthy();
 expect(screen.queryByRole('combobox')).toBeNull();
 expect(browse).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'New project'}));
 await waitFor(()=>expect(screen.getByRole('combobox')).toBeTruthy());
 await waitFor(()=>expect(browse).toHaveBeenCalledWith('employee','/repo'));
 fireEvent.click(screen.getByRole('button',{name:'Back'}));
 expect(screen.queryByRole('combobox')).toBeNull();
});
test('choosing a recent project validates that path without exposing the folder form',async()=>{
 const select=jest.fn(),close=jest.fn();
 render(<ProjectDirectoryPicker employeeId="employee" value={null} projects={['/repo']} supported onSelect={select} onClose={close}/>);
 fireEvent.click(screen.getByRole('button',{name:'repo'}));
 await waitFor(()=>expect(select).toHaveBeenCalledWith('/repo'));
 expect(close).toHaveBeenCalledTimes(1);expect(screen.queryByRole('combobox')).toBeNull();
});
