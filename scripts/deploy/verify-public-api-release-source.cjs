const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

async function verifyReleaseSource(repoRoot, env = process.env) {
  const packageCdSource = env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
  if (packageCdSource !== undefined && !/^[a-f0-9]{40}$/.test(packageCdSource)) {
    throw new Error('Public API release blocked: invalid package CD source commit.');
  }
  const git = args =>
    execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    }).trim();
  if (fs.realpathSync(git(['rev-parse', '--show-toplevel'])) !== fs.realpathSync(repoRoot)) {
    throw new Error('Public API release blocked: release Git root does not match this checkout.');
  }
  // Linked package worktrees share origin/master. Another legitimate fetch can
  // advance that ref between Git's read and compare-and-swap update. Retry only
  // that observed race; never remove locks or accept an unverified source.
  for (let attempt = 0; ; attempt++) {
    try {
      git(['fetch', '--quiet', 'origin', 'master']);
      break;
    } catch (error) {
      const stderr = String(error?.stderr ?? '');
      const concurrentUpdate = /cannot lock ref 'refs\/remotes\/origin\/master': is at [a-f0-9]{40} but expected [a-f0-9]{40}/.test(stderr);
      if (!concurrentUpdate || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  const integrated = git(['rev-parse', 'origin/master']);
  const revision = git(['rev-parse', 'HEAD']);
  if (git(['status', '--porcelain', '--untracked-files=normal'])) {
    throw new Error('Public API release blocked: release requires a clean source checkout.');
  }
  if (packageCdSource !== undefined && revision !== packageCdSource) {
    throw new Error('Public API release blocked: package CD source commit differs from checkout HEAD.');
  }
  if (packageCdSource === undefined) {
    if (revision !== integrated) {
      throw new Error('Public API release blocked: manual releases require exact current origin/master.');
    }
  } else {
    try {
      // A queue revision stays frozen while newer integrated commits land.
      git(['merge-base', '--is-ancestor', revision, integrated]);
    } catch {
      throw new Error('Public API release blocked: package CD source is not integrated in origin/master.');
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
