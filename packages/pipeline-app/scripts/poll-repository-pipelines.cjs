#!/usr/bin/env node
'use strict';

// Repository polling and execution use the shared device Pipeline service.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createDevicePipelineService} = require('../src/device-pipeline-service.cjs');
const {readLocalPipelineExecution} = require('../src/device-pipeline-local-execution.cjs');

async function main(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (Object.hasOwn(options, key)) throw Error('Duplicate polling option');
    if (key === '--once') options[key] = true;
    else if (['--repository', '--branch'].includes(key) && args[i + 1] && !args[i + 1].startsWith('--')) options[key] = args[++i];
    else throw Error('Usage: poll-repository-pipelines.cjs --repository <existing-checkout> --branch <branch> [--once]');
  }
  if (!options['--repository'] || !options['--branch']) throw Error('An existing repository and explicit branch are required');
  const directory = fs.realpathSync(path.resolve(options['--repository']));
  const repositoryUrl = execFileSync('git', ['-C', directory, 'remote', 'get-url', 'origin'], {encoding:'utf8', timeout:10000}).trim();
  const service = createDevicePipelineService({
    commandContext: ({pipeline, run, node}) => readLocalPipelineExecution({repositoryUrl:pipeline.repositoryUrl, packagePath:run.packagePath, branch:node.branch, sourceCommit:run.sourceCommit})?.commandContext ?? null,
    nodeEnvironment: ({pipeline, run, node}) => readLocalPipelineExecution({repositoryUrl:pipeline.repositoryUrl, packagePath:run.packagePath, branch:node.branch, sourceCommit:run.sourceCommit})?.nativeEnvironment ?? {},
    onError: () => console.error('Pipeline repository refresh failed; previous catalog retained'),
  });
  let stop, heartbeat;
  const stopped = new Promise(resolve => { stop = resolve; });
  const shutdown = () => stop();
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  try {
    // This trusted local CLI adopts the operator's existing checkout. Fetches
    // update origin refs; shared files, HEAD, branch and dirty edits stay intact.
    const repository = await service.adoptRepository({repositoryUrl, directory, branch:options['--branch'], holdReason:'Repository execution setup'});
    // Retire only this command's former discovery restriction and its new
    // registration checkpoint. Existing operator/native holds stay authoritative.
    if (['Configuration discovery only', 'Repository execution setup'].includes(repository.admissionHold)) await service.setAdmissionHold(repository.id, null);
    const report = async () => {
      const {repositories} = await service.listRepositories();
      const {pipelines} = await service.listPipelines();
      console.log(JSON.stringify({checkedAt:new Date().toISOString(), repositories:repositories.map(record => ({id:record.id, branch:record.branch, sourceCommit:record.sourceCommit, lastCheckedAt:record.lastCheckedAt, configurationErrors:record.configurationErrors, refreshFailed:!!record.lastError})), pipelines:pipelines.map(value => ({name:value.config.name, packagePath:value.packagePath, configPath:value.configPath, sourceCommit:value.sourceCommit, status:value.status, waitReason:value.waitReason, currentRun:value.currentRun && {id:value.currentRun.id, status:value.currentRun.status, commands:value.currentRun.commands.map(command => ({id:command.id,status:command.status,waitReason:command.waitReason}))}}))}));
    };
    await service.tick();
    await report();
    if (!options['--once']) {
      service.start();
      // The embedded service unrefs its timer because the API normally owns
      // process lifetime. This standalone command owns its reporting heartbeat.
      heartbeat = setInterval(() => { report().catch(() => console.error('Pipeline catalog report unavailable')); }, 30000);
      await stopped;
    }
  } finally {
    process.off('SIGTERM', shutdown);
    process.off('SIGINT', shutdown);
    clearInterval(heartbeat);
    await service.close();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Pipeline configuration polling failed; inspect repository access, definitions and catalog ownership');
  process.exitCode = 1;
});
module.exports = {main};
