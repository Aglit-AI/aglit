'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseEnv } = require('node:util');
const { operatorConfigurationRoots, readOperatorFile } = require('../deploy/pipeline-operator-config.cjs');

const buildKeys = new Set([
  'NODE_ENV', 'SERVER_PORT', 'PUBLIC_API_URL', 'PUBLIC_API_PORT',
  'AGLIT_LOCAL_DEV_BUILD', 'AGLIT_DEV_SERVER_PORT', 'AGLIT_DEV_WITH_PUBLIC_API',
  'AGLIT_LOCAL_PUBLIC_API_ORIGIN', 'AGLIT_LOCAL_PUBLIC_API_PORT',
  'AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN', 'AGLIT_BUILD_RUNTIME_RELEASE',
  'AGLIT_RUNTIME_RELEASE_PUBLIC_KEY', 'AGLIT_ELECTRON_SOURCEMAP',
  'AGLIT_SKIP_ELECTRON_TYPE_CHECK', 'AGLIT_SKIP_API_DECLARATIONS',
  'AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON',
  'AGLIT_BUILD_OBFUSCATE_FIRST_PARTY', 'AGLIT_DESKTOP_ENVIRONMENT',
  'AGLIT_GITHUB_RELEASE', 'AGLIT_SOURCE_HOST_UI',
]);
const ordered = object => Object.entries(object).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

// Nx runtime inputs print only a digest; never expose operator environment values.
function fingerprint(surface, { root = path.resolve(__dirname, '../..'), env = process.env, mode = 'production' } = {}) {
  if (!['toolchain', 'web-app', 'public-api', 'desktop-app'].includes(surface) ||
      typeof root !== 'string' || !path.isAbsolute(root) || typeof mode !== 'string' ||
      !mode || mode === 'local' || /[\\/\0]/.test(mode)) throw Error('Unknown build surface or mode');
  const hash = crypto.createHash('sha256');
  const add = (label, value) => {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    hash.update(JSON.stringify([label, bytes.length]) + '\0');
    hash.update(bytes);
  };
  // This is the actual Node running the build's Nx input command, not the API
  // supervisor's Node or an assumed original launcher version. The separate
  // installSnapshot receipt continues to prove dependency/pnpm installation.
  add('runtime', JSON.stringify({ schema: 2, node: process.version,
    executable: fs.realpathSync(process.execPath), versions: ordered(process.versions),
    platform: process.platform, arch: process.arch,
    packageManagerLauncher: env.npm_execpath ?? null,
    packageManagerAgent: env.npm_config_user_agent ?? null }));
  if (surface === 'toolchain') return hash.digest('hex');
  add('mode', mode);
  // The native identity is generated (gitignored) before the two cached Desktop
  // compilers run. A different signing timestamp also changes the pinned bytes.
  if (surface === 'desktop-app' && process.platform === 'win32') {
    const file = path.join(root, 'packages/desktop-app/api/src/generated/windows-system-prompt-native-identity.ts');
    add('windows-prompt-identity', fs.existsSync(file) ? fs.readFileSync(file) : 'unprepared');
  }
  const addEnvironment = (label, environment) => add(label, JSON.stringify(ordered(environment)
    .filter(([key]) => /^(VITE_|AGLIT_VITE_)/.test(key) || buildKeys.has(key))));
  addEnvironment('ambient', env);
  if (env.AGLIT_PIPELINE_SOURCE_COMMIT === undefined) {
    // Ordinary CLI/development inputs remain rooted in their source checkout.
    for (const relative of ['.env.production', ...['.env', '.env.local', '.env.' + mode,
      '.env.' + mode + '.local'].map(name => `packages/${surface}/${name}`)]) {
      try { add('source:' + relative, fs.readFileSync(path.join(root, relative))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; add('missing:' + relative, ''); }
    }
  } else {
    try {
      const roots = operatorConfigurationRoots({ sourceRoot: root, packagePath: 'packages/' + surface, env });
      const publicDesktopRelease = surface === 'desktop-app' && env.AGLIT_GITHUB_RELEASE === '1';
      // This root is qualified by operatorConfigurationRoots for each job.
      // Its file contents are inputs below, while the allocation path changes per job.
      add('operator-binding', publicDesktopRelease ? 'qualified-public-desktop' : roots.operatorRoot);
      // Loader implementation changes also invalidate desktop uiInputs, whose
      // authored input list does not otherwise include these shared helpers.
      for (const relative of ['../deploy/pipeline-operator-config.cjs', '../dev/vite-operator-env.cjs']) {
        const file = path.resolve(__dirname, relative), stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 262144) throw Error('Bounded authored loader required');
        add('loader:' + relative, fs.readFileSync(file));
      }
      const read = relative => {
        const bytes = readOperatorFile(path.join(roots.operatorRoot, relative), { bound: true, maximumBytes: 262144 });
        add((bytes === null ? 'missing:' : 'operator:') + relative, bytes ?? Buffer.alloc(0));
        return bytes;
      };
      const effectiveEnv = { ...env };
      if (surface === 'desktop-app') {
        // Match loadMonorepoEnv: canonical dotenv.parse, preset root first,
        // filling only absent ambient values before Vite expands package files.
        const rootName = mode === 'production' ? '.env.production' : '.env.development';
        const bytes = read(rootName);
        if (bytes) for (const [key, value] of Object.entries(require('dotenv').parse(bytes))) {
          if (effectiveEnv[key] === undefined) effectiveEnv[key] = value;
        }
      } else {
        // Retain the previous conservative root-file input for web/public API
        // without injecting it into Vite's package-local expansion context.
        read('.env.production');
      }
      const names = [...new Set(['.env', '.env.local', '.env.' + mode, '.env.' + mode + '.local',
        ...(surface === 'public-api' ? ['.env.production', '.env.production.local'] : [])])];
      const files = names.map(name => [name, read('packages/' + surface + '/' + name)]);
      if (surface === 'public-api') {
        const present = name => Buffer.isBuffer(files.find(([file]) => file === name)?.[1]);
        add('public-production-selection', present('.env.production') ? '.env.production' : present('.env.local') ? '.env.local' : 'missing');
      } else {
        // Match the admitted Vite loader's order, canonical Node parser, and
        // dotenv-expand semantics. Work only on copies: fingerprinting must not
        // alter this Nx process's environment or copy files into the checkout.
        const parsed = Object.fromEntries(files.flatMap(([, bytes]) => bytes ? Object.entries(parseEnv(bytes.toString('utf8'))) : []));
        if (parsed.NODE_ENV && effectiveEnv.VITE_USER_NODE_ENV === undefined) effectiveEnv.VITE_USER_NODE_ENV = parsed.NODE_ENV;
        if (parsed.BROWSER && effectiveEnv.BROWSER === undefined) effectiveEnv.BROWSER = parsed.BROWSER;
        if (parsed.BROWSER_ARGS && effectiveEnv.BROWSER_ARGS === undefined) effectiveEnv.BROWSER_ARGS = parsed.BROWSER_ARGS;
        require('dotenv-expand').expand({ parsed, processEnv: { ...effectiveEnv } });
        // Expanded values capture non-VITE ambient interpolation dependencies;
        // raw ordered bytes above also retain shadowed/missing file provenance.
        add('expanded-package-environment', JSON.stringify(ordered(parsed)));
        addEnvironment('effective-ambient', effectiveEnv);
      }
    } catch {
      throw Error('Operator build environment fingerprint unavailable; values withheld');
    }
  }
  return hash.digest('hex');
}
if (require.main === module) process.stdout.write(fingerprint(process.argv[2]) + '\n');
module.exports = { fingerprint };
