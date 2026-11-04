import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import packageManager from '../../../scripts/deploy/native-package-manager.cjs';
import auth from '../../../scripts/deploy/cloudflare-deploy-auth.cjs';
import receipts from '../../../scripts/deploy/package-receipt-files.cjs';
import { packageRoot, pagesTargets, releaseRevision, snapshotPagesBuild, assertBuildUnchanged } from './verify-deploy-build.mjs';
import { freezeWebArtifact, assertWebArtifact } from './web-candidate-artifacts.mjs';

// This entry is an admitted Pipeline command, never an alternate manual deploy.
// Its upload receipt is deliberately pending, not a QA/promotion capability.
async function main() {
  if (process.argv.length !== 2) throw Error('Candidate upload accepts no caller-selected files or origins.');
  const sourceCommit = releaseRevision(), env = process.env;
  if (env.AGLIT_PIPELINE_SOURCE_COMMIT !== sourceCommit || env.AGLIT_PIPELINE_PENDING_RESULT_VERSION !== '1' ||
      !/^[a-f0-9-]{36}$/.test(env.AGLIT_PIPELINE_RUN_ID || '') ||
      !isAbsolute(env.AGLIT_PIPELINE_CACHE_DIRECTORY || '') || !isAbsolute(env.AGLIT_PIPELINE_RESULT_FILE || '')) {
    throw Error('Original Pipeline candidate admission required.');
  }
  const root = join(env.AGLIT_PIPELINE_CACHE_DIRECTORY, 'web-candidates');
  await receipts.privateDirectory(root);
  const directory = join(root, env.AGLIT_PIPELINE_RUN_ID);
  receipts.exclusiveDirectory(directory);
  const targets = pagesTargets.map(target => {
    const entry = snapshotPagesBuild(target, sourceCommit);
    const retainedDirectory = join(directory, target.entry);
    const artifact = freezeWebArtifact(target.directory, retainedDirectory);
    return { entry, retainedDirectory, artifact };
  });
  const target = targets.find(value => value.entry.target.entry === 'app');
  const project = target.entry.target.project;
  const branch = `aglit-candidate-${sourceCommit}`;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004';
  if (!/^[a-f0-9]{32}$/.test(accountId)) throw Error('Exact Cloudflare account required.');
  const token = auth.resolveCloudflareDeployToken();
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`, {
    redirect: 'error', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
  });
  // Project metadata is bounded before parsing; never print provider bodies.
  const reader = response.body?.getReader(); let size = 0; const chunks = [];
  if (!response.ok || !reader) { await response.body?.cancel(); throw Error('Original Pages project unavailable.'); }
  try { for (;;) { const {done,value}=await reader.read(); if(done)break; size+=value.length; if(size>1024*1024)throw Error('Pages metadata exceeds bound.'); chunks.push(Buffer.from(value)); } }
  finally { await reader.cancel(); }
  const metadata = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (metadata.success !== true || metadata.result?.name !== project || typeof metadata.result?.production_branch !== 'string' ||
      !metadata.result.production_branch || metadata.result.production_branch === branch) throw Error('Candidate branch must differ from the actual production branch.');
  const intent = { kind: 'aglit-web-pages-upload-intent-v1', runId: env.AGLIT_PIPELINE_RUN_ID, sourceCommit,
    configRevision: env.AGLIT_PIPELINE_CONFIG_REVISION, accountId, project, branch,
    artifacts: targets.map(value => ({ entry: value.entry.target.entry, directory: value.retainedDirectory, ...value.artifact })) };
  receipts.exclusive(join(directory, 'intent.json'), JSON.stringify(intent) + '\n');
  const output = join(directory, 'wrangler-output.ndjson');
  const pnpm = packageManager.nativePackageManager('pnpm');
  await new Promise((accept, reject) => {
    const child = spawn(pnpm.executable, [...pnpm.args, 'exec', 'wrangler', 'pages', 'deploy', target.retainedDirectory,
      `--project-name=${project}`, `--branch=${branch}`, `--commit-hash=${sourceCommit}`, '--commit-dirty'], {
      cwd: packageRoot, stdio: 'inherit', shell: false,
      env: { ...env, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token, WRANGLER_OUTPUT_FILE_PATH: output },
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept() : reject(Error('Original preview upload failed; inspect its retained intent/output before retry.')));
  });
  for (const value of targets) { assertBuildUnchanged(value.entry); assertWebArtifact(value.retainedDirectory, value.artifact); }
  const raw = readFileSync(output);
  if (raw.length > 1024 * 1024) throw Error('Wrangler output exceeds bound.');
  const uploads = raw.toString('utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'pages-deploy');
  if (uploads.length !== 1 || uploads[0].version !== 1 || uploads[0].pages_project !== project ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uploads[0].deployment_id || '') ||
      !/^https:\/\/[a-f0-9]{8}\.aglit-app\.pages\.dev$/.test(uploads[0].url || '')) throw Error('Original structured Pages upload identity unavailable.');
  const pending = { kind: 'aglit-web-pages-upload-pending-v1', runId: intent.runId, sourceCommit, accountId, project, branch,
    deploymentId: uploads[0].deployment_id, previewUrl: uploads[0].url, artifactSha256: target.artifact.artifactSha256,
    status: 'uploaded-unqualified', checkedAt: new Date().toISOString() };
  receipts.exclusive(join(directory, 'upload-pending.json'), JSON.stringify(pending) + '\n');
  // Intentionally no AGLIT_PIPELINE_RESULT_FILE success here: static upload is
  // not authenticated company-email eligibility or backend-admitted QA.
  console.log(`[web-candidate] Original preview upload retained for qualification: ${pending.deploymentId}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Web candidate upload failed.'); process.exitCode = 1; });
