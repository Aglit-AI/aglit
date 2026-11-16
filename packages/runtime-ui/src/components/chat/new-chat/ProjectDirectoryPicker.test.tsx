import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {ProjectDirectoryPicker} from './ProjectDirectoryPicker';
import {browseProject} from './projectDirectory';
import {p1_systemTools} from '../../../generated/tool-client';
jest.mock('../../../generated/tool-client',()=>({p1_fileTools:{file:jest.fn()},p1_systemTools:{system:jest.fn()}}));
jest.mock('../../../api/private-native-runtime',()=>({isMobileNativeRuntimeView:()=>false}));
jest.mock('../../Dialog',()=>({Dialog:({children,title}:any)=><div role="dialog"><h1>{title}</h1>{children}</div>}));
jest.mock('./projectDirectory',()=>({browseProject:jest.fn(),projectName:(p:string)=>p.split('/').pop(),projectSeparator:()=> '/',directoryCompletionQuery:()=>({})}));
const browse=jest.mocked(browseProject);
beforeEach(()=>{jest.mocked(p1_systemTools.system).mockReset();jest.mocked(p1_systemTools.system).mockResolvedValue({success:true,data:{action:"get_team_projects",success:true,projects:[],team_projects:[]}} as any);browse.mockReset();browse.mockResolvedValue({path:'/repo',parent:'/',directories:[]} as any);});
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

test('loads authorized team projects through the shared tool client',async()=>{
 jest.mocked(p1_systemTools.system).mockResolvedValue({success:true,data:{action:'get_team_projects',success:true,projects:[],team_projects:[{id:'shared',name:'Shared project',path:'/shared',enabled:true}]}} as any);
 render(<ProjectDirectoryPicker employeeId="employee" teamId="team" value={null} projects={[]} supported onSelect={jest.fn()} onClose={jest.fn()}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Shared project'})).toBeTruthy());
 expect(p1_systemTools.system).toHaveBeenCalledWith({action:'get_team_projects',employee_id:'employee',team_id:'team'},'Load team projects from Console',expect.objectContaining({employeeId:'employee',persistExecution:false}));
});
test('keeps owner denial visible instead of presenting an empty team list',async()=>{
 jest.mocked(p1_systemTools.system).mockResolvedValue({success:false,error:'Authenticated project preference caller required'} as any);
 render(<ProjectDirectoryPicker employeeId="employee" value={null} projects={['/repo']} supported onSelect={jest.fn()} onClose={jest.fn()}/>);
 await waitFor(()=>expect(screen.getByText(/Couldn’t load team projects/)).toBeTruthy());
 expect(screen.getByText('Recent projects')).toBeTruthy();
});
