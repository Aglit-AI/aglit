import { pipelineBrowser } from './browser';
import { managementComponents } from '../../../../shared-ui/src/management/index';
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); delete (window as any).aglitPipelineRemote; document.body.replaceChildren(); });

async function open(workflows: Array<{ id: string; name: string; needs?: string[] }>, layout: boolean) {
  document.body.innerHTML = '<div id="pipeline-list"></div><div id="pipeline-detail"></div><h1 id="pipeline-title"></h1><a id="pipeline-back"></a><span id="pipeline-breadcrumb-separator"></span><p id="pipeline-description"></p><span id="cd-badge"></span><p id="message"></p><span id="sync-state"></span><button id="refresh"></button><button id="new-pipeline"></button>';
  const route = { name: 'Mobile', description: '', pipelineId: 'mobile', path: '', aliases: [] };
  const stage = { id: 'android/internal', name: 'Internal', script: 'deploy:internal', needs: [] };
  const steps = workflows.map(step => ({ ...step, agent: 'Inspect the original staged candidate' }));
  const definition = { id: 'mobile', name: 'Mobile', steps: [stage, ...steps],
    ...(layout ? { layout: [{ parallel: { android: [{ id: 'internal', name: 'Internal', workflows: steps.map(step => ({ id: step.id.split('/').at(-1), name: step.name })) }] } }] }
      : { stages: [{ name: 'Internal', command: stage, workflows: steps }] }) };
  const read = { pipelines: [{ reportKey: 'mobile', available: true, reportedAt: new Date().toISOString(), intervalSeconds: 60,
    status: 'running', definition, management: { canManage: true, revision: 7, activeRunId: 'original-run', gates: {} },
    run: { id: 'original-run', status: 'running', sourceCommit: 'a'.repeat(40) }, attempts: [] }] };
  (window as any).aglitPipelineRemote = { api: jest.fn(async () => ({ handled: true, value: read })), pageRoutes: () => [route] };
  dispose = pipelineBrowser([route], managementComponents);
  await flush(); (document.querySelector('.list-row') as HTMLElement).click();
  return document.querySelector('.workflow-items')!;
}

test.each([true, false])('frozen sequential workflows show dependencies inside the stage (layout=%s)', async layout => {
  const rows = await open([
    { id: 'android/qa-version', name: 'Version', needs: ['android/internal'] },
    { id: 'android/qa-cold-launch', name: 'Cold launch', needs: ['android/qa-version'] },
  ], layout);
  expect(rows.parentElement?.querySelector('h3')?.textContent).toBe('Workflows');
  expect(rows.querySelectorAll('.release-stage')).toHaveLength(2);
  expect(rows.querySelectorAll('.step-connector')).toHaveLength(0);
  expect(rows.querySelectorAll('.release-stage')[1].textContent).toContain('After Version');
  expect(rows.parentElement?.parentElement?.classList.contains('release-stage')).toBe(true);
  expect(rows.querySelectorAll('button.step-connector')).toHaveLength(0);
  expect(rows.parentElement?.classList.contains('parallel-workflows-group')).toBe(false);
  expect(document.querySelector('[aria-label="Pause Version"]')).not.toBeNull();
});

test.each([true, false])('mixed frozen dependencies are named without a false parallel or join arrow (layout=%s)', async layout => {
  const rows = await open([
    { id: 'android/qa-version', name: 'Version', needs: ['android/internal'] },
    { id: 'android/qa-cold-launch', name: 'Cold launch', needs: ['android/internal'] },
    { id: 'android/qa-send-message', name: 'Send message', needs: ['android/qa-version'] },
  ], layout);
  expect(rows.parentElement?.querySelector('h3')?.textContent).toBe('Workflows');
  expect(rows.querySelectorAll('.step-connector')).toHaveLength(0);
  const cards = rows.querySelectorAll('.release-stage');
  expect(cards[2].textContent).toContain('After Version');
  expect(cards[1].textContent).not.toContain('After Version');
  expect(rows.parentElement?.classList.contains('parallel-workflows-group')).toBe(false);
});

test.each([true, false])('missing dependency arrays keep old projections neutral (layout=%s)', async layout => {
  const rows = await open([
    { id: 'android/qa-version', name: 'Version' },
    { id: 'android/qa-cold-launch', name: 'Cold launch', needs: ['android/qa-version'] },
  ], layout);
  expect(rows.parentElement?.querySelector('h3')?.textContent).toBe('Workflows');
  expect(rows.querySelectorAll('.step-connector')).toHaveLength(0);
  expect(rows.querySelectorAll('.release-stage')[1].textContent).toContain('After Version');
  expect(rows.parentElement?.classList.contains('parallel-workflows-group')).toBe(false);
});

test.each([true, false])('projections without any dependency arrays do not imply parallel execution (layout=%s)', async layout => {
  const rows = await open([
    { id: 'android/qa-version', name: 'Version' },
    { id: 'android/qa-cold-launch', name: 'Cold launch' },
  ], layout);
  expect(rows.parentElement?.querySelector('h3')?.textContent).toBe('Workflows');
  expect(rows.querySelectorAll('.step-connector')).toHaveLength(0);
  expect(rows.parentElement?.classList.contains('parallel-workflows-group')).toBe(false);
});

