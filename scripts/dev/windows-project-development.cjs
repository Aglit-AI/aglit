'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { isIPv4 } = require('node:net');
const { cpus, homedir } = require('node:os');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');

const execute = promisify(execFile);
const shareName = /^\\\\(127\.[\d.]+)\\([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\\?$/i;
const required = ['package.json', 'pnpm-lock.yaml', 'scripts/dev/dev.js', 'packages/desktop-app/package.json'];
const ignoredDirectories = new Set(['.git', '.dev']);
const windowsEpoch = 621355968000000000n;

function registeredShareId(source) {
  const match = shareName.exec(source);
  return match && isIPv4(match[1]) ? match[2].toLowerCase() : null;
}

function identifyProject(source) {
  const drive = /^[a-z]:\\$/i.test(source);
  if (process.platform !== 'win32' || !(drive || registeredShareId(source))) return null;
  let resolved;
  try {
    resolved = fs.realpathSync.native(source);
  } catch (error) {
    if (!drive || error.code !== 'EBADF') throw error;
    // Windows can reject a final-path query on an active SMB drive root.
    // Confirm the exact drive's live mapping using the SMB client itself.
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    resolved = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
      "$mapping = @(Get-SmbMapping -LocalPath $env:AGLIT_DEV_PROJECT_DRIVE -ErrorAction SilentlyContinue)",
      "if ($mapping.Count -eq 1 -and $mapping[0].Status -eq 'OK') { [Console]::WriteLine($mapping[0].RemotePath) }",
    ].join('; ')], {
      cwd: homedir(), env: { ...process.env, AGLIT_DEV_PROJECT_DRIVE: source.slice(0, 2) },
      encoding: 'utf8', timeout: 15_000, windowsHide: true,
    }).trim();
    if (!registeredShareId(resolved)) throw error;
  }
  return registeredShareId(resolved);
}

function ensureLocalDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const entry = fs.lstatSync(directory);
  if (!entry.isDirectory() || entry.isSymbolicLink() ||
      fs.realpathSync.native(directory).toLowerCase() !== directory.toLowerCase()) {
    throw Error('Expected a local project build directory: ' + directory);
  }
}

function validRelative(relative) {
  return typeof relative === 'string' && relative.split('/').every(part =>
    part && part !== '.' && part !== '..' && !/[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part));
}

async function readProject(source, reportProgress) {
  // Windows directory entries already carry size and modification time. Reading
  // them together avoids issuing thousands of individual SMB metadata requests.
  const list = String.raw`
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

public static class RegisteredProjectInventory {
  public static void Write(string path) {
    var root = new DirectoryInfo(path);
    var prefix = root.FullName.TrimEnd('\\') + "\\";
    var directories = new[] { root };
    var count = 0;
    while (directories.Length != 0) {
      var pending = new ConcurrentBag<DirectoryInfo>();
      Parallel.ForEach(directories, new ParallelOptions { MaxDegreeOfParallelism = 32 }, directory => {
        foreach (var entry in directory.EnumerateFileSystemInfos()) {
          if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) continue;
          var child = entry as DirectoryInfo;
          if (child != null) {
            if (!child.Name.Equals(".git", StringComparison.OrdinalIgnoreCase) &&
                !child.Name.Equals(".dev", StringComparison.OrdinalIgnoreCase)) pending.Add(child);
            continue;
          }
          if (Interlocked.Increment(ref count) > 50000) throw new IOException("Development project exceeds its file budget");
          var file = (FileInfo) entry;
          var relative = file.FullName.Substring(prefix.Length).Replace('\\', '/');
          Console.WriteLine(relative + "\t" + file.LastWriteTimeUtc.Ticks + "\t" + file.Length);
        }
      });
      directories = pending.ToArray();
    }
  }
}
'@
try {
  [RegisteredProjectInventory]::Write($env:AGLIT_DEV_PROJECT_ENUMERATION_ROOT)
} catch {
  $cause = $_.Exception.GetBaseException()
  [Console]::Error.WriteLine(('Project inventory failed ({0}, 0x{1:X8}): {2}' -f $cause.GetType().Name, $cause.HResult, $cause.Message))
  exit 1
}
`;
  const scan = execute('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(list, 'utf16le').toString('base64'),
  ], {
    cwd: homedir(),
    env: { ...process.env, AGLIT_DEV_PROJECT_ENUMERATION_ROOT: source },
    windowsHide: true, timeout: 600_000, maxBuffer: 16 * 1024 * 1024,
  });
  let entries = 0;
  let nextReport = 2000;
  if (reportProgress) scan.child.stdout.on('data', chunk => {
    for (const character of chunk) if (character === '\n') entries++;
    if (entries >= nextReport) {
      console.info('[dev] Read ' + entries + ' project files.');
      nextReport += 2000;
    }
  });
  const { stdout } = await scan.catch(error => {
    const errors = error.stderr?.trim().split(/\r?\n/) ?? [];
    const reported = errors.find(line => line.startsWith('Project inventory failed ('));
    const reason = error.killed ? 'the SMB inventory timed out' : reported || errors[0] || error.code;
    throw Error('Could not read the registered project: ' + reason);
  });
  const files = new Map();
  const windowsNames = new Set();
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    const [relative, ticks, size, extra] = line.split('\t');
    if (extra !== undefined || !validRelative(relative) || !/^\d+$/.test(ticks) || !/^\d+$/.test(size) ||
        relative.split('/').some(part => ignoredDirectories.has(part.toLowerCase()))) {
      throw Error('Invalid file inventory from the registered project');
    }
    const name = relative.toLowerCase();
    if (windowsNames.has(name)) throw Error('The registered project contains Windows filename collisions');
    windowsNames.add(name);
    files.set(relative, ticks + ':' + size);
  }
  if (!required.every(relative => files.has(relative))) throw Error('The registered project did not expose the Dev source');
  return files;
}

async function transferProjectFile(input, temporary, size) {
  const large = size >= 8 * 1024 ** 2;
  for (let attempt = 0; ; attempt++) {
    try {
      if (large) {
        // Resume the same source stamp after a tunnel timeout. Individual
        // reads have their own SMB deadlines and preserve completed chunks.
        const partial = fs.lstatSync(temporary, { throwIfNoEntry: false });
        if (partial && (!partial.isFile() || partial.size > size)) throw Error('Invalid project transfer checkpoint');
        const start = partial?.size ?? 0;
        if (start < size) {
          await pipeline(
            fs.createReadStream(input, { highWaterMark: 1024 ** 2, start }),
            fs.createWriteStream(temporary, { flags: partial ? 'a' : 'wx' }),
          );
        }
      } else {
        const contents = await fs.promises.readFile(input);
        await fs.promises.writeFile(temporary, contents, { flag: 'wx' });
      }
      if ((await fs.promises.stat(temporary)).size !== size) throw Error('Project file changed during transfer');
      return;
    } catch (error) {
      if (!large) await fs.promises.rm(temporary, { force: true });
      // The Windows SMB client can invalidate a handle during a transfer.
      if (attempt >= 2 || !['UNKNOWN', 'EIO', 'ETIMEDOUT', 'EBUSY', 'ENETRESET', 'EBADF'].includes(error.code)) {
        throw Error('Could not transfer ' + input + ': ' + error.message);
      }
      await delay(500 * 4 ** attempt);
    }
  }
}

async function syncProject(source, id, destination, previous, save) {
  const files = await readProject(source, !previous.size);
  if (identifyProject(source) !== id) throw Error('The registered project mount changed');
  // A previously interrupted cold transfer may predate its first receipt.
  // Only a complete atomically renamed file can retain the exact SMB stamp.
  if (!previous.size) {
    for (const [relative, stamp] of files) {
      const existing = fs.lstatSync(path.join(destination, relative), { bigint: true, throwIfNoEntry: false });
      if (existing?.isFile() && `${windowsEpoch + existing.mtimeNs / 100n}:${existing.size}` === stamp) {
        previous.set(relative, stamp);
      }
    }
    if (previous.size) {
      console.info('[dev] Resuming from ' + previous.size + ' completed project files.');
      save(previous);
    }
  }
  const changed = [...files].filter(([relative, stamp]) =>
    previous.get(relative) !== stamp || !fs.existsSync(path.join(destination, relative)));
  const keptPaths = new Set([...files.keys()].map(relative => relative.toLowerCase()));
  const removed = [...previous.keys()].filter(relative => !keptPaths.has(relative.toLowerCase()));
  if (!changed.length && !removed.length) return files;
  console.info('[dev] Syncing registered Windows build source (' + changed.length + ' updated, ' + removed.length + ' removed).');
  const promises = fs.promises;
  const localDirectories = new Set();
  const transfers = path.join(path.dirname(destination), 'transfers');
  ensureLocalDirectory(transfers);
  const concurrency = Math.min(24, cpus().length * 2, changed.length);
  let completed = 0;
  const failures = [];
  const copyWorkers = Array.from({ length: concurrency }, async (_, worker) => {
    for (let index = worker; index < changed.length && failures.length < concurrency; index += concurrency) {
      const [relative, stamp] = changed[index];
      const output = path.join(destination, relative);
      const parent = path.dirname(output);
      if (!localDirectories.has(parent)) {
        ensureLocalDirectory(parent);
        localDirectories.add(parent);
      }
      // Keep incomplete writes outside the tree watched by the Dev compilers.
      const size = Number(stamp.split(':')[1]);
      const large = size >= 8 * 1024 ** 2;
      const name = large ? createHash('sha256').update(relative + '\n' + stamp).digest('hex') : randomUUID();
      const temporary = path.join(transfers, name);
      try {
        await transferProjectFile(path.join(source, relative), temporary, size);
        await promises.rename(temporary, output);
        previous.set(relative, stamp);
        if (++completed % 500 === 0) {
          save(previous);
          console.info('[dev] Prepared ' + completed + ' of ' + changed.length + ' updated files.');
        }
      } catch (error) {
        failures.push(error);
      } finally {
        if (!large) await promises.rm(temporary, { force: true });
      }
    }
  });
  const results = await Promise.allSettled(copyWorkers);
  const workerFailure = results.find(result => result.status === 'rejected');
  if (workerFailure || failures.length) {
    save(previous);
    throw workerFailure?.reason ?? failures[0];
  }
  if (identifyProject(source) !== id) throw Error('The registered project mount changed during synchronization');
  for (const name of fs.readdirSync(transfers)) {
    if (/^[a-f0-9]{64}$/.test(name)) fs.rmSync(path.join(transfers, name), { force: true });
  }
  for (const relative of removed) {
    const output = path.join(destination, relative);
    if (!fs.existsSync(output)) continue;
    ensureLocalDirectory(path.dirname(output));
    fs.rmSync(output);
  }
  return files;
}

function repairWorkspaceLinks(destination) {
  const packages = path.join(destination, 'packages');
  const workspaces = fs.readdirSync(packages, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(packages, entry.name));
  let repaired = 0;
  for (const workspace of [destination, ...workspaces]) {
    const scope = path.join(workspace, 'node_modules', '@aglit-ai');
    if (!fs.existsSync(scope)) continue;
    for (const entry of fs.readdirSync(scope, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = path.join(scope, entry.name);
      try {
        fs.realpathSync.native(link);
        continue;
      } catch (error) {
        if (!['UNKNOWN', 'ENOENT'].includes(error.code)) throw error;
      }
      const target = path.resolve(scope, fs.readlinkSync(link));
      if (!workspaces.includes(target) || fs.realpathSync.native(target).toLowerCase() !== target.toLowerCase()) continue;
      const manifest = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
      if (manifest.name !== '@aglit-ai/' + entry.name) continue;

      // pnpm can leave a readable relative reparse point that Windows cannot
      // follow. Reuse its intended workspace target via a local NTFS junction.
      const backup = link + '.pnpm-link-' + randomUUID();
      const staged = link + '.junction-' + randomUUID();
      fs.symlinkSync(target, staged, 'junction');
      try {
        fs.renameSync(link, backup);
        try { fs.renameSync(staged, link); }
        catch (error) { fs.renameSync(backup, link); throw error; }
        fs.unlinkSync(backup);
        repaired++;
      } finally {
        if (fs.lstatSync(staged, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(staged);
      }
    }
  }
  if (repaired) console.info('[dev] Repaired ' + repaired + ' Windows workspace links.');
}

async function launchProjectDevelopment(source, id, originalArguments) {
  // Keep the private Windows dependency graph and build state local. The only
  // source of the projection is the active, enrolled Staging project mount.
  const home = fs.realpathSync.native(homedir());
  // Windows keeps a drive mapping in use while it is a process's working directory.
  process.chdir(home);
  const root = path.join(home, 'aglit-ai-staging', 'folder-sync', id);
  const destination = path.join(root, 'source');
  ensureLocalDirectory(destination);
  const { DatabaseSync } = require('node:sqlite');
  const owner = new DatabaseSync(path.join(root, 'development-owner.sqlite'), { timeout: 0 });
  const receipt = path.join(root, 'development-source.json');
  const dependencies = path.join(root, 'development-dependencies');
  let child;
  let timer;
  let activeSync;
  const stop = () => {
    clearInterval(timer);
    if (child?.connected) child.send({ kind: 'aglit-development-stop-v1' });
  };
  try {
    try { owner.exec('BEGIN EXCLUSIVE'); }
    catch { throw Error('This registered project already has a Windows Dev owner'); }
    let previous = new Map();
    if (fs.existsSync(receipt)) {
      const rows = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      if (!Array.isArray(rows) || rows.some(row => !Array.isArray(row) || !validRelative(row[0]) || !/^\d+:\d+$/.test(row[1]))) {
        throw Error('Invalid Windows project source receipt');
      }
      previous = new Map(rows);
    }
    const save = files => {
      fs.writeFileSync(receipt + '.tmp', JSON.stringify([...files]));
      fs.renameSync(receipt + '.tmp', receipt);
    };
    const synchronize = async () => {
      previous = await syncProject(source, id, destination, previous, save);
      save(previous);
    };
    console.info('[dev] Reading the registered Staging project at ' + source);
    await synchronize();
    if (originalArguments.includes('--sync-only')) return 0;
    const lockfileHash = () => createHash('sha256').update(fs.readFileSync(path.join(destination, 'pnpm-lock.yaml'))).digest('hex');
    const hash = lockfileHash();
    const localVite = path.join(destination, 'node_modules', 'vite', 'package.json');
    if (!fs.existsSync(localVite) || !fs.existsSync(dependencies) || fs.readFileSync(dependencies, 'utf8') !== hash) {
      console.info('[dev] Installing locked Windows dependencies in the managed project build folder.');
      const installer = spawn('cmd.exe', ['/d', '/c', 'pnpm install --frozen-lockfile --prefer-offline'], {
        cwd: destination, stdio: 'inherit', windowsHide: true,
      });
      const status = await new Promise((resolve, reject) => { installer.once('error', reject); installer.once('exit', resolve); });
      if (status !== 0 || lockfileHash() !== hash || !fs.existsSync(localVite)) throw Error('Windows project dependency installation did not complete');
      fs.writeFileSync(dependencies, hash);
    }
    repairWorkspaceLinks(destination);
    const guestApplication = path.join(destination, 'packages/host-app/.dev/profiles-current/development-application-v1');
    const guestApplicationPrepared = () => ['current.json', 'baseline.json']
      .some(file => fs.existsSync(path.join(guestApplication, file)));
    if (!guestApplicationPrepared()) {
      console.info('[dev] Preparing the published Windows guest application for the registered project.');
      const preparation = spawn(process.execPath, [
        path.join(destination, 'scripts/dev/prepare-windows-npm-guest.cjs'), '--store', guestApplication,
      ], { cwd: destination, stdio: 'inherit', windowsHide: true });
      const status = await new Promise((resolve, reject) => {
        preparation.once('error', reject);
        preparation.once('exit', resolve);
      });
      if (status !== 0 || !guestApplicationPrepared()) throw Error('Windows development guest application preparation did not complete');
    }
    const args = originalArguments.map(argument => argument === '--preset=default' ? '--preset=lean' : argument);
    if (!args.some(argument => argument.startsWith('--preset='))) args.push('--preset=lean');
    child = spawn(process.execPath, [path.join(destination, 'scripts/dev/dev.js'), ...args], {
      cwd: destination, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    timer = setInterval(() => {
      if (activeSync) return;
      activeSync = synchronize().catch(error => console.error('[dev] Project synchronization paused: ' + error.message))
        .finally(() => { activeSync = undefined; });
    }, 30_000);
    return await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
  } finally {
    clearInterval(timer);
    await activeSync;
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    owner.close();
  }
}

module.exports = { identifyProject, launchProjectDevelopment };

