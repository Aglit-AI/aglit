import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, writeFile, link, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

export const worldGroup = 'd9ca8a34-7e7d-4d55-9dba-27757312df32';
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const visits = 'src/berkeley/visits/';
const visit = /^[A-Za-z0-9]{1,120}_\d{1,5}_\d{1,5}\.js$/;
const allowed = /^(?:src\/berkeley\/(?:visits\/[A-Za-z0-9][\w.-]*|visitIndex)\.js|skills\/(?:[A-Za-z0-9][\w.-]*\/)*[A-Za-z0-9][\w.-]*\.md|AGENTS\.md|CONTRACT\.md|package\.json|index\.html)$/;
const unpack = promisify(gunzip);
const limit = 16 * 1024 * 1024;
type State = { chunks: string[]; base: Record<string,string>; pending: Record<string,{ hash: string; id: string }>; conflicts: string[] };

async function directory(root: string, relative: string, create = false) {
  for (const part of relative.split('/').filter(Boolean)) {
    root = path.join(root, part);
    if (create) await mkdir(root, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(root)).isDirectory()) throw Error('Invalid project directory');
  }
  return root;
}
async function read(file: string, max = limit) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > max) throw Error('Invalid project data');
  return readFile(file);
}
async function optional(file: string) {
  return read(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}
async function atomic(file: string, value: string, createOnly = false) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
  if (!createOnly) return rename(tmp, file);
  try { await link(tmp, file); } finally { await unlink(tmp); }
}

export class OfflineWorld {
  private busy = new Set<string>();
  constructor(private profile: string) {}
  private root(key: string, create = false) {
    return directory(os.homedir(), '.aglit-ai/offline-projects/' + digest(this.profile) + '/' + key, create);
  }
  async ready(key: string) {
    const root = await this.root(key);
    await read(path.join(root, 'state.json'));
    return directory(root, 'files');
  }
  async refresh(key: string, mount: string, authorized: () => Promise<boolean>) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    try {
      if (!await authorized()) return;
      const remote = await directory(mount, 'tools/_local/offline-v1');
      const manifest = JSON.parse((await read(path.join(remote, 'revision'), 8192)).toString());
      if (manifest.group !== worldGroup || !Array.isArray(manifest.chunks) || manifest.chunks.length !== 64)
        throw Error('Invalid World manifest');
      const root = await this.root(key, true);
      const files = await directory(root, 'files', true);
      const statePath = path.join(root, 'state.json');
      const prior = await optional(statePath);
      const state: State = prior ? JSON.parse(prior.toString()) : { chunks: [], base: {}, pending: {}, conflicts: [] };
      const snapshot = new Map<string,string>();
      let size = 0;
      for (const [i,id] of manifest.chunks.entries()) {
        if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid chunk');
        const local = path.join(root, i + '.gz');
        const changed = state.chunks[i] !== id || !(await lstat(local).catch(() => null))?.isFile();
        const data = await read(changed ? path.join(remote, id + '.gz') : local);
        const raw = await unpack(data, { maxOutputLength: limit });
        if ((size += raw.length) > 96 * 1024 * 1024) throw Error('Snapshot too large');
        if (digest(raw) !== id) {
          await unlink(local).catch(() => {});
          throw Error('Corrupt chunk');
        }
        if (changed) {
          const tmp = local + '.' + randomUUID();
          await writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
          await rename(tmp,local);
        }
        for (const [name,text] of JSON.parse(raw.toString())) {
          if (typeof name !== 'string' || !allowed.test(name) || typeof text !== 'string' ||
              name.split('/').some(p => /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p) || p.endsWith('.')))
            throw Error('Invalid authoring path');
          snapshot.set(name,text);
        }
      }
      if (!snapshot.has('src/berkeley/visitIndex.js') || !await authorized()) return;
      const visitDir = await directory(files, visits, true);
      const names = new Set([...snapshot.keys(), ...Object.keys(state.base),
        ...(await readdir(visitDir)).filter(n => visit.test(n)).map(n => visits + n)]);
      state.conflicts = [];
      for (const name of names) {
        if (!allowed.test(name)) throw Error('Invalid saved path');
        const parent = path.posix.dirname(name);
        if (parent !== '.') await directory(files, parent, true);
        const file = path.join(files, name);
        const incoming = snapshot.get(name);
        const next = incoming === undefined ? undefined : digest(incoming);
        const current = await optional(file);
        const here = current && digest(current);
        if (!prior && current && here !== next) {
          state.conflicts.push(name);
          continue;
        }
        const sent = state.pending[name];
        if (sent && sent.hash !== next) {
          if (!/^[a-f0-9]{64}$/.test(sent.id)) throw Error('Invalid saved request');
          const receipt = await optional(path.join(await directory(remote, 'results'), sent.id + '.json'));
          const status = receipt && JSON.parse(receipt.toString()).status;
          if (status === 'invalid' || status === 'conflict') {
            if (status === 'invalid' && sent.hash !== here) delete state.pending[name];
            else { state.conflicts.push(name); continue; }
          } else if (sent.hash !== here) {
            const inbox = await directory(remote, 'inbox');
            if (await optional(path.join(inbox, sent.id + '.json'))) continue;
            delete state.pending[name];
          }
        }
        if (next && next === sent?.hash) {
          state.base[name] = next;
          delete state.pending[name];
        }
        if (here === next) {
          if (next) state.base[name] = next;
          else delete state.base[name];
          continue;
        }
        if (here === state.base[name] && incoming !== undefined && next && !state.pending[name]) {
          if (current) {
            const check = await read(file);
            if (digest(check) !== here) continue;
          }
          await atomic(file, incoming, !current);
          state.base[name] = next;
          continue;
        }
        // Never propagate deletions or replace divergent edits.
        const leaf = name.slice(visits.length);
        if (!current || next !== state.base[name] || !name.startsWith(visits) || !visit.test(leaf) ||
            current.length > 1048576 || !Buffer.from(current.toString()).equals(current)) {
          state.conflicts.push(name);
          continue;
        }
        if (state.pending[name] && state.pending[name].hash !== here) {
          state.conflicts.push(name);
          continue;
        }
        const body = JSON.stringify({ name: leaf, base: next ?? null, text: current.toString() });
        if (!await authorized()) return;
        const inbox = await directory(remote, 'inbox');
        const request = path.join(inbox, digest(body) + '.json');
        if (!await optional(request)) {
          state.pending[name] = { hash: here!, id: digest(body) };
          await atomic(statePath, JSON.stringify(state));
          await atomic(request, body);
        }
        state.pending[name] = { hash: here!, id: digest(body) };
      }
      state.chunks = manifest.chunks;
      if (state.conflicts.length) console.warn('[World offline] Preserved conflicts', state.conflicts);
      await atomic(statePath, JSON.stringify(state));
    } finally { this.busy.delete(key); }
  }
}
