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
