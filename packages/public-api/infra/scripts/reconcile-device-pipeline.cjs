#!/usr/bin/env node
'use strict';
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const files = require('../../../../scripts/deploy/package-receipt-files.cjs');
const {assertCliPublicationQuiescent} = require('./cli-publication-quiescence.cjs');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const productionCommand = 'node ../cli/bin/aglit.cjs server deploy production --apply';
const need = (condition, message) => { if (!condition) throw Error(message); };

async function main() {
  const [mode, pipelineId, runId, attemptId, operationId, intentSha256, ...extra] = process.argv.slice(2);
  need(process.platform === 'darwin' && !extra.length && ['inspect','apply'].includes(mode) &&
    /^pipeline-[a-f0-9]{32}$/.test(pipelineId ?? '') && [runId,attemptId,operationId].every(value => uuid.test(value ?? '')) &&
    sha256.test(intentSha256 ?? ''), 'Expected inspect|apply PIPELINE_ID RUN_ID ATTEMPT_ID OPERATION_ID INTENT_SHA256');

  const stateDirectory = path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines');
  const held = new Map();
  function read(file) {
    const item = files.read(file);
    need(item, 'Required native Pipeline evidence is missing');
    held.set(file, item);
    return JSON.parse(item.bytes);
  }
  const runFile = id => path.join(stateDirectory, 'runs', pipelineId, id + '.json');
  const commandDirectory = path.join(stateDirectory, 'commands', pipelineId, runId, attemptId);
  const run = read(runFile(runId));
  const launch = read(path.join(commandDirectory, 'launch.json'));
  const receipt = read(path.join(commandDirectory, 'receipt.json'));
  const log = read(path.join(commandDirectory, 'log.json'));
  const root = run.buildDirectory;
  const stage = run.nodes?.find(node => node.stageId === 'default' && node.manualApproval === true &&
    node.shellCommand === productionCommand);
  const command = run.commands?.find(entry => entry.key === stage?.key);
  const attempt = command?.attempts?.find(entry => entry.id === attemptId);
  need(run.id === runId && run.pipelineId === pipelineId && run.status === 'failed' && run.packagePath === 'packages/public-api' &&
    /^[a-f0-9]{40}$/.test(run.sourceCommit) && typeof root === 'string' && path.isAbsolute(root) &&
    command?.status === 'failed' && attempt?.kind === 'command' && attempt.status === 'failed' &&
    attempt.closureConfirmed === true && attempt.exitCode === 1, 'Original Production attempt is not terminal');
  files.directory(root);
  need(launch.runId === runId && launch.sourceCommit === run.sourceCommit && launch.configRevision === run.configRevision &&
    launch.stateDirectory === stateDirectory && launch.buildDirectory === root && launch.cacheDirectory === run.cacheDirectory &&
    launch.cwd === path.join(root, run.packagePath) && launch.script === 'exec' && launch.shellCommand === productionCommand &&
    launch.receiptPath === path.join(commandDirectory, 'receipt.json') && launch.logPath === path.join(commandDirectory, 'log.json') &&
    launch.commandContext?.kind === 'local-pipeline' && launch.commandContext.packagePath === run.packagePath && launch.commandContext.sourceCommit === run.sourceCommit &&
    run.promotionReceipts?.some(p => p.binding?.runId === runId && p.binding.sourceCommit === run.sourceCommit &&
      p.binding.environment === 'production' && p.commandIds?.includes(command.key) && Date.parse(p.approvedAt) <= Date.parse(attempt.startedAt)) &&
    uuid.test(launch.token ?? '') && launch.token === attempt.token && launch.token === receipt.token,
    'Native launch does not match the authorized Production command');
  const identity = receipt.supervisorIdentity;
  need(receipt.status === 'failed' && receipt.executionStarted === true && receipt.closureConfirmed === true &&
    receipt.exitCode === attempt.exitCode && receipt.completedAt === attempt.completedAt &&
    Number.isSafeInteger(identity?.pid) && identity.pid > 1 && identity.pid === receipt.supervisorPid && identity.pid === attempt.supervisorPid &&
    /^([A-Za-z]{3} ){2}\s*\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(identity.birth) &&
    log.complete === true && log.truncated === false &&
    log.chunks?.some(chunk => chunk.text.includes('[public-api-deployment] phase=ui-verification ')),
    'Native receipt does not prove a closed UI-verification failure');
  const intentFile = path.join(root, '.deploy-state/public-api-production', operationId, 'intent.json');
  const intent = read(intentFile);
  need(held.get(intentFile).sha256 === intentSha256 && intent.id === operationId &&
    intent.snapshot?.directory === root && intent.snapshot.sourceCommit === run.sourceCommit &&
    Number.isSafeInteger(intent.startedAt) && Date.parse(attempt.startedAt) <= Date.parse(receipt.startedAt) &&
    Date.parse(receipt.startedAt) <= intent.startedAt && intent.startedAt <= Date.parse(receipt.completedAt),
    'Publication intent does not belong to the original native execution');

  function native(executable, args) {
    const result = spawnSync(executable, args, {cwd:root, encoding:'utf8', timeout:10000, maxBuffer:4*1024*1024});
    need(!result.error && result.signal === null && !result.stderr, 'Native process or source inspection unavailable');
    return result;
  }
  function git(args) {
    const result = native('/usr/bin/git', ['--no-optional-locks','-c','core.fsmonitor=false',...args]);
    need(result.status === 0, 'Frozen source inspection failed');
    return result.stdout;
  }
  process.chdir(root);
  const operatorCommit = git(['rev-parse','HEAD']).trim();
  const assertSource = () => {
    need(git(['rev-parse','HEAD']).trim() === operatorCommit &&
      !git(['status','--porcelain','--untracked-files=normal']), 'Reusable source changed or is dirty');
  };
  assertSource();
  for (const descriptor of intent.snapshot.authored) {
    need(typeof descriptor.path === 'string' && !path.isAbsolute(descriptor.path) &&
      !descriptor.path.split('/').includes('..') &&
      files.hash(git(['show',run.sourceCommit + ':' + descriptor.path])) === descriptor.sha256,
      'Original committed publication source differs from intent');
  }
  const assertNativeClosure = () => {
    assertSource();
    for (const [file,item] of held) files.unchanged(file,item);
    const state = JSON.parse(files.read(path.join(stateDirectory,'state.json')).bytes);
    const pipeline = state.pipelines?.[pipelineId];
    need(pipeline?.lastRunId === runId, 'A newer Pipeline run has closed');
    // Several runs may be open; none of them may have admitted this command.
    for (const openId of Array.isArray(pipeline.openRunIds) ? pipeline.openRunIds : pipeline.activeRunId ? [pipeline.activeRunId] : []) {
      if (openId === runId) continue;
      const current = JSON.parse(files.read(runFile(openId)).bytes);
      need(current.id === openId && current.pipelineId === pipelineId &&
        (current.commands?.find(entry => entry.key === command.key)?.attempts?.length ?? 0) === 0,
        'A newer Production command has been admitted');
    }
    const supervisor = native('/bin/ps',['-p',String(identity.pid),'-o','lstart=']);
    need(supervisor.status === 1 && !supervisor.stdout.trim() ||
      supervisor.status === 0 && /^([A-Za-z]{3} ){2}\s*\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(supervisor.stdout.trim()) &&
      supervisor.stdout.trim() !== identity.birth, 'Original native supervisor is still live or its identity is uncertain');
    assertCliPublicationQuiescent(root);
    return {kind:'aglit-public-api-publisher-closure-v1',operationId,attemptId,sourceCommit:run.sourceCommit,
      workerPid:identity.pid,workerBirth:identity.birth,finishedAt:receipt.completedAt,observedAt:Date.now()};
  };
  assertNativeClosure();
  const {reconcilePendingPublication} = require(path.join(root,'packages/public-api/infra/scripts/production-receipt.cjs'));
  const result = await reconcilePendingPublication({operationId,intentSha256,apply:mode === 'apply',assertNativeClosure});
  console.log(JSON.stringify({...result,operatorCommit,runId,attemptId}));
}

main().catch(error => { console.error('Native Pipeline reconciliation held: ' + error.message); process.exitCode = 1; });
