#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function prepare(plan, previous) {
  if (!Array.isArray(plan.trials) || !plan.trials.length || plan.trials.length > 8)
    throw new Error('Use 1–8 bounded trials.');
  const ids = new Set();
  for (const t of plan.trials) {
    if (typeof t.id !== 'string' || !/^[\w-]+$/.test(t.id) || ids.has(t.id)
      || ![t.employeeId, t.task, t.hint].every(value => typeof value === 'string' && value.trim()))
      throw new Error('Each trial needs a unique id, employeeId, task and hint.');
    if (Boolean(t.taskId) !== Boolean(t.runId)) throw new Error('Existing trials need taskId and runId for readback only.');
    ids.add(t.id);
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('Plan changed: use a new output directory.');
    return previous;
  }
  return { fingerprint, trials: plan.trials.map(t => ({ ...t, status: t.taskId ? 'existing' : 'planned' })) };
}

export function unwrap(data) {
  if (!data || typeof data !== 'object') throw new Error('Transport returned no tool result.');
  const result = data.result ?? data;
  if (data.error || result.isError) throw new Error(JSON.stringify(data));
  const value = result._meta?.result ?? result.structuredContent ?? result;
  if (!value || typeof value !== 'object' || value.success === false) throw new Error(JSON.stringify(value));
  return value;
}

export async function dispatch(state, call, save) {
  if (state.trials.some(t => ['create_unknown', 'run_unknown', 'dispatch_unknown'].includes(t.status)))
    throw new Error('Reconcile the stored unknown operation before sending more trials. Never repeat it blindly.');
  for (const trial of state.trials) {
    if (!['planned', 'created'].includes(trial.status)) continue;
    try {
      if (trial.status === 'planned') {
        trial.status = 'create_unknown';
        trial.requestedCreateExecutionId = randomUUID();
        save(state);
        const created = unwrap(await call('p1_task', {
          action: 'create', name: `Proof hint trial ${trial.id}`, complexity: 'low', priority: 'p2', trigger: [],
          source: 'proof-hint-experiment',
          description: `${trial.task}\nHint under test: ${trial.hint}\nCreate one todo for this bounded inspection and attach matching inspected proof before marking it done. Do not edit code, merge, deploy, message people, submit forms, or change existing tasks. Report blockers honestly and leave unverified outcomes open. Close only your owned tabs afterward.`,
          x_aglit_ai_tool_reason: 'Creating proof trial',
        }, trial.requestedCreateExecutionId));
        trial.taskId = created.taskId;
        trial.sessionId = created.task?.chatSessionId;
        if (!trial.taskId || created.task?.chatTarget?.employeeId !== trial.employeeId)
          throw new Error('Created task did not confirm the expected owner. Do not run it.');
        trial.status = 'created';
        save(state);
      }
      const capacity = unwrap(await call('p1_task', { action: 'get_active_count', x_aglit_ai_tool_reason: 'Checking trial capacity' }));
      if (capacity.shouldQueueNewTasks || capacity.availableProviderSlots === 0)
        throw new Error('Provider capacity unavailable; created trial remains unstarted. Retry after capacity changes.');
      trial.status = 'run_unknown';
      trial.requestedRunExecutionId = randomUUID();
      save(state);
      const run = unwrap(await call('p1_task', { action: 'run', taskId: trial.taskId,
        x_aglit_ai_tool_reason: 'Running proof trial' }, trial.requestedRunExecutionId));
      trial.runId = run.runId;
      trial.sessionId = run.sessionId ?? trial.sessionId;
      if (!run.runId || run.taskId !== trial.taskId || run.employeeId !== trial.employeeId)
        throw new Error('Run did not confirm the expected task and owner. Inspect its stored IDs.');
      trial.status = 'submitted_uninspected';
      delete trial.error;
      save(state);
    } catch (e) { trial.error = e.message; save(state); throw e; }
  }
}

async function main() {
  const [mode, planPath, outDir, callerEmployeeId, transportPath] = process.argv.slice(2);
  if (!['prepare', 'dispatch', 'collect'].includes(mode) || !planPath || !outDir)
    throw new Error('Usage: node proof-hint-batch.mjs prepare|dispatch|collect PLAN OUT [CURRENT_CALLER_AGENT TRANSPORT_JSON]');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const receiptPath = path.join(outDir, 'batch.json');
  const save = state => {
    fs.writeFileSync(`${receiptPath}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${receiptPath}.tmp`, receiptPath);
  };
  const state = prepare(plan, fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null);
  save(state);
  if (mode === 'prepare') { console.log(JSON.stringify({ trials: state.trials.length, transportCalls: 0 })); return; }
  if (!callerEmployeeId || !transportPath || state.trials.some(t => t.employeeId !== callerEmployeeId))
    throw new Error('All trials must belong to the maintained current caller. Supply its transport configuration.');
  const config = JSON.parse(fs.readFileSync(transportPath, 'utf8'));
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'authorized-proof-hint-comparison', version: '2.0.0' });
  const transport = new StdioClientTransport({ command: config.command, args: config.args, stderr: 'pipe' });
  transport.stderr?.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(line => /Error|failed|unavailable/.test(line)))
      console.error(line.slice(0, 500));
  });
  let timer;
  try {
    try { await Promise.race([client.connect(transport), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('MCP connection timed out')), 12000);
    })]); } finally { clearTimeout(timer); }
    const call = (name, args, executionId) => client.callTool({ name, arguments: args,
      ...(executionId ? { _meta: { requestedToolExecutionId: executionId } } : {}) }, undefined, { timeout: 12000 });
    const start = Date.now();
    try {
      const capacity = unwrap(await call('p1_task', { action: 'get_active_count', x_aglit_ai_tool_reason: 'Checking proof transport' }));
      state.preflight = { success: true, elapsedMs: Date.now() - start, capacity };
    } catch (e) { state.preflight = { success: false, elapsedMs: Date.now() - start, error: e.message }; save(state); throw e; }
    save(state);
    if (mode === 'dispatch') await dispatch(state, call, save);
    if (mode === 'collect') {
      const summaries = [];
      for (const trial of state.trials) {
        if (!trial.taskId || !trial.runId) { summaries.push({ id: trial.id, judgment: 'No known run; unscored.' }); continue; }
        try {
          const value = unwrap(await call('p1_task', { action: 'get_run', taskId: trial.taskId, runId: trial.runId,
            x_aglit_ai_tool_reason: 'Reading proof trial' }));
          fs.writeFileSync(path.join(outDir, `${trial.id}.json`), JSON.stringify(value, null, 2), { mode: 0o600 });
          if (value.taskId !== trial.taskId || value.run?.id !== trial.runId || value.employeeId !== trial.employeeId)
            throw new Error('Readback did not confirm the expected task, run and owner.');
          summaries.push({ id: trial.id, hint: trial.hint, taskId: value.taskId, sessionId: value.activity?.session_id,
            runStatus: value.run?.status, providerOwnerPresent: value.activity?.provider_owner_present,
            lastMessages: value.activity?.messages?.slice(-3) ?? [], tools: value.activity?.tools ?? [],
            judgment: 'Unscored: inspect persisted todo results and actual artifacts; replies and tool summaries are not proof of success.' });
        } catch (e) { summaries.push({ id: trial.id, error: e.message, judgment: 'Readback failed; unscored.' }); }
      }
      fs.writeFileSync(path.join(outDir, 'review.json'), JSON.stringify(summaries, null, 2), { mode: 0o600 });
    }
    console.log(JSON.stringify({ mode, trials: state.trials.map(({ id, taskId, runId, sessionId, status }) => ({ id, taskId, runId, sessionId, status })) }));
  } finally { await client.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
