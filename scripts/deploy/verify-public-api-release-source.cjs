const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

async function verifyReleaseSource(repoRoot, env = process.env) {
  const packageCdSource = env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
  if (packageCdSource !== undefined && (!/^[a-f0-9]{40}$/.test(packageCdSource) || [
    'AGLIT_DEPLOY_COMMITTED_SOURCE', 'AGLIT_DEPLOY_SOURCE_GIT_ROOT', 'AGLIT_DEPLOY_SOURCE_MANIFEST',
    'AGLIT_PIPELINE_RESOURCE_JOB_ID', 'AGLIT_PIPELINE_RELEASE_AUTHORIZATION', 'AGLIT_PIPELINE_NATIVE_RECOVERY_AUTHORIZATION',
  ].some(key => env[key] !== undefined))) {
    throw new Error('Public API release blocked: invalid or mixed package CD source binding.');
  }
  let gitRoot = repoRoot;
  let releaseRevision = 'HEAD';
  let manifest;
  if (env.AGLIT_DEPLOY_COMMITTED_SOURCE === '1') {
    if (!env.AGLIT_DEPLOY_SOURCE_GIT_ROOT || !env.AGLIT_DEPLOY_SOURCE_MANIFEST) {
      throw new Error('Public API release blocked: committed source Git provenance is missing.');
    }
    gitRoot = path.resolve(env.AGLIT_DEPLOY_SOURCE_GIT_ROOT);
    manifest = JSON.parse(fs.readFileSync(env.AGLIT_DEPLOY_SOURCE_MANIFEST, 'utf8'));
    if (
      typeof manifest.sourceRoot !== 'string' ||
      fs.realpathSync(manifest.sourceRoot) !== fs.realpathSync(repoRoot) ||
      !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
      manifest.sourceCommit !== env.AGLIT_DEPLOY_SOURCE_COMMIT
    ) {
      throw new Error(
        'Public API release blocked: committed source provenance does not match this archive.'
      );
    }
    releaseRevision = manifest.sourceCommit;
  }
  const git = args =>
    execFileSync('git', args, {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  if (fs.realpathSync(git(['rev-parse', '--show-toplevel'])) !== fs.realpathSync(gitRoot)) {
    throw new Error(
      'Public API release blocked: release Git root does not match the selected checkout.'
    );
  }
  if (manifest && git(['rev-parse', `${releaseRevision}^{tree}`]) !== manifest.sourceTree) {
    throw new Error(
      'Public API release blocked: committed source tree provenance does not match Git.'
    );
  }
  let frozenPipeline = false;
  if(env.AGLIT_PIPELINE_NATIVE_RECOVERY_AUTHORIZATION){
    if(env.AGLIT_PIPELINE_RESOURCE_JOB_ID||!manifest)throw new Error('Native Pipeline repair requires its own committed source provenance.');
    const authorization=await require('./pipeline-release-authorize.cjs').authorizeNativeRecovery();
    if(authorization.sourceSha!==manifest.sourceCommit||manifest.sourceCommit!==env.AGLIT_DEPLOY_SOURCE_REVISION||
        fs.realpathSync(authorization.sourceRoot)!==fs.realpathSync(gitRoot))throw new Error('Native Pipeline repair source differs from its actual job.');
    frozenPipeline=true;
  }
  if (env.AGLIT_PIPELINE_RESOURCE_JOB_ID) {
    if(!manifest||!env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION)throw new Error('Public API release blocked: frozen Pipeline provenance is missing.');
    const authorization = await require('./pipeline-release-authorize.cjs').authorizePipelineRelease();
    const binding = JSON.parse(fs.readFileSync(env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION, 'utf8'));
    if (authorization?.authorized !== true || authorization.sourceSha !== manifest.sourceCommit || binding.jobId !== manifest.jobId ||
        manifest.jobId !== env.AGLIT_PIPELINE_RESOURCE_JOB_ID ||
        manifest.sourceCommit !== env.AGLIT_DEPLOY_SOURCE_REVISION ||
        execFileSync('git', ['rev-parse', 'HEAD'], {cwd:repoRoot,encoding:'utf8'}).trim() !== manifest.sourceCommit) {
      throw new Error('Public API release blocked: frozen Pipeline job binding differs.');
    }
    frozenPipeline = true;
  }
  git(['fetch', '--quiet', 'origin', 'master']);
  const integrated = git(['rev-parse', 'origin/master']);
  if (packageCdSource !== undefined) {
    if (git(['rev-parse', 'HEAD']) !== packageCdSource || git(['status', '--porcelain', '--untracked-files=normal'])) {
      throw new Error('Public API release blocked: package CD requires its exact clean frozen checkout.');
    }
    releaseRevision = packageCdSource;
  }
  try {
    // Reviewed queue and Pipeline revisions stay frozen while new changes land.
    // It must still belong to integrated history; ordinary releases include latest.
    git(['merge-base', '--is-ancestor', ...(frozenPipeline || packageCdSource !== undefined ? [releaseRevision, integrated] : [integrated, releaseRevision])]);
  } catch {
    throw new Error(
      'Public API release blocked: this checkout is missing merged master changes. Integrate origin/master in an isolated task branch before building or deploying.'
    );
  }
  return frozenPipeline || packageCdSource !== undefined ? releaseRevision : integrated;
}

if (require.main === module) {
  (async () => { try {
    const revision = await verifyReleaseSource(path.resolve(__dirname, '../..'));
    console.log('[release-source] Verified integrated release source ' + revision.slice(0, 12));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } })();
}
module.exports = { verifyReleaseSource };
