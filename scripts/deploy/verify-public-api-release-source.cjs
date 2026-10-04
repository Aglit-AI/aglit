const { execFileSync } = require('node:child_process');
const path = require('node:path');

function verifyReleaseSource(repoRoot) {
  const git = args => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['fetch', '--quiet', 'origin', 'master']);
  const integrated = git(['rev-parse', 'origin/master']);
  try {
    git(['merge-base', '--is-ancestor', integrated, 'HEAD']);
  } catch {
    throw new Error('Public API release blocked: this checkout is missing merged master changes. Integrate origin/master in an isolated task branch before building or deploying.');
  }
  return integrated;
}

if (require.main === module) {
  try {
    const revision = verifyReleaseSource(path.resolve(__dirname, '../..'));
    console.log('[release-source] Includes integrated master ' + revision.slice(0, 12));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { verifyReleaseSource };
