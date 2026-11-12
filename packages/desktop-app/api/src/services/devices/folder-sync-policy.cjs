'use strict';

// Project content is included unless the owner explicitly excludes it.
function projectSyncExcludes(config, platform = process.platform) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Invalid .aglit-config object');
  const sync = config.sync;
  if (sync === undefined) return [];
  if (!sync || typeof sync !== 'object' || Array.isArray(sync) || Object.keys(sync).some(key => !['exclude','platforms'].includes(key))) throw Error('Invalid .aglit-config sync settings');
  const patterns = value => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 64 || value.some(pattern => typeof pattern !== 'string' || !pattern || pattern.length > 200 || pattern.startsWith('/') || /[\\\x00-\x1f]/.test(pattern) || pattern.split('/').includes('..'))) throw Error('Invalid .aglit-config exclude patterns');
    return value;
  };
  const common = patterns(sync.exclude);
  const platforms = sync.platforms ?? {};
  if (!platforms || typeof platforms !== 'object' || Array.isArray(platforms) || Object.keys(platforms).some(key => !['darwin','win32','linux'].includes(key))) throw Error('Invalid .aglit-config platforms');
  for (const settings of Object.values(platforms)) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) || Object.keys(settings).some(key => key !== 'exclude')) throw Error('Invalid .aglit-config platform settings');
    patterns(settings.exclude);
  }
  return [...common, ...patterns(platforms[platform]?.exclude)];
}

function ignored(value, excludes = []) {
  const parts = value.split('/');
  // These are the engine's in-flight atomic writes, never project content.
  if (parts.some(part => /^\.sync-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(part))) return true;
  // Git state and the policy itself must reach every project participant.
  if (parts[0].toLowerCase() === '.git' || value === '.aglit-config') return false;
  return excludes.some(pattern => {
    const expression = pattern.split('**').map(piece => piece.split('*').map(s => s.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('[^/]*')).join('.*');
    return new RegExp('^(?:'+expression+')(?:/.*)?$').test(value) || (!pattern.includes('/') && parts.some(part => new RegExp('^'+expression+'$').test(part)));
  });
}

module.exports = { projectSyncExcludes, ignored };
