import { pipelineBrowser } from './browser';
import { managementComponents } from '../../../../shared-ui/src/management/index';
const flush = async () => { for (let i=0;i<10;i++) await Promise.resolve(); };
let dispose: (()=>void)|undefined;
afterEach(()=>{dispose?.();delete (window as any).aglitPipelineRemote;document.body.replaceChildren();});

test.each([true,false])('sibling workflows have no sequential arrows and retain gate settings (layout=%s)', async layout => {
 document.body.innerHTML='<div id="pipeline-list"></div><div id="pipeline-detail"></div><h1 id="pipeline-title"></h1><a id="pipeline-back"></a><span id="pipeline-breadcrumb-separator"></span><p id="pipeline-description"></p><span id="cd-badge"></span><p id="message"></p><span id="sync-state"></span><button id="refresh"></button><button id="new-pipeline"></button>';
 const route={name:'API',description:'',pipelineId:'api',path:'',aliases:[]};
 const stage={id:'stage',name:'Staging',script:'deploy'};
 const health={id:'health',name:'Health',script:'verify:health',needs:['stage']};
 const browser={id:'browser',name:'Browser',agent:'Inspect the staged browser',needs:['stage']};
 const production={id:'production',name:'Production',script:'publish'};
 const definition={id:'api',name:'API',steps:[stage,health,browser,production],
  ...(layout?{layout:[{id:'stage',name:'Staging',workflows:[{id:'health',name:'Health'},{id:'browser',name:'Browser'}]},{id:'production',name:'Production'}]}:{stages:[{name:'Staging',command:stage,workflows:[health,browser]},{name:'Production',command:production,workflows:[]}]})};
 const read={pipelines:[{reportKey:'api',available:true,reportedAt:new Date().toISOString(),intervalSeconds:60,status:'running',definition,
  management:{canManage:true,revision:7,activeRunId:'run',gates:{stage:true,health:true,browser:false,production:true}},
  run:{id:'run',status:'running',sourceCommit:'a'.repeat(40)},attempts:[]}]};
 (window as any).aglitPipelineRemote={api:jest.fn(async()=>({handled:true,value:read})),pageRoutes:()=>[route]};
 dispose=pipelineBrowser([route],managementComponents);await flush();(document.querySelector('.list-row') as HTMLElement).click();
 const workflows=document.querySelector('[aria-label="Staging workflows"]')!;
 expect(workflows.querySelector('h3')?.textContent).toBe('Parallel workflows');
 expect(workflows.querySelectorAll('.release-stage')).toHaveLength(2);
 expect(workflows.querySelectorAll('.step-connector')).toHaveLength(0);
 expect(workflows.previousElementSibling?.classList.contains('step-connector')).toBe(true);
 expect(document.querySelector('[aria-label="Pause Health"]')).not.toBeNull();
 expect(document.querySelector('[aria-label="Enable Browser"]')).not.toBeNull();
});
