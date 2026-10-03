'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

function canonicalProspectivePath(target) {
  let parent = path.resolve(target);
  const suffix = [];
  while (!fs.existsSync(parent)) {
    if (parent === path.dirname(parent)) throw new Error('Missing output ancestor');
    suffix.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  return path.join(fs.realpathSync(parent), ...suffix);
}
function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function resolveReleaseOutput({ args = [], env = process.env, home = os.homedir(), repoRoot, version, build, uploadOnly = false }) {
  const index = args.indexOf('--output-dir');
  const override = index >= 0 ? args[index + 1] : env.AGLIT_IOS_OUTPUT_DIR;
  if (index >= 0 && (!override || override.startsWith('--'))) throw new Error('--output-dir requires a path');
  if (uploadOnly && !override) throw new Error('--upload-only requires --output-dir or AGLIT_IOS_OUTPUT_DIR');
  const target = override || path.join(home, '.aglit-ai', 'release-artifacts', 'ios',
    `${String(version).replace(/[^\w.-]/g, '_')}-${String(build).replace(/[^\w.-]/g, '_')}`, crypto.randomUUID());
  const resolved = canonicalProspectivePath(target);
  const source = canonicalProspectivePath(repoRoot);
  if (isWithin(source, resolved) || resolved.split(path.sep).some(part =>
    ['.cache', 'Caches', 'committed-source', 'committed-sources'].includes(part)) ||
    [os.tmpdir(), '/tmp', '/var/tmp'].some(root => isWithin(canonicalProspectivePath(root), resolved))) {
    throw new Error('Release output must be durable and outside source, temporary and cache directories');
  }
  return resolved;
}
function reserveReleaseOutput(target, metadata) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Exclusive reservation: never erase or reuse a previous/partial release.
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, '.aglit-release-output.json'),
    JSON.stringify({ ...metadata, createdAt: new Date().toISOString(), status: 'reserved' }) + '\n', { flag: 'wx' });
  return target;
}
module.exports = { canonicalProspectivePath, isWithin, resolveReleaseOutput, reserveReleaseOutput };
