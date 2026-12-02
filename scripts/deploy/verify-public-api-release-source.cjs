const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');

async function verifyReleaseSource(repoRoot, env = process.env) {
  const packageCdSource = env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
  if (packageCdSource !== undefined && !/^[a-f0-9]{40}$/.test(packageCdSource)) {
    throw new Error('Public API release blocked: invalid package CD source commit.');
  }
  const git = (step, args, timeout = 60_000) => {
    const startedAt = Date.now();
    try {
      return execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      }).trim();
    } catch (cause) {
      const timedOut = cause.code === 'ETIMEDOUT';
      const outcome = timedOut ? 'timed out' : `failed (exit ${cause.status ?? 'unavailable'})`;
      throw Object.assign(new Error(`Public API release blocked: Git ${step} ${outcome} after ${Date.now() - startedAt} ms.`, { cause }), {
        gitExitCode: cause.status,
        gitTimedOut: timedOut,
      });
    }
  };
  if (fs.realpathSync(git('checkout-root', ['rev-parse', '--show-toplevel'])) !== fs.realpathSync(repoRoot)) {
    throw new Error('Public API release blocked: release Git root does not match this checkout.');
  }
  let pipelineSource;
  if (env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION !== undefined) {
    if (env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION !== process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION) {
      throw new Error('Public API release blocked: Pipeline authorization environment differs.');
    }
    const authorization = await require('./pipeline-release-authorize.cjs').authorizePipelineRelease();
    if (authorization?.authorized !== true || authorization.flowId !== 'public-api' ||
        authorization.resourceId !== 'public-worker' || authorization.listenerUpdateOnly === true ||
        !/^[a-f0-9]{40}$/.test(authorization.sourceSha || '') ||
        authorization.sourceSha !== env.AGLIT_DEPLOY_SOURCE_REVISION ||
        !env.AGLIT_PIPELINE_RESOURCE_JOB_ID || authorization.jobId !== env.AGLIT_PIPELINE_RESOURCE_JOB_ID ||
        packageCdSource !== undefined && packageCdSource !== authorization.sourceSha) {
      throw new Error('Public API release blocked: exact authenticated Pipeline Worker source required.');
    }
    pipelineSource = authorization.sourceSha;
  }
  const frozenSource = pipelineSource ?? packageCdSource;
  const remoteMaster = async () => {
    const args = ['ls-remote', '--exit-code', 'origin', 'refs/heads/master'];
    // Keep the original 60-second budget, but don't let one stalled SSH
    // connection consume it. Each attempt still reads the authoritative ref.
    const deadline = Date.now() + 60_000;
    for (let attempt = 1; ; attempt++) {
      const remaining = deadline - Date.now();
      const timeout = Math.min(19_000, Math.max(1, remaining));
      let result;
      try {
        result = git('integrated-head', args, timeout);
      } catch (error) {
        const backoff = 500 * attempt;
        if (!error.gitTimedOut || attempt === 3 || deadline - Date.now() <= backoff) throw error;
        console.warn(`[release-source] Git integrated-head attempt ${attempt} timed out; retrying the remote lookup.`);
        await delay(backoff);
        continue;
      }
      const match = /^([a-f0-9]{40})\trefs\/heads\/master$/.exec(result);
      if (!match) throw new Error('Public API release blocked: exact remote master reference required.');
      return match[1];
    }
  };
  // Linked worktrees can change tracking refs concurrently. Fetch only the
  // authoritative object, without updating those refs or writing FETCH_HEAD.
  const integrated = await remoteMaster();
  git('fetch-integrated-source', ['fetch', '--quiet', '--no-auto-maintenance', '--no-recurse-submodules', '--no-write-fetch-head', '--no-tags', '--refmap=', 'origin', integrated]);
  if (frozenSource === undefined && await remoteMaster() !== integrated) {
    throw new Error('Public API release blocked: remote master changed during source verification.');
  }
  const revision = git('checkout-head', ['rev-parse', 'HEAD']);
  const dirtyStatus = git('checkout-cleanliness', ['status', '--porcelain', '--untracked-files=normal']);
  if (dirtyStatus) {
    // Source paths only, never file contents. Keep the strict gate and make
    // generated-source drift diagnosable from the retained Pipeline log.
    const entries = dirtyStatus.split('\n').filter(Boolean);
    const preview = entries.slice(0, 16).map(entry => entry.slice(0, 256));
    throw new Error(`Public API release blocked: release requires a clean source checkout. ` +
      `Dirty entries (${Math.min(entries.length, 16)} of ${entries.length}, paths truncated at 256 characters): ${JSON.stringify(preview)}`);
  }
  if (frozenSource !== undefined && revision !== frozenSource) {
    throw new Error('Public API release blocked: admitted source commit differs from checkout HEAD.');
  }
  if (frozenSource === undefined) {
    if (revision !== integrated) {
      throw new Error('Public API release blocked: manual releases require exact current origin/master.');
    }
  } else {
    try {
      // A queue revision stays frozen while newer integrated commits land.
      git('integration-ancestry', ['merge-base', '--is-ancestor', revision, integrated]);
    } catch (error) {
      if (error.gitTimedOut || error.gitExitCode !== 1) throw error;
      throw new Error('Public API release blocked: admitted queue source is not integrated in origin/master.');
    }
  }
  return revision;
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
