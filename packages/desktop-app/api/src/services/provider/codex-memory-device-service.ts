import { acquireCodexMemorySnapshotRoots } from './codex-memory-snapshot-service';
import { authorizedGlobalCodexMemoryRoot } from './codex-global-memory-sharing';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { currentModelOwner } from './user-model-connections';
import { admitNativeSessionHistory } from './codex-session-history';
import { resolveCodexMemoryHarness, readCodexMemoryValidationHarness } from './codex-memory-harness';
import { validateCodexMemorySearchQuery, validateCodexMemoryReadQuery,
  type CodexMemorySearchMatch } from './codex-federated-memories';

interface Root { prefix: string; path: string; assertCurrent(): Promise<void>;
  projectPath?(relative:string):string|null; restorePath?(relative:string):string|null }
function originalDirectory(directory: string): boolean {
  try {
    const stat = fs.lstatSync(directory);
    const actual = fs.realpathSync(directory);
    const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
    return stat.isDirectory() && !stat.isSymbolicLink() && normalize(actual) === normalize(path.resolve(directory));
  } catch { return false; }
}
async function roots(storage: FileStorageManager, assertAccount: () => Promise<void>, signal: AbortSignal) {
  const found: Root[] = [];
  let truncated = false;
  const append = (home: string, prefix: string, assertCurrent: () => Promise<void>) => {
    if (!originalDirectory(home)) return;
    for (const version of ['memories', 'memories_v2']) {
      const directory = path.join(home, version);
      if (originalDirectory(directory)) found.push({ prefix: prefix + '/' + version, path: directory, assertCurrent });
    }
  };
  // The original OS user's Codex CLI store is included explicitly. There is no
  // caller-controlled home selector, SQLite access, or imported auth/config.
  const global = await authorizedGlobalCodexMemoryRoot(storage);
  if (global) append(global.path, 'global', async () => { await assertAccount(); await global.assertCurrent(); });
  const replicas=await acquireCodexMemorySnapshotRoots(storage,signal);
  found.push(...replicas.roots);truncated ||= replicas.truncated;
  try {
  const employees = await container.resolve(EmployeeManagementService).getAllAgents(true);
  for (const employee of employees.slice(0, 64)) {
    if (signal.aborted || found.length >= 64) { truncated = true; break; }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(employee.id)) continue;
    const directory = storage.getFullFilePath(['agents', employee.id, 'sessions'], { ensureParent: false });
    if (!originalDirectory(directory)) continue;
    const sessions = (await fs.promises.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    if (sessions.length > 512) { truncated = true; continue; }
    for (const session of sessions) {
      if (signal.aborted || found.length >= 64) { truncated = true; break; }
      if (!session.isDirectory() || session.isSymbolicLink() || !/^[A-Za-z0-9_-]{1,128}$/.test(session.name)) continue;
      const home = path.join(directory, session.name, '.codex-home', '.codex');
      if (!originalDirectory(home)) continue;
      try {
        const scope = await admitNativeSessionHistory(storage, employee.id, session.name);
        await scope.assertCurrent();
        if (scope.originalCodexHome !== home) { truncated = true; continue; }
        append(home, 'agents/' + employee.id + '/' + session.name, async () => {
          await assertAccount();
          await scope.assertCurrent();
        });
      } catch { truncated = true; }
    }
  }
  if (employees.length > 64) truncated = true;
  await assertAccount();
  return { roots: found.slice(0, 64), truncated,release:replicas.release };
  } catch(error) {await replicas.release();throw error;}
}
function retrieve(reader: string, root: string, operation: string, query: unknown, signal: AbortSignal): Promise<any> {
  const input = JSON.stringify({ version: 1, operation, query });
  if (Buffer.byteLength(input) > 65536) return Promise.reject(Error('Native memory query exceeds its budget'));
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(Error('Native memory request cancelled')); return; }
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn(reader, ['--root', root], { shell: false, windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let length = 0;
    let settled = false;
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (error) { child.kill(); reject(error); } else resolve(result);
    };
    const cancel = () => finish(Error('Native memory request cancelled'));
    const timer = setTimeout(() => finish(Error('Native memory reader timed out')), 1500);
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', () => finish(Error('Native memory reader unavailable')));
    child.stdin.on('error', () => finish(Error('Native memory reader unavailable')));
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > 512 * 1024) { finish(Error('Native memory response exceeds its budget')); return; }
      chunks.push(chunk);
    });
    child.on('close', code => {
      if (code !== 0) { finish(Error('Native memory reader failed')); return; }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (value.version !== 1 || value.error || !value.result || typeof value.result !== 'object')
          throw Error('Invalid native memory response');
        finish(undefined, value.result);
      } catch { finish(Error('Invalid native memory response')); }
    });
    child.stdin.end(input);
  });
}

/** Private same-account receiver. Its transport must perform ordinary enrollment authorization. */
export async function dispatchCodexMemoryDeviceRequest(
  storage: FileStorageManager, body: unknown, parentSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Invalid native memory request');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(key => !['version', 'operation', 'query'].includes(key)) || input.version !== 1 ||
      !['search', 'read'].includes(String(input.operation))) throw Error('Unsupported native memory request');
  const query = input.operation === 'search' ? validateCodexMemorySearchQuery(input.query) : validateCodexMemoryReadQuery(input.query, false);
  const owner = await currentModelOwner(storage);
  const abort = new AbortController();
  const cancel = () => abort.abort();
  parentSignal?.addEventListener('abort', cancel, { once: true });
  if (parentSignal?.aborted) abort.abort();
  const timer = setTimeout(cancel, 2500);
  const assertAccount = async () => {
    const current = await currentModelOwner(storage);
    if (parentSignal?.aborted || current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId)
      throw Error('Native memory account changed');
  };
  let release: (()=>Promise<void>)|undefined;
  try {
    const harness = readCodexMemoryValidationHarness(storage.userDataPath, owner.ownerId, owner.sessionId ?? null)
      ?? resolveCodexMemoryHarness(storage.userDataPath);
    if (!harness) throw Error('Verified native Codex memory reader is not installed');
    const inventory = await roots(storage, assertAccount, abort.signal);
    release=inventory.release;
    if (input.operation === 'read') {
      const read = query as { path: string };
      const root = inventory.roots.find(root => read.path.startsWith(root.prefix + '/'));
      if (!root) throw Error('Original native memory document unavailable');
      const relative = read.path.slice(root.prefix.length + 1);
      const nativePath=root.projectPath?root.projectPath(relative):relative;
      if(nativePath===null)throw Error('Native memory document unavailable');
      await root.assertCurrent();
      const result = await retrieve(harness.reader, root.path, 'read', { ...query, path: nativePath }, abort.signal);
      await root.assertCurrent();
      if (result.path !== nativePath) throw Error('Native memory document changed');
      return { ...result, path: read.path };
    }
    const search = query as import('./codex-federated-memories').CodexMemorySearchQuery;
    const qualified = search.path === 'global' || search.path === 'agents' || search.path === 'replicas' ||
      search.path?.startsWith('global/') || search.path?.startsWith('agents/') || search.path?.startsWith('replicas/');
    const selectedRoots = inventory.roots.flatMap<{root:Root;query:typeof search}>(root => {
      if (!qualified || !search.path) {
        const relative=search.path&&root.projectPath?root.projectPath(search.path):search.path;
        // null is upstream's valid broad-search selector, not a rejected projection.
        return relative===null&&Boolean(search.path)?[]:[{root,query:{...search,path:relative}}];
      }
      if (search.path === root.prefix || root.prefix.startsWith(search.path + '/'))
        return [{ root, query: { ...search, path: null } }];
      if (search.path.startsWith(root.prefix + '/')) {
        const relative=search.path.slice(root.prefix.length+1);
        const projected=root.projectPath?root.projectPath(relative):relative;
        return projected===null?[]:[{root,query:{...search,path:projected}}];
      }
      return [];
    });
    const matches: CodexMemorySearchMatch[] = [];
    let cursor = 0;
    let truncated = inventory.truncated;
    let bytes = 0;
    await Promise.all(Array.from({ length: Math.min(4, selectedRoots.length) }, async () => {
      while (cursor < selectedRoots.length && !abort.signal.aborted) {
        const { root, query: rootQuery } = selectedRoots[cursor++];
        try {
          await root.assertCurrent();
          const result = await retrieve(harness.reader, root.path, 'search', rootQuery, abort.signal);
          await root.assertCurrent();
          if (!Array.isArray(result.matches)) { truncated = true; continue; }
          truncated ||= result.truncated === true || result.matches.length > 200;
          for (const match of result.matches.slice(0, 200) as CodexMemorySearchMatch[]) {
            if (!match || typeof match.path !== 'string' || typeof match.content !== 'string' ||
                match.content.length > 32768) { truncated = true; continue; }
            const logical=root.restorePath?root.restorePath(match.path):match.path;
            if(logical===null){truncated=true;continue;}
            const candidate = { ...match, path: root.prefix + '/' + logical };
            const encodedBytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
            if (bytes + encodedBytes > 192 * 1024) { truncated = true; continue; }
            bytes += encodedBytes;
            matches.push(candidate);
          }
        } catch { truncated = true; }
      }
    }));
    truncated ||= abort.signal.aborted || cursor < selectedRoots.length;
    await assertAccount();
    matches.sort((a, b) => b.matched_queries.length - a.matched_queries.length || a.path.localeCompare(b.path) ||
      a.match_line_number - b.match_line_number);
    const max = 'max_results' in query ? query.max_results ?? 200 : 200;
    truncated ||= matches.length > max;
    return { matches: matches.slice(0, max), truncated };
  } finally {
    await release?.();
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', cancel);
    abort.abort();
  }
}
