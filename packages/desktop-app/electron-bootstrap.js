'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const desktopVmDevSource = process.env.AGLIT_DESKTOP_VM_DEV_SOURCE_ROOT;
if (desktopVmDevSource && process.type === 'browser' && require('./package.json').aglitDesktopVmDevHarness === 1) {
  const { app } = require('electron');
  const { execFileSync } = require('node:child_process');
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !app.isPackaged ||
      process.env.NODE_ENV !== 'development' || !path.isAbsolute(desktopVmDevSource) ||
      process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA !== '0' || process.argv.includes('--computer-use')) {
    throw new Error('Desktop VM source mode requires a signed Mac Desktop development bundle and an isolated Dev profile');
  }
  const bundle = path.resolve(process.resourcesPath, '../..');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
    '=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    bundle], { stdio: 'ignore', timeout: 30000 });
  const buildRoot = fs.realpathSync(path.join(desktopVmDevSource, 'dist-dev-electron', 'generations'));
  const entry = fs.realpathSync(process.argv[1]);
  const relative = path.relative(buildRoot, entry).split(path.sep);
  if (relative.length !== 4 || !/^[0-9a-f-]{36}$/.test(relative[0]) ||
      relative[1] !== 'desktop-app' || relative[2] !== 'electron' ||
      !['main.js', 'runtime-supervisor.js'].includes(relative[3])) {
    throw new Error('Desktop VM source mode requires a compiled local Desktop generation');
  }
  const renderer = new URL(process.env.VITE_DEV_SERVER_URL);
  if (renderer.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(renderer.hostname) ||
      renderer.username || renderer.password) {
    throw new Error('Desktop VM source mode requires a loopback Vite renderer');
  }
  process.env.AGLIT_DISABLE_AUTO_UPDATER = '1';
  process.env.AGLIT_AUTO_INSTALL_UPDATES = '0';
  process.env.AGLIT_AI_PATH = process.resourcesPath;
  require(entry);
  return;
}

// Windows sign-in (Run key) and Start-menu/taskbar launches arrive at an
// installed runtime generation's own signed exe. Hand them to that
// installation's private CLI, which applies a pending update and starts the
// current Desktop with its profile, then exit. The exe is a GUI program and the
// CLI child is created without a console, so no terminal window opens and the
// sign-in start takes no focus. A stale shortcut to an older generation lands
// here too and still opens the current one.
if (process.platform === 'win32' && process.type === 'browser' && !process.defaultApp) {
  const startup = process.argv.includes('--aglit-cli-startup');
  const open = process.argv.includes('--aglit-cli-open') || process.argv.length === 1;
  const runtimeDirectory = path.dirname(process.execPath);
  const generationDirectory = path.dirname(runtimeDirectory);
  const runtimesDirectory = path.dirname(generationDirectory);
  // A first install can use <root>/runtime before the first versioned update.
  const versioned = path.basename(runtimesDirectory).toLowerCase() === 'runtimes' &&
    /^\d+\.\d+\.\d+-[A-Za-z0-9]{6}$/.test(path.basename(generationDirectory));
  const root = versioned ? path.dirname(runtimesDirectory) : generationDirectory;
  if ((startup || open) && path.basename(runtimeDirectory).toLowerCase() === 'runtime' &&
      /^Aglit Computer Use( Runtime| \((Dev|Staging)\))?$/.test(path.basename(root))) {
    try {
      const record = file => {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Private CLI record required');
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      };
      const installed = record(path.join(root, 'installation.json'));
      if (installed.kind !== 'aglit-computer-use-installation-v1' || installed.root !== root) throw new Error('CLI installation differs');
      const launcher = path.join(root, 'cli-launcher.cjs');
      const cli = record(path.join(root, 'cli-startup.json'));
      if (cli.kind !== 'aglit-computer-use-cli-startup-v1' || cli.launcher !== launcher || typeof cli.nodeExecutable !== 'string' ||
          !path.isAbsolute(cli.nodeExecutable) || !fs.statSync(cli.nodeExecutable).isFile() || !fs.statSync(launcher).isFile())
        throw new Error('CLI startup record differs');
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (key.startsWith('AGLIT_') || key.startsWith('VITE_') || ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_ENV'].includes(key)) delete env[key];
      }
      // `ui` starts Desktop in the background; a click also asks it for its window.
      env.AGLIT_CLI_UI_WINDOW = startup ? 'headless' : 'headed';
      const child = require('node:child_process').spawn(cli.nodeExecutable, [launcher, 'ui'],
        { cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env });
      child.unref();
    } catch (error) {
      try {
        fs.appendFileSync(path.join(root, 'bootstrap.log'), `[${new Date().toISOString()}] CLI handoff failed: ${error.message}\n`, 'utf8');
      } catch { /* Diagnostic only. */ }
    }
    process.exit(0);
  }
}

// Launch Services can deliver an old --computer-use request after an update.
// Only the exact previous app may stand down, and only for a running replacement.
// Never start another executable or adopt the replacement's profile here.
function previousMacLaunchIsRedundant() {
  if (process.platform !== 'darwin' || process.type !== 'browser' || process.defaultApp ||
      !process.argv.includes('--computer-use') || process.argv.includes('--aglit-mini-computer-cli')) return false;
  try {
    const identity = require('./package.json').aglitDesktopEnvironment;
    const root = path.join(os.homedir(), 'Library/Application Support', identity?.productName || 'Aglit Computer Use');
    const profile = path.join(root, identity?.profileName || 'profile');
    const owner = process.getuid();
    const directory = fs.lstatSync(root);
    if (!directory.isDirectory() || directory.uid !== owner || (directory.mode & 0o077) ||
        fs.realpathSync(root) !== root || fs.existsSync(path.join(root, 'uninstalling.json'))) return false;
    const read = name => {
      const file = path.join(root, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.uid !== owner || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > 65536)
        throw Error('Private update receipt required');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    };
    const current = read('installation.json');
    const previous = read('installation.previous.json');
    for (const record of [current, previous]) {
      if (record.kind !== 'aglit-computer-use-installation-v1' || record.root !== root ||
          record.profile !== profile || (record.environment || 'production') !== (identity?.environment || 'production') ||
          record.miniComputerOwnerSha256 || !record.executable.startsWith(root + path.sep) ||
          fs.realpathSync(record.executable) !== record.executable) return false;
    }
    if (previous.executable !== fs.realpathSync(process.execPath) || previous.executable === current.executable) return false;
    const live = read('runtime-liveness.json');
    if (live.kind !== 'aglit-computer-use-liveness-v1' || live.state !== 'running' ||
        !Number.isSafeInteger(live.pid) || live.pid <= 1 || live.pid === process.pid) return false;
    const row = require('node:child_process').execFileSync('/bin/ps',
      ['-ww', '-p', String(live.pid), '-o', 'uid=,comm='], { encoding: 'utf8', timeout: 2000 });
    const match = /^\s*(\d+)\s+(.+)$/.exec(row.trim());
    return Boolean(match && Number(match[1]) === owner && match[2] === current.executable &&
      read('installation.json').executable === current.executable);
  } catch { return false; }
}
function exitRedundantMacLaunch() {
  if (!previousMacLaunchIsRedundant()) return;
  process.stderr.write('Previous Desktop launch skipped because the selected installation is running.\n');
  process.exit(0);
}

// Establish the signed environment before the supervisor selects profiles or ports.
let scopedComputerUseRoot;
let physicalComputerUseRoot;
if (process.versions.electron && !process.defaultApp && process.resourcesPath) {
  const environmentEntry = path.join(process.resourcesPath, 'app.asar.unpacked',
    'dist-electron', 'desktop-app', 'electron', 'desktop-environment.js');
  try {
    if (require('./package.json').aglitDesktopEnvironment) {
      ({ scopedComputerUseRoot } = require(path.join(path.dirname(environmentEntry), 'computer-use-environment.js')));
    } else if (process.platform === 'win32' && fs.existsSync(environmentEntry) && !process.argv.includes('--aglit-mini-computer-cli')) {
      ({ physicalComputerUseRoot } = require(path.join(path.dirname(environmentEntry), 'computer-use-environment.js')));
    }
    if (fs.existsSync(environmentEntry)) require(environmentEntry);
    else if (require('./package.json').aglitDesktopEnvironment || process.env.AGLIT_DESKTOP_ENVIRONMENT)
      throw new Error('Packaged Desktop environment initializer required');
  } catch (error) {
    if (error.message === 'Computer Use installation identity differs') exitRedundantMacLaunch();
    process.stderr.write('Desktop environment startup rejected: ' + error.message + '\n');
    throw error;
  }
}
const computerUseRoot = scopedComputerUseRoot || physicalComputerUseRoot || path.join(process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config'), 'Aglit Computer Use');
const computerUseRequested = process.argv.includes('--computer-use') || process.execPath.startsWith(path.join(computerUseRoot, 'runtime') + path.sep);
if (computerUseRequested && process.env.AGLIT_DESKTOP_ENVIRONMENT && !scopedComputerUseRoot)
  throw new Error('Environment Desktop package requires a separately admitted Computer Use installation');
if (computerUseRequested && !scopedComputerUseRoot) {
  const receiptPath = path.join(computerUseRoot, 'installation.json');
  if (fs.lstatSync(computerUseRoot).isSymbolicLink() || fs.lstatSync(receiptPath).isSymbolicLink() || fs.statSync(receiptPath).size > 65536)
    throw new Error('Native Computer Use installation receipt required');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (receipt.kind !== 'aglit-computer-use-installation-v1' || receipt.root !== computerUseRoot ||
      fs.realpathSync(receipt.executable) !== fs.realpathSync(process.execPath)) {
    exitRedundantMacLaunch();
    throw new Error('Computer Use installed executable differs');
  }
}

const bootstrapLogPath =
  (computerUseRequested ? path.join(computerUseRoot, 'bootstrap.log') : process.env.AGLIT_BOOTSTRAP_LOG_PATH) ||
  (process.env.APPDATA ? path.join(process.env.APPDATA, 'Aglit AI', 'bootstrap.log') : null);

// Each launch appends here. Once the log passes 4 MB keep only its last 1 MB,
// and keep it readable by the owner only.
if (bootstrapLogPath) {
  try {
    fs.chmodSync(bootstrapLogPath, 0o600);
    const size = fs.statSync(bootstrapLogPath).size;
    if (size > 4 * 1024 * 1024) {
      const tail = Buffer.alloc(1024 * 1024);
      const descriptor = fs.openSync(bootstrapLogPath, 'r');
      try { fs.readSync(descriptor, tail, 0, tail.length, size - tail.length); }
      finally { fs.closeSync(descriptor); }
      fs.writeFileSync(bootstrapLogPath, tail.subarray(tail.indexOf(10) + 1));
    }
  } catch { /* No log yet; logging is diagnostic only. */ }
}

function writeBootstrapLog(message) {
  if (!bootstrapLogPath) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(bootstrapLogPath), { recursive: true });
    fs.appendFileSync(bootstrapLogPath, `[${new Date().toISOString()}] ${message}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Bootstrap logging is diagnostic only and must not block startup.
  }
}

const mainCandidates = [
  path.join(
    process.resourcesPath || '',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.real.js'
  ),
  path.join(__dirname, 'main.real.js'),
  path.join(
    process.resourcesPath || '',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  ),
  path.join(
    __dirname,
    '..',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  ),
  path.join(__dirname, 'dist-electron', 'desktop-app', 'electron', 'main.js'),
].filter(candidate => candidate && path.resolve(candidate) !== path.resolve(__filename));

const supervisorCandidates = [
  path.join(
    process.resourcesPath || '',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'runtime-supervisor.js'
  ),
  path.join(__dirname, 'runtime-supervisor.js'),
  path.join(
    process.resourcesPath || '',
    'app.asar',
    'dist-electron',
    'desktop-app',
    'electron',
    'runtime-supervisor.js'
  ),
  path.join(
    __dirname,
    '..',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'runtime-supervisor.js'
  ),
  path.join(__dirname, 'dist-electron', 'desktop-app', 'electron', 'runtime-supervisor.js'),
].filter(candidate => candidate && path.resolve(candidate) !== path.resolve(__filename));

// Packaged Desktop installations use the same stable native owner as managed
// guests. Only runtime generations enter main directly; this prevents recursive
// supervisors and keeps tool routing alive while replacements warm up.
const packagedDesktop = process.type === 'browser' && require('electron').app.isPackaged &&
  process.env.NODE_ENV !== 'development' && !require('electron').app.getVersion().includes('-local.') &&
  (process.platform === 'darwin' && process.arch === 'arm64' || process.platform === 'win32' && process.arch === 'x64');
const wantsRuntimeSupervisor = !computerUseRequested && process.env.AGLIT_SUPERVISED_GENERATION !== '1' &&
  (process.argv.includes('--aglit-runtime-supervisor') || packagedDesktop);
const targetCandidates = wantsRuntimeSupervisor ? supervisorCandidates : mainCandidates;
const target = targetCandidates.find(candidate => fs.existsSync(candidate));

writeBootstrapLog(
  `resourcesPath=${process.resourcesPath || ''} dirname=${__dirname} target=${target || ''}`
);

if (!target) {
  throw new Error(
    `Unable to locate Electron runtime entrypoint. Checked: ${targetCandidates.join(', ')}`
  );
}

try {
  const Module = require('module');
  const originalNodeModulePaths = Module._nodeModulePaths;
  const originalResolveFilename = Module._resolveFilename;
  const unpackedNodeModulesCandidates = [
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'node_modules'),
    path.join(
      process.resourcesPath || '',
      'app.asar.unpacked',
      'dist-electron',
      'runtime',
      'node_modules'
    ),
    path.join(__dirname, '..', 'app.asar.unpacked', 'node_modules'),
    path.join(__dirname, '..', 'app.asar.unpacked', 'dist-electron', 'runtime', 'node_modules'),
  ];
  const unpackedNodeModules = unpackedNodeModulesCandidates.find(candidate =>
    fs.existsSync(candidate)
  );
  const packagedNodeModulesCandidates = [
    path.join(process.resourcesPath || '', 'app.asar', 'node_modules'),
    path.join(__dirname, 'node_modules'),
  ];
  const packagedNodeModules = packagedNodeModulesCandidates.find(candidate =>
    fs.existsSync(candidate)
  );
  const existingNodePath = process.env.NODE_PATH || '';
  const preferredNodePathEntries = [unpackedNodeModules, packagedNodeModules].filter(Boolean);
  const appendPreferredNodeModulePaths = paths => [
    ...new Set([...paths, ...preferredNodePathEntries]),
  ];

  Module._nodeModulePaths = function bootstrapNodeModulePaths(from) {
    const paths = originalNodeModulePaths.call(this, from);
    if (!from || !from.includes('.asar.unpacked')) {
      return paths;
    }

    const packagedFrom = from.replace(/\.asar\.unpacked/g, '.asar');
    const packagedPaths = originalNodeModulePaths.call(this, packagedFrom);
    return appendPreferredNodeModulePaths([...paths, ...packagedPaths]);
  };

  let windowsApplicationRoot = null;
  const installedRoot = path.join(process.resourcesPath || '', 'app.asar.unpacked');
  Module._resolveFilename = function bootstrapResolveFilename(request, parent, isMain, options) {
    const parentFile = parent?.filename || '';
    const isBareRequest =
      request &&
      !request.startsWith('.') &&
      !path.isAbsolute(request) &&
      !Module.builtinModules.includes(request) &&
      !Module.builtinModules.includes(request.replace(/^node:/, ''));

    const withParentLookupPaths = filename => {
      const resolvedParent = Object.create(parent);
      resolvedParent.filename = filename;
      resolvedParent.path = path.dirname(filename);
      resolvedParent.paths = appendPreferredNodeModulePaths(
        originalNodeModulePaths.call(Module, resolvedParent.path)
      );
      return resolvedParent;
    };

    if (windowsApplicationRoot && parentFile.startsWith(windowsApplicationRoot + path.sep)) {
      if (isBareRequest) {
        const installedParent = Object.create(parent);
        installedParent.paths = preferredNodePathEntries;
        return originalResolveFilename.call(this, request, installedParent, isMain, options);
      }
      if (request.startsWith('.')) {
        const relative = path.relative(windowsApplicationRoot, path.resolve(path.dirname(parentFile), request));
        const scripts = path.join('dist-electron', 'desktop-app', 'scripts');
        if (relative.startsWith(scripts + path.sep))
          return originalResolveFilename.call(this, path.join(installedRoot, relative), parent, isMain, options);
      }
    }

    if (isBareRequest && parentFile.includes('.asar') && !parentFile.includes('.asar.unpacked')) {
      const unpackedParent = withParentLookupPaths(parentFile.replace(/\.asar/g, '.asar.unpacked'));
      try {
        return originalResolveFilename.call(this, request, unpackedParent, isMain, options);
      } catch (error) {
        writeBootstrapLog(
          `unpacked_resolve_miss request=${request} parent=${parentFile} error=${
            error?.message || String(error)
          }`
        );
      }
    }

    if (isBareRequest && parentFile.includes('.asar.unpacked')) {
      const packagedParent = withParentLookupPaths(
        parentFile.replace(/\.asar\.unpacked/g, '.asar')
      );
      try {
        return originalResolveFilename.call(this, request, packagedParent, isMain, options);
      } catch (error) {
        writeBootstrapLog(
          `packaged_resolve_miss request=${request} parent=${parentFile} error=${
            error?.message || String(error)
          }`
        );
      }

      return originalResolveFilename.call(
        this,
        request,
        withParentLookupPaths(parentFile),
        isMain,
        options
      );
    }

    return originalResolveFilename.call(this, request, parent, isMain, options);
  };

  if (preferredNodePathEntries.length > 0) {
    process.env.NODE_PATH = [...preferredNodePathEntries, existingNodePath]
      .filter(Boolean)
      .join(path.delimiter);
    Module._initPaths();
    writeBootstrapLog(`nodePath=${process.env.NODE_PATH}`);
  }
  // The scoped bootstrap sets this path only after validating the signed
  // environment, installed executable and original private profile.
  const applicationProfile = scopedComputerUseRoot ? process.env.AGLIT_USER_DATA_PATH : path.join(computerUseRoot, 'profile');
  const applicationSelector = path.join(applicationProfile, 'deploy', 'computer-use-application.json');
  let computerUseApplication = null;
  const windowsStagingApplication = process.platform === 'win32' && process.arch === 'x64' && scopedComputerUseRoot &&
    require('./package.json').aglitDesktopEnvironment?.environment === 'staging';
  const pendingApplication = path.join(applicationProfile, 'deploy', 'computer-use-application-activation.json');
  if (computerUseRequested && (!scopedComputerUseRoot || process.platform === 'darwin' || windowsStagingApplication) &&
      (fs.existsSync(applicationSelector) || fs.existsSync(pendingApplication))) {
    const nativeEntry = path.join(process.resourcesPath, 'app.asar.unpacked',
      'dist-electron', 'desktop-app', 'electron', 'runtime-native-entry.js');
    computerUseApplication = require(nativeEntry).loadComputerUseApplication(applicationProfile);
    if (windowsStagingApplication && computerUseApplication) windowsApplicationRoot = computerUseApplication.root;
    if (computerUseApplication) Object.assign(process.env, {
      AGLIT_RUNTIME_ROOT: windowsApplicationRoot ? installedRoot : computerUseApplication.root,
      AGLIT_PRODUCTION_RUNTIME_RELEASE: '1',
      AGLIT_ELECTRON_DIST_DIR: path.join(computerUseApplication.root, 'dist-electron'),
      AGLIT_DESKTOP_DIST_DIR: path.join(computerUseApplication.root, 'dist'),
      AGLIT_DESKTOP_BUILD_INFO_PATH: path.join(computerUseApplication.root, 'dist-electron/desktop-app/build-info.json'),
    });
  }
  // Packaged Windows Electron ignores a positional application root. Resolve
  // supervised signed generations through installed native verification instead.
  if (computerUseApplication || process.platform === 'win32' && process.env.AGLIT_PRODUCTION_RUNTIME_RELEASE !== undefined) {
    if (!computerUseApplication && (computerUseRequested || wantsRuntimeSupervisor)) throw new Error('Conflicting signed runtime launch mode');
    const nativeEntry = path.join(process.resourcesPath, 'app.asar.unpacked',
      'dist-electron', 'desktop-app', 'electron', 'runtime-native-entry.js');
    const verified = computerUseApplication || require(nativeEntry).loadSignedRuntimeEntry();
    if (Module._cache[verified.entryPath]) throw new Error('Signed runtime entry was already loaded');
    // Compile the exact signed buffer, retaining ordinary CommonJS filenames,
    // relative resolution, parent linkage and cycle/cache behavior.
    const runtimeModule = new Module(verified.entryPath, module);
    runtimeModule.filename = verified.entryPath;
    runtimeModule.paths = Module._nodeModulePaths(path.dirname(verified.entryPath));
    Module._cache[verified.entryPath] = runtimeModule;
    try {
      writeBootstrapLog(`signed_runtime_entry=${verified.entryPath}`);
      runtimeModule._compile(verified.bytes.toString('utf8'), verified.entryPath);
      runtimeModule.loaded = true;
    } catch (error) {
      delete Module._cache[verified.entryPath];
      const childIndex = module.children.indexOf(runtimeModule);
      if (childIndex >= 0) module.children.splice(childIndex, 1);
      throw error;
    }
  } else {
    require(target);
  }
} catch (error) {
  writeBootstrapLog(`require failed: ${error?.stack || error?.message || String(error)}`);
  // Electron can keep a fatal exception dialog alive indefinitely. A failed
  // bootstrap under an activation hold cannot answer the updater's handshake.
  // Exit this candidate only, so the CLI can safely restore the prior install.
  if (computerUseRequested && fs.existsSync(path.join(computerUseRoot, 'update-activation.json'))) {
    process.exit(1);
  }
  throw error;
}
