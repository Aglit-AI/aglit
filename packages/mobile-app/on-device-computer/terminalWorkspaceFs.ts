import { InMemoryFs, type BufferEncoding, type CpOptions, type FileContent, type FsStat, type IFileSystem, type MkdirOptions, type RmOptions } from 'just-bash/browser';
import { resolveWorkspacePath, type ComputerWorkspace } from './workspace';
type ReadFileOptions = {encoding?: BufferEncoding | null};
type WriteFileOptions = {encoding?: BufferEncoding};

export type TerminalDriveWorkspace = ComputerWorkspace & {
  stat?(path: string): Promise<{ kind: 'file' | 'directory'; size: number; modified: number } | null>;
  rename?(source: string, target: string): Promise<void>;
  canRemoveProject?(path: string): Promise<boolean>;
};

/** A live, bounded mount. The shell never persists a snapshot of synchronized files. */
export class TerminalWorkspaceFs implements IFileSystem {
  private operations = 0;
  private transferred = 0;
  private known = new Set(['/']);
  constructor(private readonly workspace: TerminalDriveWorkspace, private readonly root: string,
    private readonly signal?: AbortSignal, private readonly changed: () => void = () => {}) {}
  private check(size = 0) {
    if (this.signal?.aborted) throw Error('Stopped');
    if (++this.operations > 10000 || (this.transferred += size) > 64 * 1024 * 1024) throw Error('Shell filesystem limit exceeded');
  }
  private local(value: string) {
    this.check();
    const path = resolveWorkspacePath(value, '/');
    if (!value.startsWith('/') || path !== value || value.length > 1024) throw Error('Invalid mounted path');
    this.known.add(path); return path;
  }
  private path(value: string) { const path = this.local(value); return this.root + (path === '/' ? '' : path); }
  async readFile(value: string, options?: ReadFileOptions | BufferEncoding) {
    const bytes = await this.readFileBuffer(value);
    return new InMemoryFs({'/value':bytes}).readFile('/value',options);
  }
  async readFileBuffer(value: string) {
    const path = this.path(value);
    const bytes = this.workspace.readBytes ? await this.workspace.readBytes(path) : new TextEncoder().encode(await this.workspace.read(path));
    if (bytes.byteLength > 16*1024*1024) throw Error('Shell file reads are limited to 16MiB');
    this.check(bytes.byteLength); return bytes;
  }
  private async contentBytes(content: FileContent, options?: WriteFileOptions | BufferEncoding) {
    const codec = new InMemoryFs({}, {maxTotalBytes:16*1024*1024});
    await codec.writeFile('/value',content,options); return codec.readFileBuffer('/value');
  }
  private async writeBytes(value: string, bytes: Uint8Array, expected?: Uint8Array | null) {
    if (bytes.byteLength > 16*1024*1024) throw Error('Shell file writes are limited to 16MiB');
    this.check(bytes.byteLength);
    const path = this.path(value);
    if (this.workspace.writeBytes) await this.workspace.writeBytes(path,bytes,expected);
    else {
      const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if (text.includes('\0') || text.length > 262144) throw Error('This older workspace supports small text files only');
      const previous = expected instanceof Uint8Array ? new TextDecoder('utf-8',{fatal:true}).decode(expected) : undefined;
      if (expected === null && await this.exists(value)) throw Error('EEXIST: destination already exists');
      await this.workspace.write(path,text,previous);
    }
    this.check(); this.changed();
  }
  async writeFile(value: string, content: FileContent, options?: WriteFileOptions | BufferEncoding) {
    await this.writeBytes(value,await this.contentBytes(content,options));
  }
  async appendFile(value: string, content: FileContent, options?: WriteFileOptions | BufferEncoding) {
    const existed = await this.exists(value), previous = existed ? await this.readFileBuffer(value) : new Uint8Array();
    const appended = await this.contentBytes(content,options);
    if (previous.byteLength+appended.byteLength > 16*1024*1024) throw Error('Shell file writes are limited to 16MiB');
    const combined = new Uint8Array(previous.byteLength+appended.byteLength); combined.set(previous); combined.set(appended,previous.byteLength);
    await this.writeBytes(value,combined,existed?previous:null);
  }
  async stat(value: string): Promise<FsStat> {
    const local = this.local(value), path = this.path(value);
    if (local === '/') return { isFile: false, isDirectory: true, isSymbolicLink: false, mode: 0o755, size: 0, mtime: new Date(0) };
    let entry: {kind: 'file' | 'directory'; size: number; modified: number} | null;
    if (this.workspace.stat) entry = await this.workspace.stat(path);
    else {
      const parent = local.slice(0, local.lastIndexOf('/')) || '/';
      const found = (await this.workspace.list(this.path(parent))).find(item => item.path === path);
      entry = found ? {kind: found.kind, size: found.kind === 'file' ? new TextEncoder().encode(await this.workspace.read(path)).length : 0, modified: 0} : null;
    }
    this.check();
    if (!entry) throw Error('ENOENT: mounted file does not exist');
    return {isFile: entry.kind === 'file', isDirectory: entry.kind === 'directory', isSymbolicLink: false,
      mode: entry.kind === 'directory' ? 0o755 : 0o644, size: entry.size, mtime: new Date(entry.modified)};
  }
  lstat(value: string) { return this.stat(value); }
  async exists(value: string) { try { await this.stat(value); return true; } catch (error) { if (error instanceof Error && error.message.startsWith('ENOENT:')) return false; throw error; } }
  async readdir(value: string) {
    const local = this.local(value), path = this.path(value), entries = await this.workspace.list(path); this.check();
    if (entries.length > 1000) throw Error('Shell directory limit exceeded');
    return entries.map(entry => {
      if (!entry.name || entry.name.includes('/') || entry.name === '.' || entry.name === '..' || entry.path !== path + '/' + entry.name) throw Error('Invalid mounted directory entry');
      this.known.add((local === '/' ? '' : local) + '/' + entry.name); return entry.name;
    });
  }
  async mkdir(value: string, options?: MkdirOptions) {
    const local = this.local(value); if (local === '/') { if (options?.recursive) return; throw Error('EEXIST: drive already exists'); }
    if (options?.recursive) {
      let part = ''; for (const name of local.slice(1).split('/')) { part += '/' + name; if (await this.exists(part)) { if (!(await this.stat(part)).isDirectory) throw Error('ENOTDIR: parent is a file'); } else { await this.workspace.mkdir(this.path(part)); this.changed(); } }
    } else { await this.workspace.mkdir(this.path(local)); this.changed(); }
    this.check();
  }
  async rm(value: string, options?: RmOptions) {
    const local = this.local(value); if (local === '/') throw Error('EPERM: cannot remove the drive');
    if (!(await this.exists(local))) { if (options?.force) return; throw Error('ENOENT: mounted file does not exist'); }
    if (!local.slice(1).includes('/') && !(await this.workspace.canRemoveProject?.(this.path(local)))) throw Error('Remove shared projects through project settings');
    if ((await this.stat(local)).isDirectory && options?.recursive) for (const name of await this.readdir(local)) await this.rm(local + '/' + name, options);
    await this.workspace.remove(this.path(local)); this.known.delete(local); this.changed(); this.check();
  }
  async cp(source: string, target: string, options?: CpOptions) {
    source = this.local(source); target = this.local(target);
    if (target === source || target.startsWith(source + '/')) throw Error('EINVAL: cannot copy a folder into itself');
    const from = await this.stat(source);
    if (from.isDirectory) {
      if (!options?.recursive) throw Error('EISDIR: recursive copy required');
      if (!(await this.exists(target))) await this.mkdir(target);
      for (const name of await this.readdir(source)) await this.cp(source + '/' + name, target + '/' + name, options);
    } else await this.writeFile(target, await this.readFileBuffer(source));
  }
  async mv(source: string, target: string) {
    if (!this.workspace.rename) throw Error('Use rename_project to rename a shared project');
    await this.workspace.rename(this.path(source), this.path(target)); this.check(); this.changed();
  }
  resolvePath(base: string, value: string) { return resolveWorkspacePath(value, base); }
  getAllPaths() { return [...this.known]; }
  async chmod(value: string, _mode: number) { await this.stat(value); }
  async utimes(value: string, _atime: Date, _mtime: Date) { await this.stat(value); }
  async realpath(value: string) { await this.stat(value); return this.local(value); }
  async symlink(_target: string, _path: string): Promise<void> { throw Error('EPERM: symbolic links are unavailable in the mobile drive'); }
  async link(_target: string, _path: string): Promise<void> { throw Error('EPERM: hard links are unavailable in the mobile drive'); }
  async readlink(_path: string): Promise<string> { throw Error('EINVAL: symbolic links are unavailable in the mobile drive'); }
}
