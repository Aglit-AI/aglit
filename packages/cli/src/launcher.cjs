'use strict';
// Copied to the private installation root. It has no npm dependencies and its
// filename remains fixed while versioned CLI/runtime generations are replaced.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
try {
  const root = __dirname, record = path.join(root, 'cli-installation.json');
  const stat = fs.lstatSync(record);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || stat.nlink !== 1 || fs.realpathSync(root) !== root ||
      process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error();
  const updating = path.join(root, 'updating.lock');
  // The background updater holds this lock for each routine check (every minute on
  // Staging), so an explicit command waits briefly for it instead of failing.
  const explicitCommand = process.argv.length > 2;
  // These only ask the running Desktop. A routine check can hold the lock for a
  // whole runtime download (10+ minutes on Mike, 2026-12-07), which made every
  // delegated chat read or send on that computer stall and then fail. They wait
  // only while a runtime is actually being swapped (transaction or activation).
  // Forwarded chat commands arrive as `--environment NAME chats ...`.
  const commandGroup = process.argv[2] === '--environment' ? process.argv[4] : process.argv[2];
  const pipelineCommand = ['pipelines','chats','tasks','messages','employees','soul'].includes(commandGroup);
  const transaction = path.join(root, 'update-transaction.json');
  const activation = path.join(root, 'update-activation.json');
  for (const deadline = Date.now() + (explicitCommand ? 120000 : 0); fs.existsSync(updating);) {
    let owner;
    try {
      const lock = fs.lstatSync(updating);
      if (!lock.isFile() || lock.isSymbolicLink() || lock.size > 65536 || process.platform !== 'win32' && (lock.uid !== process.getuid() || lock.mode & 0o077)) throw Error();
      owner = JSON.parse(fs.readFileSync(updating, 'utf8'));
    } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw Error();
    try { process.kill(owner.pid, 0); } catch (error) { if (error.code !== 'ESRCH') throw error; break; }
    if (pipelineCommand && !fs.existsSync(transaction) && !fs.existsSync(activation)) break;
    if (Date.now() >= deadline) {
      fs.writeSync(explicitCommand ? 2 : 1, 'Aglit update is active; startup is deferred.\n');
      process.exit(explicitCommand ? 75 : 0);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  const value = JSON.parse(fs.readFileSync(record, 'utf8')), current = value.current;
  if (value.kind !== 'aglit-cli-installation-v1' || !current || typeof current.directory !== 'string' ||
      !current.directory.startsWith(path.join(root, 'cli') + path.sep) || !/^[a-f0-9]{64}$/.test(current.sha256)) throw Error();
  const entry = path.join(current.directory, 'node_modules/@aglit-ai/cli/bin/aglit.cjs');
  const file = fs.lstatSync(entry);
  if (!file.isFile() || file.isSymbolicLink() || fs.realpathSync(entry) !== entry || file.size > 1024 * 1024 ||
      crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex') !== current.sha256) throw Error();
  const installation = path.join(root,'installation.json');
  const installed = JSON.parse(fs.readFileSync(installation,'utf8'));
  const sourceDevelopment = installed.kind === 'aglit-computer-use-development-v1';
  if (sourceDevelopment && (installed.root !== root || process.env.NODE_ENV !== 'development' ||
      process.env.AGLIT_DEV_COMPUTER_USE_ROOT !== root ||
      process.env.AGLIT_DEV_SOURCE_ROOT !== installed.sourceRoot)) throw Error();
  const environment = sourceDevelopment ? 'dev' : installed.environment || 'production';
  if (!['production','dev','staging'].includes(environment)) throw Error();
  const expectedRoot = environment === 'production' ? 'Aglit Computer Use' : 'Aglit Computer Use ('+(environment === 'dev' ? 'Dev' : 'Staging')+')';
  const miniComputer = installed.miniComputerOwnerSha256 !== undefined;
  if (miniComputer && (path.basename(root) !== 'cli-installation' || !/^[a-f0-9]{64}$/.test(installed.miniComputerOwnerSha256))) throw Error();
  const separateWindowsRuntime = process.platform === 'win32' && environment === 'production' && path.basename(root) === 'Aglit Computer Use Runtime';
  if (!miniComputer && !sourceDevelopment && path.basename(root) !== expectedRoot && !separateWindowsRuntime) throw Error();
  const target = miniComputer ? path.join(path.dirname(entry),'aglit-mini-computer.cjs') : entry;
  const result = spawnSync(process.execPath, [target, ...process.argv.slice(2)], {stdio: 'inherit', windowsHide: true, env: {...process.env, AGLIT_CLI_ENVIRONMENT: environment}});
  process.exitCode = result.status ?? 1;
} catch {
  process.stderr.write('Aglit private CLI launcher is unavailable. Reinstall @aglit-ai/cli to repair it.\n'); process.exitCode = 1;
}
