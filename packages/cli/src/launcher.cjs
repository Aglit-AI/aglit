'use strict';
// Copied to the private installation root. It has no npm dependencies and its
// filename remains fixed while versioned CLI/runtime generations are replaced.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
// Every refusal names the check, what it expected and what it found.
const shown = value => value === undefined ? 'nothing' : JSON.stringify(value);
const check = (ok, message) => { if (!ok) throw Error(message); };
const root = __dirname;
try {
  const record = path.join(root, 'cli-installation.json');
  const stat = fs.lstatSync(record);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, `${record} must be a single regular file`);
  check(stat.size <= 65536, `${record} is ${stat.size} bytes; expected at most 65536`);
  const realRoot = fs.realpathSync(root);
  check(realRoot === root, `installation root ${shown(root)} resolves to ${shown(realRoot)}; expected no link`);
  check(process.platform === 'win32' || stat.uid === process.getuid() && !(stat.mode & 0o077),
    `${record} must be private to this user (owner ${stat.uid}, mode ${(stat.mode & 0o777).toString(8)})`);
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
      check(lock.isFile() && !lock.isSymbolicLink() && lock.size <= 65536, `update lock ${updating} must be a small regular file`);
      check(process.platform === 'win32' || lock.uid === process.getuid() && !(lock.mode & 0o077),
        `update lock ${updating} must be private to this user (owner ${lock.uid}, mode ${(lock.mode & 0o777).toString(8)})`);
      owner = JSON.parse(fs.readFileSync(updating, 'utf8'));
    } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    check(Number.isSafeInteger(owner.pid) && owner.pid > 0, `update lock ${updating} names no process; got pid ${shown(owner.pid)}`);
    try { process.kill(owner.pid, 0); } catch (error) { if (error.code !== 'ESRCH') throw error; break; }
    if (pipelineCommand && !fs.existsSync(transaction) && !fs.existsSync(activation)) break;
    if (Date.now() >= deadline) {
      fs.writeSync(explicitCommand ? 2 : 1, 'Aglit update is active; startup is deferred.\n');
      process.exit(explicitCommand ? 75 : 0);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  const value = JSON.parse(fs.readFileSync(record, 'utf8')), current = value.current;
  check(value.kind === 'aglit-cli-installation-v1', `${record} kind is ${shown(value.kind)}; expected "aglit-cli-installation-v1"`);
  check(current && typeof current.directory === 'string', `${record} selects no CLI directory`);
  check(current.directory.startsWith(path.join(root, 'cli') + path.sep),
    `${record} selects CLI ${shown(current.directory)}; expected a folder inside ${shown(path.join(root, 'cli'))}`);
  check(/^[a-f0-9]{64}$/.test(current.sha256), `${record} has no valid CLI sha256; got ${shown(current.sha256)}`);
  const entry = path.join(current.directory, 'node_modules/@aglit-ai/cli/bin/aglit.cjs');
  check(fs.existsSync(entry), `selected CLI ${current.version || ''} is missing: ${entry} does not exist`);
  const file = fs.lstatSync(entry);
  check(file.isFile() && !file.isSymbolicLink() && fs.realpathSync(entry) === entry, `selected CLI ${entry} must be a regular file, not a link`);
  check(file.size <= 1024 * 1024, `selected CLI ${entry} is ${file.size} bytes; expected at most 1 MiB`);
  const digest = crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
  check(digest === current.sha256, `selected CLI ${entry} changed: sha256 ${digest}, expected ${current.sha256} from ${record}`);
  const installation = path.join(root,'installation.json');
  check(fs.existsSync(installation), `${installation} is missing`);
  const installed = JSON.parse(fs.readFileSync(installation,'utf8'));
  const sourceDevelopment = installed.kind === 'aglit-computer-use-development-v1';
  if (sourceDevelopment) {
    check(installed.root === root, `${installation} root is ${shown(installed.root)}; expected ${shown(root)}`);
    check(process.env.NODE_ENV === 'development', `source development installation needs NODE_ENV=development; got ${shown(process.env.NODE_ENV)}`);
    check(process.env.AGLIT_DEV_COMPUTER_USE_ROOT === root, `AGLIT_DEV_COMPUTER_USE_ROOT is ${shown(process.env.AGLIT_DEV_COMPUTER_USE_ROOT)}; expected ${shown(root)}`);
    check(process.env.AGLIT_DEV_SOURCE_ROOT === installed.sourceRoot, `AGLIT_DEV_SOURCE_ROOT is ${shown(process.env.AGLIT_DEV_SOURCE_ROOT)}; expected ${shown(installed.sourceRoot)}`);
  }
  const environment = sourceDevelopment ? 'dev' : installed.environment || 'production';
  check(['production','dev','staging'].includes(environment), `${installation} environment is ${shown(environment)}; expected production, dev or staging`);
  const expectedRoot = environment === 'production' ? 'Aglit Computer Use' : 'Aglit Computer Use ('+(environment === 'dev' ? 'Dev' : 'Staging')+')';
  const miniComputer = installed.miniComputerOwnerSha256 !== undefined;
  if (miniComputer) {
    check(path.basename(root) === 'cli-installation', `mini computer installation must live in a "cli-installation" folder; got ${shown(root)}`);
    check(/^[a-f0-9]{64}$/.test(installed.miniComputerOwnerSha256), `${installation} has no valid mini computer owner`);
  }
  const separateWindowsRuntime = process.platform === 'win32' && environment === 'production' && path.basename(root) === 'Aglit Computer Use Runtime';
  check(miniComputer || sourceDevelopment || path.basename(root) === expectedRoot || separateWindowsRuntime,
    `${environment} installation folder is ${shown(path.basename(root))}; expected ${shown(expectedRoot)}` +
    (process.platform === 'win32' && environment === 'production' ? ' or "Aglit Computer Use Runtime"' : ''));
  const target = miniComputer ? path.join(path.dirname(entry),'aglit-mini-computer.cjs') : entry;
  const result = spawnSync(process.execPath, [target, ...process.argv.slice(2)], {stdio: 'inherit', windowsHide: true, env: {...process.env, AGLIT_CLI_ENVIRONMENT: environment}});
  process.exitCode = result.status ?? 1;
} catch (error) {
  process.stderr.write(`Aglit private CLI launcher in ${root} cannot start: ${error.message}\n` +
    'Reinstall @aglit-ai/cli to repair it.\n');
  process.exitCode = 1;
}
