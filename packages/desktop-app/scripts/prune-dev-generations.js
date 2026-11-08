const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasRuntimeData(root, allowCompilerLinks = false) {
  const pending = [root];
  let count = 0;
  while (pending.length) {
    for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
      if (++count > 100000) return true;
      if (
        /^(\.codex.*|\.hermes.*|agents|sessions|history\.jsonl|state_\d+\.sqlite.*|rollout-.*\.jsonl)$/i.test(
          entry.name
        )
      )
        return true;
      if (entry.isSymbolicLink()) {
        if (!allowCompilerLinks) return true;
        continue; // Removing a compiler link never traverses its target.
      }
      if (entry.isDirectory()) pending.push(path.join(entry.parentPath || entry.path, entry.name));
    }
  }
  return false;
}

function runtimeReferences() {
  if (process.platform === 'win32') {
    const references = windowsInspection('inventory').references.join('\n');
    assertNoCompilerLease(references);
    return references;
  }
  const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 };
  // Fail closed if either inventory fails. Open mappings protect MCP children
  // and native hosts as well as the selected Electron generation.
  const inspect = (command, args) => {
    const result = spawnSync(command, args, options);
    if (result.error || result.status !== 0 || result.stderr.trim()) {
      throw new Error(`Incomplete runtime inventory from ${command}; cleanup deferred`);
    }
    return result.stdout;
  };
  const processes = inspect('/bin/ps', ['-axo', 'args=']);
  assertNoCompilerLease(processes);
  return processes + '\n' + inspect('/usr/sbin/lsof', ['-nP', '-Fpn']);
}

function assertNoCompilerLease(processes) {
  if (
    /(?:^|[\/\\\s])(?:build-electron-main|build-mcp-stdio-server|build-sdk-ipc-client|sync-runtime-scripts)\.js(?:\s|$|")/m.test(
      processes
    )
  )
    throw new Error('Compiler build lease is active; cleanup deferred');
}

function windowsInspection(action, candidate, processId) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      // Managed Windows keeps its persistent policy Restricted. This reviewed
      // read-only adapter needs the same process-local policy as the installer.
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(__dirname, 'inspect-dev-generation-windows.ps1'),
      '-Action',
      action,
      ...(candidate ? ['-Candidate', candidate] : []),
      ...(processId ? ['-ProcessId', String(processId)] : []),
    ],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 }
  );
  if (result.error || result.status !== 0 || result.stderr.trim()) {
    throw new Error('Incomplete Windows runtime inventory or locked dependency; cleanup deferred');
  }
  const response = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
  if (
    response.complete !== true ||
    !Array.isArray(response.references) ||
    response.references.some(value => typeof value !== 'string')
  ) {
    throw new Error('Incomplete Windows runtime inventory; cleanup deferred');
  }
  return response;
}

function runtimeStatePaths(
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  stateRoots = []
) {
  const base =
    platform === 'win32' ? env.APPDATA : path.join(home, 'Library', 'Application Support');
  const paths = platform === 'win32' ? path.win32 : path;
  if (!base || !paths.isAbsolute(base))
    throw new Error('Runtime state location unknown; cleanup deferred');
  const roots = ['Aglit AI', 'Aglit AI (Dev)'].map(name => paths.join(base, name));
  for (const custom of [
    ...stateRoots,
    ...(env.AGLIT_USER_DATA_PATH ? [env.AGLIT_USER_DATA_PATH] : []),
  ]) {
    if (!paths.isAbsolute(custom))
      throw new Error('Custom runtime state location must be absolute');
    roots.push(custom);
  }
  return [...new Set(roots)].map(root => paths.join(root, 'deploy', 'runtime-generations.json'));
}

function durableReferences(stateRoots = []) {
  return runtimeStatePaths(process.platform, process.env, os.homedir(), stateRoots)
    .map(state => readDurableState(path.dirname(path.dirname(state))))
    .join('\n');
}

function readDurableState(root) {
  const render = selections =>
    selections
      .filter(value => value !== undefined)
      .map(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('Malformed supervisor state; cleanup deferred');
        return JSON.stringify(value);
      })
      .join('\n');
  const readJson = file => {
    try {
      if (fs.statSync(file).size > 16 * 1024 * 1024)
        throw new Error('Supervisor state exceeds inspection budget');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const selections = [readJson(path.join(root, 'deploy', 'runtime-generations.json'))];
  const legacy = readJson(path.join(root, 'deploy.json'));
  if (legacy !== undefined) {
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy))
      throw new Error('Malformed supervisor namespace; cleanup deferred');
    selections.push(legacy['runtime-generations']);
  }
  const database = path.join(root, 'storage-v2.sqlite');
  try {
    fs.statSync(database);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return render(selections);
  }
  // Read only the authoritative supervisor key, never enumerate user databases.
  // Missing native SQLite support, invalid schema or unreadable state fails closed.
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000');
    const size = db
      .prepare(
        'SELECT length(value) AS bytes FROM storage_entries WHERE namespace = ? AND key = ? AND deleted = 0'
      )
      .get('deploy', 'runtime-generations');
    if (size) {
      if (!Number.isInteger(size.bytes) || size.bytes > 16 * 1024 * 1024)
        throw new Error('Supervisor state exceeds inspection budget');
      const row = db
        .prepare(
          'SELECT value FROM storage_entries WHERE namespace = ? AND key = ? AND deleted = 0'
        )
        .get('deploy', 'runtime-generations');
      if (!row || typeof row.value !== 'string' || Buffer.byteLength(row.value) > 16 * 1024 * 1024)
        throw new Error('Supervisor state changed beyond inspection budget');
      selections.push(JSON.parse(row.value));
    }
  } finally {
    db.close();
  }
  return render(selections);
}

function referenced(refs, dir, platform = process.platform) {
  let text = refs.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  let needle = dir
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/\/$/, '');
  if (platform === 'win32') {
    text = text.toLowerCase();
    needle = needle.toLowerCase();
  }
  let at = -1;
  while ((at = text.indexOf(needle, at + 1)) >= 0) {
    const before = text.slice(0, at);
    const start = at === 0 || /[\s"'=]$/.test(before) || /(?:^|\n)n$/.test(before);
    const end = text[at + needle.length];
    if (start && (end === undefined || /[\/\s"']/.test(end))) return true;
  }
  return false;
}

function launcherControllerReference() {
  // Preserve live legacy launchers too: launch-electron historically used /tmp
  // when TMPDIR was absent, including on Windows. Do not migrate their lease.
  return [...new Set([os.tmpdir(), process.env.TMPDIR || '/tmp'])]
    .map(base =>
      readControllerReference(path.join(base, 'aglit-ai-dev-electron-launch.lock', 'owner.json'))
    )
    .join('\n');
}

function legacyWindowsController(
  owner,
  live,
  exists = file =>
    fs.lstatSync(file).isFile() &&
    path.win32.normalize(fs.realpathSync(file)).toLowerCase() ===
      path.win32.normalize(file).toLowerCase()
) {
  const unknown = () => {
    throw new Error('Legacy launcher ownership unknown; cleanup deferred');
  };
  if (
    Object.keys(owner).some(key => !['pid', 'watcherId', 'startedAt'].includes(key)) ||
    !Number.isInteger(owner.pid) ||
    owner.pid <= 0 ||
    !UUID.test(owner.watcherId) ||
    typeof owner.startedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(owner.startedAt) ||
    !Number.isFinite(Date.parse(owner.startedAt))
  )
    unknown();
  if (live === null) return '';
  if (!live || live.pid !== owner.pid || typeof live.createdAt !== 'string') unknown();
  const age = Date.parse(owner.startedAt) - Date.parse(live.createdAt);
  // Lease is written just after spawning. Never adopt a reused PID or older process.
  if (!Number.isFinite(age) || age < 0 || age > 1000) unknown();
  const normalize = value => path.win32.normalize(value).toLowerCase();
  if (
    typeof live.executablePath !== 'string' ||
    !path.win32.isAbsolute(live.executablePath) ||
    path.win32.basename(live.executablePath).toLowerCase() !== 'node.exe' ||
    typeof live.commandLine !== 'string' ||
    live.commandLine.length > 32768 ||
    /[\r\n]/.test(live.commandLine)
  )
    unknown();
  // Accept only the observed three positional arguments. Escaped/embedded quotes,
  // switches and malformed/ambiguous command lines remain protected.
  const args = [];
  let rest = live.commandLine.trim();
  while (rest) {
    const match = /^(?:"([^"\r\n]+)"|([^\s"]+))(?:\s+|$)/.exec(rest);
    if (!match) unknown();
    const arg = match[1] || match[2];
    if (arg.endsWith('\\')) unknown();
    args.push(arg);
    if (args.length > 3) unknown();
    rest = rest.slice(match[0].length);
  }
  if (
    args.length !== 3 ||
    normalize(args[0]) !== normalize(live.executablePath) ||
    args.some(arg => !path.win32.isAbsolute(arg))
  )
    unknown();
  const script = args[1];
  if (
    path.win32.basename(script).toLowerCase() !== 'launch-electron.js' ||
    path.win32.basename(path.win32.dirname(script)).toLowerCase() !== 'scripts'
  )
    unknown();
  const root = path.win32.dirname(path.win32.dirname(script));
  const relative = path.win32.relative(root, args[2]).replace(/\\/g, '/');
  if (
    !/^dist-dev-electron\/generations\/[0-9a-f-]{36}\/desktop-app\/electron\/runtime-supervisor\.js$/i.test(
      relative
    ) ||
    !UUID.test(relative.split('/')[2]) ||
    !exists(live.executablePath) ||
    !exists(script) ||
    !exists(args[2])
  )
    unknown();
  return args[2];
}

function readControllerReference(ownerPath) {
  let owner;
  try {
    owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
  if (process.platform === 'win32' && owner && owner.controllerPath === undefined) {
    const probe = windowsInspection('launcher', undefined, owner.pid);
    if (!Object.hasOwn(probe, 'launcher')) throw new Error('Launcher inventory incomplete');
    return legacyWindowsController(owner, probe.launcher);
  }
  if (
    !Number.isInteger(owner.pid) ||
    owner.pid <= 0 ||
    typeof owner.controllerPath !== 'string' ||
    !path.isAbsolute(owner.controllerPath)
  )
    throw new Error('Launcher ownership unknown; cleanup deferred');
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return '';
    throw error;
  }
  return owner.controllerPath;
}

function devResourceReferences(
  root,
  { packageDir = path.resolve(__dirname, '..'), env = process.env, platform = process.platform } = {}
) {
  // These links retain resource dependencies, never an alternative JS entry.
  // Windows keeps its existing native inspection/custody contract unchanged.
  if (platform !== 'darwin') return '';
  const uid = process.getuid();
  const snapshots = new Map();
  const same = (a, b) =>
    ['dev', 'ino', 'uid', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'].every(key => a[key] === b[key]);
  const inspect = (file, type) => {
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if (
      stat.uid !== uid ||
      (type !== 'link' && (stat.mode & 0o022) !== 0) ||
      (type === 'directory' && (!stat.isDirectory() || fs.realpathSync(file) !== file)) ||
      (type === 'link' && (!stat.isSymbolicLink() || stat.nlink !== 1)) ||
      (type === 'file' && (!stat.isFile() || stat.nlink !== 1))
    )
      throw new Error('Development resource custody is unknown; cleanup deferred');
    const previous = snapshots.get(file);
    if (previous && !same(previous, stat))
      throw new Error('Development resource changed during inspection; cleanup deferred');
    snapshots.set(file, stat);
    return stat;
  };
  const parents = (base, relative) => {
    let current = base;
    if (!inspect(current, 'directory')) return false;
    for (const segment of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      if (!inspect(current, 'directory')) return false;
    }
    return true;
  };
  const anchor = (base, relative) => {
    if (!parents(base, path.dirname(relative))) return '';
    const link = path.join(base, relative);
    let stat;
    try {
      stat = fs.lstatSync(link);
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
    // Emulation may contain an independent copied dist; it pins no generation.
    if (stat.isDirectory()) {
      inspect(link, 'directory');
      return '';
    }
    inspect(link, 'link');
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    const relativeTarget = path.relative(root, target);
    // Do not follow any outside or nested target, even to inspect its metadata.
    if (path.dirname(relativeTarget) !== '.' || !UUID.test(relativeTarget)) return '';
    return inspect(target, 'directory') ? target : '';
  };
  if (!parents(root, '')) throw new Error('Generation root custody is unknown; cleanup deferred');
  const appName = env.AGLIT_DEV_ELECTRON_NAME || 'Aglit AI (Dev)';
  if (typeof appName !== 'string' || !appName.trim() || /[/\\\0]/.test(appName) || appName === '.' || appName === '..')
    throw new Error('Development app resource location is unknown; cleanup deferred');
  const references = [
    anchor(packageDir, path.join('.cache', 'dev-electron-dist', `${appName}.app`, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron')),
  ];
  const base = path.resolve(
    env.AGLIT_DEV_RUNTIME_ROOT_BASE || env.AGLIT_RUNTIME_ROOT_BASE || path.join(packageDir, '.cache', 'runtime-emulation')
  );
  if (parents(base, '')) {
    const pointer = path.join(base, 'current-runtime.txt');
    const stat = inspect(pointer, 'file');
    if (stat) {
      if (stat.size > 4096) throw new Error('Development runtime pointer exceeds inspection budget');
      const fd = fs.openSync(pointer, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let selected;
      try {
        if (!same(stat, fs.fstatSync(fd))) throw new Error('Development runtime pointer changed');
        const bytes = Buffer.alloc(4097);
        const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
        if (length !== stat.size || !same(stat, fs.fstatSync(fd))) throw new Error('Development runtime pointer changed');
        selected = bytes.subarray(0, length).toString('utf8').trim();
      } finally {
        fs.closeSync(fd);
      }
      const relative = path.relative(base, selected);
      const parts = relative.split(path.sep);
      if (
        !path.isAbsolute(selected) || parts.length !== 2 || parts[1] !== 'app.asar.unpacked' ||
        !new RegExp(`^runtime-v[0-9A-Za-z.+-]+-${platform}-${process.arch}-layout[0-9]+(?:-recovery-[0-9]+)?$`).test(parts[0])
      )
        throw new Error('Development runtime pointer is unknown; cleanup deferred');
      references.push(anchor(base, path.join(relative, 'dist-electron')));
    }
  }
  for (const [file, stat] of snapshots) {
    if (!same(stat, fs.lstatSync(file)))
      throw new Error('Development resource changed during inspection; cleanup deferred');
  }
  return references.filter(Boolean).join('\n');
}

function computerUseServingReference(profileRoot) {
  const file = path.join(profileRoot, 'installation.json');
  const installation = JSON.parse(fs.readFileSync(file, 'utf8'));
  const script = `const path=require('node:path');const {control}=require(path.join(process.argv[2],'packages/cli/src/control.cjs'));control(path.join(process.argv[1],'profile/ipc/sdk-ipc.json'),'update-status').then(v=>{if(v.supported!==true||!Number.isSafeInteger(v.pid)||typeof v.sourceEntry!=='string'||!path.isAbsolute(v.sourceEntry))throw Error('Original runtime selection unavailable');process.stdout.write(v.sourceEntry)}).catch(()=>{process.exitCode=1});`;
  const result = spawnSync(process.execPath, ['-e', script, profileRoot, installation.sourceRoot],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 16384 });
  if (result.error || result.signal || result.status !== 0 || !path.isAbsolute(result.stdout))
    throw new Error('Original live source selection unavailable; cleanup deferred');
  return result.stdout;
}

function computerUseCompilerReferences(profileRoot, generationRoot) {
  if (!path.isAbsolute(profileRoot) || fs.realpathSync(profileRoot) !== profileRoot ||
      generationRoot !== path.join(profileRoot, 'watched-generations'))
    throw new Error('Original Computer Use compiler root required');
  const read = file => {
    const s = fs.lstatSync(file);
    if (!s.isFile() || s.isSymbolicLink() || s.uid !== process.getuid() || s.nlink !== 1 || s.size > 1024 * 1024)
      throw new Error('Computer Use selection custody unavailable');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };
  const installation = read(path.join(profileRoot, 'installation.json'));
  if (installation.profile !== path.join(profileRoot, 'profile') || !path.isAbsolute(installation.sourceRoot))
    throw new Error('Computer Use installation binding unavailable');
  const controls = [path.join(profileRoot, 'source-app/package.json'), ...fs.readdirSync(profileRoot)
    .filter(name => name.endsWith('.json')).map(name => path.join(profileRoot, name))];
  const app = read(controls[0]);
  if (typeof app.main !== 'string' || !path.isAbsolute(app.main)) throw new Error('Canonical source entry selection required');
  const references = [];
  const visit = value => {
    if (typeof value === 'string' && value.includes(generationRoot + path.sep)) references.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  controls.forEach(file => visit(read(file)));
  return references.join('\n');
}

function pruneDevGenerations(
  root,
  {
    apply = false,
    keep = 0,
    minAgeMs = 3600000,
    getReferences = runtimeReferences,
    getControllerReference = launcherControllerReference,
    getResourceReferences = () => devResourceReferences(root),
    stateRoots = [],
    computerUseRoot,
    getServingReference = () => computerUseRoot ? computerUseServingReference(computerUseRoot) : '',
    getDurableReferences = () => durableReferences(stateRoots),
    validateCandidate = process.platform === 'win32'
      ? dir => windowsInspection('validate', dir)
      : () => {},
    maxCandidates = process.platform === 'win32' ? 4 : 20,
    maxDurationMs = 60000,
    now = Date.now(),
  } = {}
) {
  root = path.resolve(root);
  const computerUseReferences = () => computerUseRoot ? computerUseCompilerReferences(computerUseRoot, root) : '';
  if (computerUseRoot) computerUseReferences();
  if (!Number.isInteger(keep) || keep < 0 || minAgeMs < 60000)
    throw new Error('Keep must be a nonnegative integer; minimum age is 60 seconds');
  if (
    !Number.isInteger(maxCandidates) ||
    maxCandidates < 1 ||
    maxCandidates > 20 ||
    !Number.isFinite(maxDurationMs) ||
    maxDurationMs < 1000 ||
    maxDurationMs > 60000
  )
    throw new Error('Retention inspection requires a bounded positive budget');
  const started = Date.now();
  let inspected = 0;
  if (fs.realpathSync(root) !== root) throw new Error('Generation root must not be symlinked');
  const entriesAtStart = fs.readdirSync(root, { withFileTypes: true });
  const protectedEntries = entriesAtStart
    .filter(entry => !entry.isDirectory() || !UUID.test(entry.name))
    .map(entry => ({
      generation: entry.name,
      action: 'keep',
      reason: 'unexpected-generation-entry',
    }));
  const candidates = entriesAtStart
    .filter(entry => entry.isDirectory() && UUID.test(entry.name))
    .map(entry => ({ name: entry.name, dir: path.join(root, entry.name) }))
    .sort((a, b) => fs.statSync(b.dir).mtimeMs - fs.statSync(a.dir).mtimeMs);
  const freshReferences = () => {
    const references = getReferences();
    return references + '\n' + getControllerReference() + '\n' + getDurableReferences() + '\n' + getResourceReferences() + '\n' + computerUseReferences() + '\n' + getServingReference();
  };
  const references = freshReferences();
  const results = [];
  for (const [index, candidate] of candidates.entries()) {
    let reason =
      index < keep
        ? 'rollback-build'
        : now - fs.statSync(candidate.dir).mtimeMs < minAgeMs
          ? 'recent-build'
          : referenced(references, candidate.dir)
            ? 'runtime-reference'
            : null;
    if (!reason && (inspected >= maxCandidates || Date.now() - started >= maxDurationMs)) {
      results.push({ generation: candidate.name, action: 'keep', reason: 'inspection-budget' });
      continue;
    }
    if (!reason) inspected++;
    // Only compiler output is disposable; never collect an unexpected runtime HOME.
    const entries = fs.readdirSync(candidate.dir);
    const compilerEntries = ['desktop-app', 'runtime', 'types', ...(computerUseRoot ?
      ['runtime-emulation', 'source-inputs.json', 'source-input-hashes.json', '.generation-slot.json'] : [])];
    if (entries.some(name => !compilerEntries.includes(name))) {
      reason = 'unexpected-content';
    }
    if (!reason && hasRuntimeData(candidate.dir, Boolean(computerUseRoot))) reason = 'embedded-runtime-data';
    if (!reason) {
      try {
        validateCandidate(candidate.dir);
      } catch {
        reason = 'locked-or-inaccessible-dependency';
      }
    }
    if (!reason && apply) {
      if (referenced(freshReferences(), candidate.dir)) reason = 'runtime-reference-recheck';
      else if (hasRuntimeData(candidate.dir, Boolean(computerUseRoot))) reason = 'embedded-runtime-data-recheck';
      else {
        // Native Windows open/mapped files and exact directory handles are checked
        // again after refreshed supervisor/process selection, before any removal.
        validateCandidate(candidate.dir);
        if (fs.realpathSync(candidate.dir) !== candidate.dir)
          throw new Error('Compiler generation changed into an alias; cleanup deferred');
        // Native inspection can take seconds. Refresh selections after it too:
        // a pin acquired during inspection must prevent removal.
        if (referenced(freshReferences(), candidate.dir)) reason = 'runtime-reference-recheck';
        else if (hasRuntimeData(candidate.dir, Boolean(computerUseRoot))) reason = 'embedded-runtime-data-recheck';
        else fs.rmSync(candidate.dir, { recursive: true });
      }
    }
    results.push({
      generation: candidate.name,
      action: reason ? 'keep' : apply ? 'removed' : 'would-remove',
      ...(reason ? { reason } : {}),
    });
  }
  return results.concat(protectedEntries);
}

module.exports = {
  pruneDevGenerations,
  referenced,
  runtimeStatePaths,
  assertNoCompilerLease,
  readDurableState,
  legacyWindowsController,
  devResourceReferences,
};
if (require.main === module) {
  const stateRoots = [];
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--state-root') {
      if (!process.argv[i + 1] || !path.isAbsolute(process.argv[i + 1]))
        throw new Error('State root must be an absolute owning user-data path');
      stateRoots.push(process.argv[++i]);
    }
  }
  const computerUseIndex = process.argv.indexOf('--computer-use-root');
  const computerUseRoot = computerUseIndex >= 0 ? process.argv[computerUseIndex + 1] : undefined;
  const rootIndex = process.argv.indexOf('--root');
  const budgetIndex = process.argv.indexOf('--max-candidates');
  const maxCandidates = budgetIndex >= 0 ? Number(process.argv[budgetIndex + 1]) : undefined;
  const root =
    rootIndex >= 0
      ? process.argv[rootIndex + 1]
      : path.resolve(__dirname, '../dist-dev-electron/generations');
  const results = pruneDevGenerations(root, {
    apply: process.argv.includes('--apply'),
    stateRoots,
    computerUseRoot,
    maxCandidates,
  });
  console.log(
    JSON.stringify(
      process.argv.includes('--summary')
        ? {
            removed: results.filter(result => result.action === 'removed').length,
            retained: results.filter(result => result.action === 'keep').length,
            eligible: results.filter(result => result.action === 'would-remove').length,
            pending: results.filter(result => result.reason === 'inspection-budget').length,
          }
        : results,
      null,
      2
    )
  );
}
