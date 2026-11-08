export type WorkspaceNode = { kind: 'directory' } | { kind: 'file'; content: string };
export type WorkspaceSnapshot = Record<string, WorkspaceNode>;
export type WorkspaceEntry = { name: string; path: string; kind: 'directory' | 'file' };

export interface ComputerWorkspace {
  stat?(path: string): Promise<{kind: 'directory' | 'file'; size: number; modified: number} | null>;
  readBytes?(path: string): Promise<Uint8Array>;
  writeBytes?(path: string, content: Uint8Array, expectedContent?: Uint8Array | null): Promise<void>;
  list(path: string): WorkspaceEntry[] | Promise<WorkspaceEntry[]>;
  read(path: string): string | Promise<string>;
  write(path: string, content: string, expectedContent?: string): Promise<void>;
  edit(path: string, oldText: string, newText: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
}

const HOME = '/home/mobile';
const MAX_FILE = 262144;
const MAX_WORKSPACE = 2 * 1024 * 1024;

export function resolveWorkspacePath(path: string, cwd = HOME): string {
  if (typeof path !== 'string' || path.length > 512 || /[\u0000-\u001f\\]/.test(path)) {
    throw new Error('Invalid workspace path');
  }
  const expanded = path === '~' ? HOME : path.startsWith('~/') ? HOME + path.slice(1) : path;
  const parts: string[] = [];
  for (const part of (expanded.startsWith('/') ? expanded : `${cwd}/${expanded}`).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return '/' + parts.join('/');
}

function initialWorkspace(): WorkspaceSnapshot {
  return {
    '/': { kind: 'directory' }, '/home': { kind: 'directory' },
    [HOME]: { kind: 'directory' }, '/tmp': { kind: 'directory' },
    [`${HOME}/Documents`]: { kind: 'directory' },
    [`${HOME}/Downloads`]: { kind: 'directory' },
    [`${HOME}/README.md`]: { kind: 'file', content:
      '# Your pocket computer\n\nFiles stay on this device. Open Terminal and type help.\n' +
      'Try: mkdir project\nThen: echo "Hello from Aglit" > project/hello.txt\n' +
      'Sign in with ChatGPT in Settings, then use Chat or codex exec "your request".\n' +
      'This is a small Linux-like workspace, not a Linux VM. Native binaries and package managers are unavailable.\n' },
  };
}

function validateSnapshot(value: unknown): asserts value is WorkspaceSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workspace');
  const entries = Object.entries(value);
  if (entries.length > 500) throw new Error('Workspace has too many files');
  let size = 0;
  for (const [path, node] of entries) {
    if (resolveWorkspacePath(path) !== path || !path.startsWith('/') || !node || typeof node !== 'object') {
      throw new Error('Invalid saved workspace entry');
    }
    const record = node as Record<string, unknown>;
    if (record.kind === 'directory') {
      if (Object.keys(record).some(key => key !== 'kind')) throw new Error('Invalid directory');
    } else if (record.kind === 'file' && typeof record.content === 'string' &&
      record.content.length <= MAX_FILE && Object.keys(record).every(key => ['kind', 'content'].includes(key))) {
      size += record.content.length;
    } else throw new Error('Invalid saved file');
    if (path !== '/' && (value as WorkspaceSnapshot)[path.slice(0, path.lastIndexOf('/')) || '/']?.kind !== 'directory') {
      throw new Error('Missing parent directory');
    }
  }
  if ((value as WorkspaceSnapshot)['/']?.kind !== 'directory' ||
    (value as WorkspaceSnapshot)[HOME]?.kind !== 'directory' || size > MAX_WORKSPACE) {
    throw new Error('Invalid or oversized workspace');
  }
}

/** Virtual paths never become native filesystem paths. Persist whole snapshots atomically. */
export class MobileWorkspace {
  private nodes: WorkspaceSnapshot;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(saved: unknown, private readonly persist: (snapshot: WorkspaceSnapshot) => Promise<void>, private readonly changed: () => void = () => {}) {
    if (saved !== null) validateSnapshot(saved);
    this.nodes = saved === null ? initialWorkspace() : saved as WorkspaceSnapshot;
  }

  exportSnapshot(): WorkspaceSnapshot { return JSON.parse(JSON.stringify(this.nodes)) as WorkspaceSnapshot; }

  list(path: string): WorkspaceEntry[] {
    const resolved = resolveWorkspacePath(path);
    if (this.nodes[resolved]?.kind !== 'directory') throw new Error('Directory not found');
    const prefix = resolved === '/' ? '/' : resolved + '/';
    return Object.entries(this.nodes).filter(([name]) => name.startsWith(prefix) &&
      name !== resolved && !name.slice(prefix.length).includes('/'))
      .map(([name, node]) => ({ name: name.slice(prefix.length), path: name, kind: node.kind }))
      .sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
  }

  read(path: string): string {
    const node = this.nodes[resolveWorkspacePath(path)];
    if (!node || node.kind !== 'file') throw new Error('File not found');
    return node.content;
  }

  async write(path: string, content: string, expectedContent?: string): Promise<void> {
    if (content.length > MAX_FILE) throw new Error('Files are limited to 256K characters');
    await this.mutate(path, (nodes, resolved) => {
      if (expectedContent !== undefined && (nodes[resolved]?.kind !== 'file' || nodes[resolved].content !== expectedContent)) throw new Error('This file changed since you opened it. Reopen it before saving.');
      if (nodes[resolved]?.kind === 'directory') throw new Error('Path is a directory');
      nodes[resolved] = { kind: 'file', content };
    });
  }

  async mkdir(path: string): Promise<void> {
    await this.mutate(path, (nodes, resolved) => {
      if (nodes[resolved]) throw new Error('Path already exists');
      nodes[resolved] = { kind: 'directory' };
    });
  }

  async remove(path: string): Promise<void> {
    await this.mutate(path, (nodes, resolved) => {
      if (!nodes[resolved]) throw new Error('Path not found');
      if (Object.keys(nodes).some(name => name.startsWith(resolved + '/'))) throw new Error('Directory is not empty');
      delete nodes[resolved];
    });
  }

  /** Shell operations and editor saves share one serial, persisted transaction. */
  async transaction<T>(change: (nodes: WorkspaceSnapshot) => Promise<{ nodes: WorkspaceSnapshot; result: T }>): Promise<T> {
    const operation = this.pending.then(async () => {
      const { nodes, result } = await change(JSON.parse(JSON.stringify(this.nodes)) as WorkspaceSnapshot);
      validateSnapshot(nodes);
      await this.persist(nodes);
      this.nodes = nodes;
      this.changed();
      return result;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }

  async edit(path: string, oldText: string, newText: string) {
    if (!oldText) throw new Error('The text to replace must not be empty');
    await this.mutate(path, (nodes, resolved) => {
      const node = nodes[resolved];
      if (node?.kind !== 'file') throw new Error('File not found');
      const index = node.content.indexOf(oldText);
      if (index < 0 || node.content.indexOf(oldText, index + 1) >= 0) throw new Error('The text to replace must occur exactly once');
      nodes[resolved] = { kind: 'file', content: node.content.slice(0, index) + newText + node.content.slice(index + oldText.length) };
    });
  }

  private async mutate(path: string, change: (nodes: WorkspaceSnapshot, resolved: string) => void) {
    const resolved = resolveWorkspacePath(path);
    if (!(resolved.startsWith(HOME + '/') || resolved.startsWith('/tmp/'))) {
      throw new Error('Write inside /home/mobile or /tmp');
    }
    const operation = this.pending.then(async () => {
      const parent = resolved.slice(0, resolved.lastIndexOf('/')) || '/';
      if (this.nodes[parent]?.kind !== 'directory') throw new Error('Parent directory not found');
      const next = { ...this.nodes };
      change(next, resolved);
      validateSnapshot(next);
      await this.persist(next);
      this.nodes = next;
      this.changed();
    });
    this.pending = operation.catch(() => {});
    await operation;
  }
}
