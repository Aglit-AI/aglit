'use strict';
const createIgnore = require('ignore');
const matchers = new WeakMap();

// Project content is included unless the owner excludes it or it is machine-local.
function projectSyncExcludes(config, platform = process.platform) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Invalid .aglit-config object');
  const sync = config.sync;
  if (sync === undefined) return [];
  if (!sync || typeof sync !== 'object' || Array.isArray(sync) || Object.keys(sync).some(key => key !== 'platforms')) throw Error('Use .aglitignore for common exclusions and .aglit-config sync.platforms for OS overrides');
  const patterns = value => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 64 || value.some(pattern => typeof pattern !== 'string' || !pattern || pattern.length > 200 || /[\x00-\x1f]/.test(pattern) || pattern.split('/').includes('..'))) throw Error('Invalid .aglit-config exclude patterns');
    return value;
  };
  const platforms = sync.platforms ?? {};
  if (!platforms || typeof platforms !== 'object' || Array.isArray(platforms) || Object.keys(platforms).some(key => !['darwin','win32','linux'].includes(key))) throw Error('Invalid .aglit-config platforms');
  for (const settings of Object.values(platforms)) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) || Object.keys(settings).some(key => key !== 'exclude')) throw Error('Invalid .aglit-config platform settings');
    patterns(settings.exclude);
  }
  return patterns(platforms[platform]?.exclude);
}

function ignored(value, excludes) {
  const parts = value.split('/');
  // These are the engine's in-flight atomic writes, never project content.
  if (parts.some(part => /^\.sync-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(part))) return true;
  // Dev profiles can contain VM disks, and worker variables can contain credentials.
  if (parts.some(part => /^\.dev(?:\.vars(?:\..*)?)?$/i.test(part))) return true;
  // Git state and the policy itself must reach every project participant.
  if (parts[0].toLowerCase() === '.git' || value === '.aglit-config' || value === '.aglitignore') return false;
  if (!excludes?.length) return false;
  let matcher = matchers.get(excludes);
  if (!matcher) { matcher = createIgnore({ignorecase:false}).add(excludes); matchers.set(excludes,matcher); }
  return matcher.ignores(value);
}

// Project discovery, explicit shares and source rebinding use the same custody boundary.
function isPrivateHomePath(path, home, source) {
  const relative = path.relative(home, source);
  const [first, second] = relative.toLowerCase().split(path.sep);
  return ['.aglit-ai','.ssh','.gnupg','.aws','.azure','.kube','.codex','.claude','.grok','.gemini','.copilot','.config','library','appdata'].includes(first) ||
    first === 'aglit-ai' && second === 'provider accounts';
}
module.exports = { projectSyncExcludes, ignored, isPrivateHomePath };
