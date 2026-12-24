import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readlink, realpath, symlink, unlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { projectFolderName, readPrivateDriveRecord, writePrivateDriveRecord } from './aglit-project-drive.cjs';
import { hasHiddenProjectMarker, isHiddenProjectName } from '../chat/project-visibility';
import type { FolderSyncRecord } from './project-share-registry.cjs';
import { isProjectUnc } from './windows-project-transport';

const { drivePaths } = require('./folder-sync-storage.cjs') as {
  drivePaths(): { explorerRoot: string; environmentFolder: string; privateRoot: string };
};
const run = promisify(execFile);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const inspect = (file: string) => lstat(file, { bigint: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
});

async function original(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(dir, await realpath(dir)))
    throw Error('Original Windows project directory required');
}

// WSH creates a normal Explorer shortcut without elevation. A shortcut is
// never a working directory: in this mode callers keep the authenticated UNC.
async function shortcut(file: string, target: string, token: string) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$shell=New-Object -ComObject WScript.Shell",
    "$link=$shell.CreateShortcut($env:AGLIT_TEMP_LINK)",
    "$link.Description=$env:AGLIT_LINK_TOKEN",
    "$link.TargetPath=$env:AGLIT_LINK_TARGET",
    "try { $link.Save(); [IO.File]::Move($env:AGLIT_TEMP_LINK,$env:AGLIT_LINK_FILE) }",
    "finally { if ([IO.File]::Exists($env:AGLIT_TEMP_LINK)) { [IO.File]::Delete($env:AGLIT_TEMP_LINK) } }",
  ].join('\n');
  await run(path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 10000,
      env: { ...process.env, AGLIT_TEMP_LINK: path.join(path.dirname(file), '.' + token + '.lnk'),
        AGLIT_LINK_FILE: file, AGLIT_LINK_TOKEN: token, AGLIT_LINK_TARGET: target },
    });
}

type Receipt = { name: string; target: string; token: string; identity: string; shortcut: boolean; pid: number };
const identity = (info: { dev: bigint; ino: bigint; birthtimeNs: bigint; mtimeNs: bigint; size: bigint }) =>
  [info.dev, info.ino, info.birthtimeNs, info.mtimeNs, info.size].join(':');

export class WindowsProjectProjections {
  private readonly layout = drivePaths();
  private readonly root = path.join(this.layout.explorerRoot, this.layout.environmentFolder);
  private readonly receipts: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(profile: string) {
    this.receipts = path.join(this.layout.privateRoot, 'windows-links', hash(profile));
  }

  private serialize<T>(operation: () => Promise<T>) {
    const next = this.queue.catch(() => {}).then(async () => {
      for (const dir of [path.dirname(this.layout.explorerRoot), this.layout.explorerRoot, this.root,
        this.layout.privateRoot, path.dirname(this.receipts), this.receipts]) await original(dir);
      return operation();
    });
    this.queue = next;
    return next;
  }
  private async remove(file: string, token?: string) {
    const saved = await readPrivateDriveRecord(file) as Receipt | null;
    if (!saved || (token && token !== saved.token)) return;
    if (!saved.name || projectFolderName(saved.name) !== saved.name || !Number.isSafeInteger(saved.pid) || saved.pid < 1)
      throw Error('Invalid Windows projection receipt');
    if (saved.pid !== process.pid) {
      try { process.kill(saved.pid, 0); throw Error('Project link in use'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
    const link = path.join(this.root, saved.name + (saved.shortcut ? '.lnk' : ''));
    const info = await inspect(link);
    if (info && info.nlink === 1n && identity(info) === saved.identity &&
        (saved.shortcut ? info.isFile() && !info.isSymbolicLink() :
          info.isSymbolicLink() && !path.relative(await readlink(link), saved.target))) {
      await unlink(link);
    }
    await unlink(file);
    return saved.name;
  }
  // Clean only this profile's recorded links, including interrupted sessions.
  prune(keep: Set<string>) {
    return this.serialize(async () => {
      for (const name of await readdir(this.receipts)) {
        if (/^[a-f0-9]{64}\.json$/.test(name) && !keep.has(name.slice(0,64)))
          await this.remove(path.join(this.receipts,name)).catch(() => undefined);
      }
    });
  }

  show(record: FolderSyncRecord, key: string, target: string) {
    return this.serialize(async () => {
      const receipt = path.join(this.receipts, key + '.json');
      const previous = await this.remove(receipt);
      const remote = record.folder.role === 'follow';
      if (remote && !isProjectUnc(target, record.folder.account_group_id!)) throw Error('Unexpected project share');
      const name = projectFolderName(record.folder.name);
      if (!remote && (path.relative(target,await realpath(target)) ||
          !path.relative(path.parse(target).root,target) || !(await lstat(target)).isDirectory())) return;
      if (isHiddenProjectName(record.folder.name) || isHiddenProjectName(name) ||
          /^(?:provider accounts\b|.*\bcredentials\b)/i.test(name) ||
          (!remote && isHiddenProjectName(path.basename(target))) || await hasHiddenProjectMarker(target)) return;
      const token = randomUUID();
      const alternate = name.slice(0,75) + ' (' + key.slice(0,12) + ')';
      for (const candidate of new Set([previous === alternate ? alternate : name, alternate])) {
        const link = path.join(this.root, candidate);
        if (await inspect(link) || await inspect(link + '.lnk')) continue;
        let fallback = false;
        try { await symlink(target, link, remote ? 'dir' : 'junction'); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') continue;
          if (code !== 'EACCES' && code !== 'EPERM') throw error;
          await shortcut(link + '.lnk', target, token);
          fallback = true;
        }
        const file = link + (fallback ? '.lnk' : '');
        const info = await lstat(file, { bigint: true });
        if (fallback ? !info.isFile() : !info.isSymbolicLink() || path.relative(await readlink(file),target))
          throw Error('Project link changed');
        try {
          await writePrivateDriveRecord(receipt, { name: candidate, target, token, identity: identity(info),
            shortcut: fallback, pid: process.pid });
        } catch (error) {
          const current = await inspect(file);
          if (current && identity(current) === identity(info)) await unlink(file);
          throw error;
        }
        return { directory: fallback ? target : link, close: () => this.serialize(() => this.remove(receipt,token)) };
      }
      throw Error('Project display names occupied');
    });
  }
}
