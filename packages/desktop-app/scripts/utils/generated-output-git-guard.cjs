const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function knownDeployDeveloperCaches(home, platform = process.platform) {
  const relativePaths = ['.npm/_cacache', '.gradle/caches'];
  if (platform === 'darwin') {
    relativePaths.push(
      'Library/pnpm/store',
      'Library/Caches/CocoaPods',
      'Library/Developer/Xcode/DerivedData'
    );
  }
  return relativePaths.map(relative => path.join(home, relative));
}

// Spotlight exclusions do not protect generated payloads from Git safety snapshots.
// Inspect only the named output prefixes; never stage files or rewrite user ignores.
function assertGeneratedOutputsExcludedFromGit(outputPaths, { category = 'deploy-output' } = {}) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    delete env[key];
  }
  const checked = [];
  for (const requestedOutput of [...new Set(outputPaths.map(value => path.resolve(value)))]) {
    let ancestor = requestedOutput;
    while (!fs.existsSync(ancestor)) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    const output = path.resolve(
      fs.realpathSync(ancestor),
      path.relative(ancestor, requestedOutput)
    );
    ancestor = fs.realpathSync(ancestor);
    let gitCwd = ancestor;
    const git = args =>
      spawnSync('git', ['-C', gitCwd, ...args], {
        env,
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
      });
    const rootResult = git(['rev-parse', '--show-toplevel']);
    if (rootResult.error)
      throw new Error(
        `Cannot inspect Git snapshot safety for ${output}: ${rootResult.error.message}`
      );
    if (rootResult.status !== 0) {
      if (/not a git repository/i.test(rootResult.stderr || '')) continue;
      throw new Error(
        `Cannot inspect Git snapshot safety for ${output}: ${rootResult.stderr.trim()}`
      );
    }
    const root = rootResult.stdout.trim();
    gitCwd = root;
    const relative = path.relative(root, output).split(path.sep).join('/');
    if (!relative || relative === '..' || relative.startsWith('../')) {
      throw new Error(
        `Generated output ${output} must be a directory beneath its Git root ${root}.`
      );
    }
    const tracked = git(['ls-files', '-z', '--', relative]);
    if (tracked.error || tracked.status !== 0) {
      throw new Error(
        `Cannot inspect tracked generated outputs in ${root}: ${tracked.error?.message || tracked.stderr.trim()}`
      );
    }
    const ignored = git(['check-ignore', '--no-index', '-q', '--', relative + '/']);
    if (ignored.error || ![0, 1].includes(ignored.status)) {
      throw new Error(
        `Cannot inspect generated-output ignore rules in ${root}: ${ignored.error?.message || ignored.stderr.trim()}`
      );
    }
    if (tracked.stdout || ignored.status !== 0) {
      const reason = tracked.stdout
        ? 'contains already-tracked generated files; ignore rules cannot exclude tracked files'
        : 'is not ignored by the enclosing Git repository';
      const recovery =
        category === 'developer-cache'
          ? "Relocate this developer cache using its tool's cache setting, or have the repository owner approve exact cache-path exclusions/tracking changes. "
          : 'Use AGLIT_DEPLOY_WORK_DIR outside that Git repository, or have its owner approve appropriate ignore/tracking changes. ';
      throw new Error(
        `Generated deploy output ${output} ${reason} (${root}). ` +
          'Git safety snapshots can duplicate this cache into Git objects and exhaust disk space. ' +
          recovery +
          'No Git configuration or tracked files were changed.'
      );
    }
    checked.push({ output, gitRoot: root });
  }
  return checked;
}

module.exports = { assertGeneratedOutputsExcludedFromGit, knownDeployDeveloperCaches };
