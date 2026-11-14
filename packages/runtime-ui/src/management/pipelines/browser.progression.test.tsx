import { pipelineBrowser } from './browser';
import { managementComponents } from '../../../../shared-ui/src/management/index';
const flush = async () => { for(let i=0;i<10;i++) await Promise.resolve(); };
let dispose: (()=>void)|undefined;
afterEach(()=>{dispose?.();delete (window as any).aglitPipelineRemote;document.body.replaceChildren();});

test.each([true,false])('stage arrow toggles existing progression gate (enabled=%s)', async enabled=>{
 document.body.innerHTML='<div id="pipeline-list"></div><div id="pipeline-detail"></div><h1 id="pipeline-title"></h1><a id="pipeline-back"></a><span id="pipeline-breadcrumb-separator"></span><p id="pipeline-description"></p><span id="cd-badge"></span><p id="message"></p><span id="sync-state"></span><button id="refresh"></button><button id="new-pipeline"></button>';
 const read={pipelines:[{reportKey:'api',available:true,reportedAt:new Date().toISOString(),intervalSeconds:60,status:'running',
 definition:{id:'api',name:'API',steps:[{id:'staging',name:'Staging'},{id:'production',name:'Production'}],layout:[{id:'staging'},{id:'production'}]},
 management:{canManage:true,revision:7,activeRunId:'run',gates:{production:enabled}},run:{id:'run',status:'running',sourceCommit:'abc'},attempts:[]}]};
 const api=jest.fn(async()=>({handled:true,value:read}));
 (window as any).aglitPipelineRemote={api,pageRoutes:()=>[{name:'API',description:'',pipelineId:'api',path:'',aliases:[]}]};
 dispose=pipelineBrowser([{name:'API',description:'',pipelineId:'api',path:'',aliases:[]}],managementComponents);
 await flush();(document.querySelector('.list-row') as HTMLElement).click();
 const arrow=document.querySelector('button.step-connector') as HTMLButtonElement;
 expect(arrow).not.toBeNull();expect(arrow.disabled).toBe(false);
 expect(arrow.getAttribute('aria-label')).toBe((enabled?'Pause':'Enable')+' progression to Production');
 expect(arrow.getAttribute('aria-pressed')).toBe(String(!enabled));
 arrow.click();await flush();
 expect(api.mock.calls.some((args:any[])=>args[0]==='deviceGate'&&args[1].enabled===!enabled&&args[1].expectedRevision===7&&args[3].commandId==='production')).toBe(true);
});

test('one source connects verification, parallel branches and an approval without reversing direction', async () => {
 document.body.innerHTML='<div id="pipeline-list"></div><div id="pipeline-detail"></div><h1 id="pipeline-title"></h1><a id="pipeline-back"></a><span id="pipeline-breadcrumb-separator"></span><p id="pipeline-description"></p><span id="cd-badge"></span><p id="message"></p><span id="sync-state"></span><button id="refresh"></button><button id="new-pipeline"></button>';
 const route={name:'Release',description:'',pipelineId:'release',path:'',aliases:[]};
 const read={pipelines:[{reportKey:'release',available:true,reportedAt:new Date().toISOString(),intervalSeconds:60,status:'running',
  definition:{id:'release',name:'Release',steps:[{id:'build',name:'Build'},{id:'verify',name:'Verify'},{id:'mac/stage',name:'Mac staging'},{id:'windows/stage',name:'Windows staging'},{id:'production',name:'Production',manualApproval:true}],
   layout:[{id:'build',name:'Build',workflows:[{id:'verify',name:'Verify'}]},{parallel:{mac:[{id:'stage'}],windows:[{id:'stage'}]}},{id:'production',name:'Production'}]},
  management:{canManage:true,revision:7,activeRunId:'run',gates:{production:false}},run:{id:'run',status:'running',sourceCommit:'a'.repeat(40)},target:{queuedSourceCommit:'b'.repeat(40)},attempts:[]}]};
 (window as any).aglitPipelineRemote={api:jest.fn(async()=>({handled:true,value:read})),pageRoutes:()=>[route]};
 dispose=pipelineBrowser([route],managementComponents);await flush();(document.querySelector('.list-row') as HTMLElement).click();
 const workflows=document.querySelector('[aria-label="Build workflows"]')!;
 expect(workflows.previousElementSibling?.classList.contains('step-connector')).toBe(true);
 expect(workflows.querySelector('[aria-label="Verify: Queued"]')).not.toBeNull();
 const branches=document.querySelector('[aria-label="Parallel branches"]')!;
 expect([...branches.querySelectorAll('.platform-name')].map(node=>node.textContent)).toEqual(['mac','windows']);
 expect(branches.querySelector('.parallel-join')?.textContent).toBe('All branches join before the next stage');
 const production=document.querySelector('[aria-label="Production: Awaiting approval"]')!;
 const gate=production.previousElementSibling as HTMLButtonElement;
 expect(gate.getAttribute('aria-label')).toBe('Approve progression to Production');
 expect(gate.textContent).toBe('↓Approval');
 expect(document.querySelector('.pipeline-flow')?.textContent).toContain('Next source bbbbbbbbbbbb · queued');
 expect(document.querySelector('.flow-end')?.textContent).toBe('End of pipeline');
});
