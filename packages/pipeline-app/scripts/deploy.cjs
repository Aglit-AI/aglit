#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { authorizePipelineRelease } = require('../../../scripts/deploy/pipeline-release-authorize.cjs');
const root = path.resolve(__dirname, '../../..');
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--plan', '--help'].includes(args[0])) {
    console.log('Pipeline UI + release configuration deploy with the existing aglit-public-api Worker. Queue Public API → Build and deploy in Pipeline. This entry point requires that authorized job and uses its persistent build cache; it never publishes managed secrets or changes repository visibility.');
    return;
  }
  if (args.length) throw Error('Unknown Pipeline deploy arguments');
  const jobId = process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
  const sha = process.env.AGLIT_DEPLOY_SOURCE_REVISION;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(jobId || '') || !/^[a-f0-9]{40}$/.test(sha || '') ||
      process.env.AGLIT_PIPELINE_DEPENDENCIES_READY !== '1' ||
      !process.env.AGLIT_PIPELINE_BUILD_LANE ||
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== sha) {
    throw Error('Queue this exact revision through Pipeline; prepared build custody is required');
  }
  const authorization = await authorizePipelineRelease();
  if (authorization?.authorized !== true) throw Error('Existing Pipeline release authorization required');
  // Pipeline routes, shell and policy/config imports live in the parent Worker.
  // Reuse its existing authentication boundary and state bindings in place.
  const child = spawn(process.execPath, ['packages/desktop-app/scripts/deploy.js', '--managed-rollout', '--managed-public-api-only', '--no-pull', '--no-bump', '--skip-checks', '--skip-startup-cleanup'], { cwd: root, env: process.env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error('Pipeline UI/config release failed; inspect the retained job log'))); });
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
