import { writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import auth from '../../../scripts/deploy/cloudflare-deploy-auth.cjs';
import { verifyPreviewCompanyEmailEligibility } from './preview-company-email-preflight.mjs';
import { snapshotWebArtifact, assertWebArtifact } from './web-candidate-artifacts.mjs';
import { pagesTargets, releaseRevision, snapshotPagesBuild, assertBuildUnchanged, verifyPagesPublication } from './verify-deploy-build.mjs';

// Read-only qualification of an existing Pages deployment. Upload admission and
// its original deployment ID belong to the Pipeline, never to this reader.
async function main() {
  const [deploymentId, output, ...extra] = process.argv.slice(2);
  if (extra.length || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(deploymentId || '') || !output || !isAbsolute(output)) {
    throw Error('Usage: candidate-result.mjs <exact-deployment-id> <absolute-new-receipt-path>');
  }
  const sourceCommit = releaseRevision();
  const target = pagesTargets.find(value => value.entry === 'app');
  const snapshot = snapshotPagesBuild(target, sourceCommit);
  const artifact = snapshotWebArtifact(target.directory);
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004';
  if (!/^[a-f0-9]{32}$/.test(accountId)) throw Error('Exact Cloudflare account required.');
  const token = auth.resolveCloudflareDeployToken();
  async function read(suffix) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${target.project}${suffix}`, {
      method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok || !response.body) { await response.body?.cancel(); throw Error('Pages candidate metadata unavailable.'); }
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 1024 * 1024) throw Error('Pages candidate metadata exceeds its bound.');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel(); }
    const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (envelope.success !== true || !envelope.result) throw Error('Pages candidate metadata unavailable.');
    return envelope.result;
  }
  const project = await read('');
  const deployment = await read(`/deployments/${deploymentId}`);
  const branch = deployment.deployment_trigger?.metadata?.branch;
  const previewUrl = deployment.url;
  // Require the provider's immutable deployment URL, never a moving branch alias
  // or a caller-supplied URL. Unknown provider state cannot yield a receipt.
  if (project.name !== target.project || typeof project.production_branch !== 'string' || !project.production_branch ||
      deployment.id !== deploymentId || deployment.project_id !== project.id || deployment.project_name !== target.project || deployment.environment !== 'preview' || deployment.is_skipped !== false ||
      deployment.latest_stage?.name !== 'deploy' || deployment.latest_stage?.status !== 'success' ||
      deployment.deployment_trigger?.metadata?.commit_hash !== sourceCommit ||
      typeof branch !== 'string' || branch !== `aglit-candidate-${sourceCommit}` || branch === project.production_branch ||
      typeof deployment.short_id !== 'string' || !/^[a-f0-9]{8}$/.test(deployment.short_id) ||
      previewUrl !== `https://${deployment.short_id}.aglit-app.pages.dev`) {
    throw Error('Exact successful source-bound app preview deployment required.');
  }
  assertBuildUnchanged(snapshot);
  assertWebArtifact(target.directory, artifact);
  await verifyPreviewCompanyEmailEligibility(previewUrl);
  await verifyPagesPublication({ ...snapshot, target: { ...target, origin: previewUrl } });
  assertBuildUnchanged(snapshot);
  assertWebArtifact(target.directory, artifact);
  const receipt = {
    kind: 'aglit-web-pages-candidate-v1', sourceCommit, entry: target.entry,
    accountId, project: target.project, deploymentId, environment: 'preview', branch, previewUrl,
    artifactSha256: artifact.artifactSha256, files: artifact.files,
    entryFiles: snapshot.files, checkedAt: new Date().toISOString(),
  };
  // A failed or interrupted qualification leaves no success receipt. Existing
  // receipts are retained rather than silently replaced on a later invocation.
  writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`[web-candidate] Verified existing app preview ${deploymentId} at ${sourceCommit}; receipt: ${output}`);
}

main().catch(() => { console.error('Web candidate qualification failed; preserve the original deployment and inspect its source, status, content and receipt path before retry.'); process.exitCode = 1; });
