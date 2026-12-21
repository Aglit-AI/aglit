#!/usr/bin/env node
'use strict';
// Urgent Staging release: build and publish one commit to Staging ahead of the
// pipeline's queued runs, and print how long each step took.
//
// Runs on the Pipeline controller (Mike), with its Staging CLI. From any Mac
// with tailnet SSH, without a checkout on Mike:
//
//   ssh aglit@mike.<tailnet>.ts.net 'node - --source <commit>' < scripts/pipelines/urgent-staging-release.cjs
//
//   --pipeline NAME   pipeline name (default "Desktop and CLI")
//   --source COMMIT   full commit on the tracked branch (default: the newest
//                     commit the controller has seen on it)
//   --stage ID        stage to deploy (repeatable; default every stage whose
//                     id ends in "publish-staging", one deployment run each)
//   --dry-run         print what would be deployed and stop
//   --no-wait         start the deployment runs and stop
//
// It uses the existing `pipelines deploy --rebuild` path: each deployment run
// rebuilds the stages before the target, so builds, Staging checks and the
// publish all run, and it does not wait behind older runs' lanes. The stages
// after the target, including Production, start only as the workflow allows:
// a manual-approval stage waits for its approval exactly as before. A commit
// the workflow has not reached yet is deployed with --bypass and a recorded
// reason. The script reads run records on the controller and changes none.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const values = name => argv.flatMap((arg, index) => arg === name && argv[index + 1] ? [argv[index + 1]] : []);
const pipelineName = values('--pipeline')[0] ?? 'Desktop and CLI';
const STATE = process.env.AGLIT_PIPELINE_STATE_ROOT ||
  path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines');
const TERMINAL = new Set(['succeeded', 'failed', 'skipped', 'interrupted', 'cancelled']);
const PATHS = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];

function cli(args) {
  const result = spawnSync('aglit-staging', ['pipelines', ...args], { encoding: 'utf8', timeout: 180000, maxBuffer: 64 << 20,
    env: { ...process.env, PATH: [...PATHS, process.env.PATH].join(path.delimiter) } });
  if (result.error) throw Error(`aglit-staging pipelines ${args[0]}: ${result.error.message}`);
  if (result.status !== 0) throw Error(`aglit-staging pipelines ${args[0]} failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`);
  try { return JSON.parse(result.stdout); } catch { return result.stdout; }
}
const readRun = (pipelineId, runId) => {
  try { return JSON.parse(fs.readFileSync(path.join(STATE, 'runs', pipelineId, runId + '.json'), 'utf8')); } catch { return null; }
};
const clock = value => value ? value.slice(11, 19) + 'Z' : '—';
const minutes = (start, end) => {
  const ms = Date.parse(end ?? new Date().toISOString()) - Date.parse(start);
  return Number.isFinite(ms) ? `${Math.floor(ms / 60000)}m${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s` : '—';
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const started = new Date().toISOString();
  const pipeline = cli(['list']).pipelines.find(item => item.name === pipelineName);
  if (!pipeline) throw Error(`No pipeline named "${pipelineName}" on this controller`);
  const source = values('--source')[0] ?? pipeline.sourceCommit;
  if (!/^[0-9a-f]{40}$/.test(source || '')) throw Error('--source must be a full 40-character commit');
  // A deployment run may contain only one branch. Discover all configured
  // stages and workflows before overlaying its resolved nodes.
  const nodes = new Map();
  const walk = (stages, branch = '') => { for (const stage of stages || []) {
    const prefix = branch ? `${branch}/` : '';
    if (stage.id) {
      const key = prefix + stage.id;
      nodes.set(key, { key, branch, stageId: stage.id });
      for (const workflow of stage.workflows || []) if (workflow.id) {
        const key = prefix + workflow.id;
        nodes.set(key, { key, branch, stageId: stage.id, workflow: true });
      }
    }
    for (const [name, list] of Object.entries(stage.parallel || {})) walk(list, prefix + name);
  } };
  walk(pipeline.config?.stages);
  for (const node of pipeline.currentRun?.nodes || []) nodes.set(node.key, node);
  const known = [...nodes.keys()];
  const stages = values('--stage').length ? values('--stage') : known.filter(key => /(?:^|\/|-)publish-staging$/.test(key));
  if (!stages.length) throw Error(`No publish-staging stage found in "${pipelineName}"; pass --stage`);
  for (const stage of stages) if (known.length && !known.includes(stage)) throw Error(`Stage ${stage} is not in "${pipelineName}" (known: ${known.join(', ')})`);

  console.log(`Urgent Staging release of ${pipelineName} at ${source.slice(0, 12)} (${stages.join(', ')})`);
  const older = (pipeline.openRunIds || []).map(id => readRun(pipeline.id, id)).filter(run => run && !TERMINAL.has(run.status) && run.status !== 'waiting');
  for (const run of older) console.log(`  older run ${run.id.slice(0, 8)} (${run.sourceCommit.slice(0, 10)}) keeps running; this release does not wait behind its lanes`);
  if (flag('--dry-run')) return;

  const runs = [];
  for (const stage of stages) {
    const before = new Set(cli(['list']).pipelines.find(item => item.id === pipeline.id).openRunIds || []);
    // Publish commands are workflows; deploy accepts their owning stage.
    // Its normal successors include the publish workflow and preserve approval gates.
    const node = nodes.get(stage);
    const deployStage = node?.workflow ? (node.branch ? `${node.branch}/` : '') + node.stageId : stage;
    const candidate = (pipeline.stageCandidates?.[deployStage] || []).some(item => item.sourceCommit === source);
    const args = ['deploy', pipeline.id, '--to', deployStage, '--source', source, '--rebuild'];
    if (!candidate) args.push('--bypass', '--reason', `Urgent Staging release of ${source.slice(0, 12)} (urgent-staging-release.cjs)`);
    cli(args);
    // Deploy responses may wrap the pipeline; refresh the canonical inventory.
    const after = cli(['list']).pipelines.find(item => item.id === pipeline.id);
    const id = (after?.openRunIds || []).find(value => !before.has(value));
    if (!id) throw Error(`Deploy of ${stage} returned no new run`);
    runs.push({ stage, id, requestedAt: new Date().toISOString() });
    console.log(`  ${clock(runs.at(-1).requestedAt)} deployment run ${id} → ${stage}${candidate ? '' : ' (bypass, reason recorded)'}`);
  }
  if (flag('--no-wait')) return;

  const seen = new Map();
  for (;;) {
    let done = true;
    for (const entry of runs) {
      const run = readRun(pipeline.id, entry.id);
      if (!run) { done = false; continue; }
      for (const command of run.commands) {
        const attempt = command.attempts.at(-1), mark = `${command.status}|${attempt?.startedAt}`;
        if (seen.get(entry.id + command.id) !== mark) {
          seen.set(entry.id + command.id, mark);
          if (command.status !== 'pending' || command.waitReason)
            console.log(`  ${clock(new Date().toISOString())} ${command.id}: ${command.status}${command.waitReason ? ` (${command.waitReason})` : ''}`);
        }
      }
      // Settled once the target stage finishes (later stages are not waited
      // for) or the run itself closes.
      const target = run.commands.find(command => command.id === entry.stage);
      if (!TERMINAL.has(run.status) && !(target && TERMINAL.has(target.status))) done = false;
      entry.run = run;
    }
    if (done) break;
    await sleep(20000);
  }

  console.log('\nStep timings');
  let ok = true;
  for (const entry of runs) {
    console.log(`  run ${entry.id.slice(0, 8)} → ${entry.stage}`);
    for (const command of entry.run.commands) {
      const attempt = command.attempts.at(-1);
      if (!attempt) { console.log(`    ${command.id.padEnd(40)} ${command.status}${command.waitReason ? ` (${command.waitReason})` : ''}`); continue; }
      console.log(`    ${command.id.padEnd(40)} ${command.status.padEnd(10)} ${clock(attempt.startedAt)} → ${clock(attempt.completedAt)}  ${minutes(attempt.startedAt, attempt.completedAt)}`);
    }
    const target = entry.run.commands.find(command => command.id === entry.stage);
    ok &&= target?.status === 'succeeded';
    console.log(`    ${entry.stage}: ${target?.status ?? 'missing'} after ${minutes(entry.requestedAt, target?.attempts.at(-1)?.completedAt)} from the deploy request`);
  }
  console.log(`Total ${minutes(started)}; later stages, including any approval gate, are left as the workflow defines them.`);
  process.exitCode = ok ? 0 : 1;
}

main().catch(error => { console.error(`urgent-staging-release: ${error.message}`); process.exitCode = 2; });
