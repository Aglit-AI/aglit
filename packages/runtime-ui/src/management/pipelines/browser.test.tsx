import { pipelineBrowser } from './browser';
import { managementComponents } from '../../../../shared-ui/src/management/index';

const route = {name:'Public API',description:'',pipelineId:'api',path:'',aliases:[]};
const flush = async () => { for (let i=0;i<6;i++) await Promise.resolve(); };
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); delete (window as any).aglitPipelineRemote; document.body.replaceChildren(); });

async function open(status: string, commandState = 'pending') {
  document.body.innerHTML = '<div id="pipeline-list"></div><div id="pipeline-detail"></div><h1 id="pipeline-title"></h1><a id="pipeline-back"></a><span id="pipeline-breadcrumb-separator"></span><p id="pipeline-description"></p><span id="cd-badge"></span><p id="message"></p><span id="sync-state"></span><button id="refresh"></button><button id="new-pipeline">New Pipeline</button>';
  const read = {pipelines:[{reportKey:'api',available:true,reportedAt:new Date().toISOString(),intervalSeconds:60,status,
    definition:{id:'api',name:'Public API',steps:[{id:'build',name:'Build',commandState,employeeId:'employee'}],layout:[{id:'build',name:'Build'}]},
    run:{id:'run',status:'running',sourceCommit:'abc123'},attempts:[{id:'attempt',runId:'run',stepId:'build',attempt:1,status,closureConfirmed:true,exitCode:status==='blocked'?1:0,signal:status==='cancelled'?'SIGTERM':null,runner:{deviceId:'device',name:'Miki (Staging)'}}]}]};
  const api = jest.fn(async () => ({handled:true,value:read}));
  (window as any).aglitPipelineRemote = {api,pageRoutes:()=>[route],employeeName:()=> 'Miki (Staging)'};
  dispose = pipelineBrowser([route],managementComponents);
  await flush();
  (document.querySelector('.list-row') as HTMLElement).click();
  return api;
}

test.each([['succeeded','Success'],['blocked','Failed'],['cancelled','Cancelled']])('terminal %s is visible even with a pending command projection', async (status,label) => {
  await open(status);
  expect(document.querySelector('[aria-label="Build: '+label+'"]')).not.toBeNull();
  expect(document.querySelector('#pipeline-detail')?.textContent).toContain('Employee · Miki (Staging)');
  expect((document.querySelector('#new-pipeline') as HTMLElement).hidden).toBe(true);
  expect((document.querySelector('#refresh') as HTMLElement).hidden).toBe(true);
  expect(document.querySelector('#pipeline-detail .step-connector')).not.toBeNull();
  (document.querySelector('#pipeline-back') as HTMLElement).click();
  expect((document.querySelector('#new-pipeline') as HTMLElement).hidden).toBe(false);
});

test('device change refreshes status without a Refresh toolbar action', async () => {
  const api = await open('succeeded');
  window.dispatchEvent(new Event('aglit:pipelines-changed'));
  await flush();
  expect(api).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[aria-label="Build: Success"]')).not.toBeNull();
});


test('visible detail refreshes periodically and stops after disposal', async () => {
  jest.useFakeTimers();
  try {
    const api = await open('succeeded');
    jest.advanceTimersByTime(15000);
    await flush();
    expect(api).toHaveBeenCalledTimes(2);
    dispose?.(); dispose = undefined;
    jest.advanceTimersByTime(30000);
    await flush();
    expect(api).toHaveBeenCalledTimes(2);
  } finally { jest.useRealTimers(); }
});
