// Setup runs before Desktop consent exists. Only a user opening the optional
// help link can bring this data to the site. Never collect a raw fragment.
const stages = new Set([
  'PLATFORM', 'RELEASE', 'FOLDER', 'PACKAGE', 'LAUNCHER', 'HANDOFF', 'TERMINAL',
  'ELEVATED', 'DESKTOP', 'START', 'VERSION', 'SERVER', 'SIGNIN', 'ACCESS',
  'PERMISSIONS', 'SETTINGS', 'MODEL', 'TEAM', 'SSH', 'BROWSER', 'VERIFY', 'NODE',
]);
const outcomes = new Set([
  'FAILED', 'PENDING', 'DISK', 'DENIED', 'TIMEOUT', 'NETWORK', 'UNAVAILABLE',
  'CONFLICT', 'BUSY', 'INTEGRITY', 'UNSIGNED', 'UNSUPPORTED_OS', 'UNSUPPORTED_ARCH',
]);
const versions: Record<string, RegExp> = {
  windows: /^nt_(?:[1-9]\d?|10_(?:22000_plus|pre_22000))$/,
  macos: /^mac_[1-9]\d?$/,
  linux: /^kernel_[1-9]\d?$/,
  other: /^unknown$/,
};

export function takeInstallerReport() {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  if (!/^\/download\/?$/.test(pathname) || !hash.startsWith('#setup=')) return;
  // Consume once, including malformed or declined links. No storage or replay.
  try {
    window.history.replaceState(window.history.state, '', pathname + search);
  } catch {
    return;
  }
  if (hash.length > 96) return;
  const fields = hash.slice(7).split('.');
  if (fields.length !== 5) return;
  const [family, major, arch, stage, outcome] = fields;
  if (!Object.prototype.hasOwnProperty.call(versions, family) ||
      (major !== 'unknown' && !versions[family].test(major)) ||
      !['x64', 'x86', 'arm64', 'other'].includes(arch) ||
      !stages.has(stage) || !outcomes.has(outcome)) return;
  const unsupported = outcome === 'UNSUPPORTED_OS' || outcome === 'UNSUPPORTED_ARCH';
  if (unsupported && stage !== 'PLATFORM') return;
  return {
    event: unsupported ? 'installer_unsupported' :
      outcome === 'PENDING' ? 'installer_pending' : 'installer_error',
    params: {
      os_family: family, os_major: major, cpu_arch: arch,
      setup_stage: stage, error_code: outcome, report_source: 'installer_help_link',
    },
  };
}
