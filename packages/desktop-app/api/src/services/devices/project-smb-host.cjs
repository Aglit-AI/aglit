'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { ignored, projectSyncExcludes } = require('./folder-sync-policy.cjs');

async function readPolicy(root, name, cache) {
  const file = path.join(root, name);
  let stat;
  try { stat = await fs.lstat(file, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.size > 65536n) throw Error('Invalid project policy');
  const signature = [stat.dev, stat.ino, stat.ctimeNs].join(':');
  if (cache.get(name)?.signature === signature) return cache.get(name).text;
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.ctimeNs !== stat.ctimeNs)
      throw Error('Project policy changed during read');
    const bytes = Buffer.alloc(65537);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > 65536 || (await handle.stat({ bigint: true })).ctimeNs !== stat.ctimeNs)
      throw Error('Project policy changed during read');
    const text = bytes.subarray(0, used).toString('utf8');
    cache.set(name, { signature, text });
    return text;
  } finally { await handle.close(); }
}

async function assertProjectRoot(root) {
  try {
    if (root === '/' || !path.isAbsolute(root) || await fs.realpath(root) !== root || !(await fs.stat(root)).isDirectory())
      throw Error('Original project directory required');
  } catch (error) {
    // A folder can disappear after catalog discovery. Keep its private path out of tunnel logs.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      throw Error('Project source directory missing', { cause: error });
    throw error;
  }
}

// One process and one SMB identity per admitted project. The caller owns the
// session lifetime and supplies the local source from its project catalog.
async function serveProject({ binary, root, share, user, password, excludes, platform, port = 0, signal }) {
  if (process.platform !== 'darwin' || !['darwin','linux','win32','ios','android'].includes(platform) ||
      !Array.isArray(excludes) || excludes.some(rule => typeof rule !== 'string') ||
      !Number.isInteger(port) || (port !== 0 && port < 1024) || port > 65535 ||
      !/^[a-z0-9-]{1,80}$/.test(share) || !/^[a-z0-9-]{1,64}$/.test(user) ||
      typeof password !== 'string' || password.length < 32) throw Error('Invalid project share configuration');
  await assertProjectRoot(root);
  signal?.throwIfAborted();
  const child = spawn(binary, [], { stdio: ['pipe','pipe','inherit'] });
  // Revoking the session ends the share even while it is still starting.
  signal?.addEventListener('abort', () => child.kill(), { once: true });
  const closed = once(child, 'close');
  const cache = new Map();
  let previous, patterns;
  child.stdin.on('error', () => child.kill());
  child.stdin.write(JSON.stringify({ root, share, user, password, port }) + '\n');
  const lines = readline.createInterface({ input: child.stdout });
  const messages = lines[Symbol.asyncIterator]();
  const timeout = setTimeout(() => child.kill(), 10000);
  let ready;
  try {
    const first = await Promise.race([messages.next(), closed.then(() => { throw Error('Project share exited before listening'); })]);
    if (first.done) throw Error('Project share closed before listening');
    ready = JSON.parse(first.value);
    if (!Number.isInteger(ready.port) || ready.port < 1024 || ready.port > 65535 || port && ready.port !== port)
      throw Error('Invalid project share listener');
  } catch (error) { child.kill(); throw error; }
  finally { clearTimeout(timeout); }
  const service = (async () => {
    for await (const line of messages) {
      const names = JSON.parse(line);
      if (!Array.isArray(names) || names.length > 512) throw Error('Invalid project policy query');
      let allowed;
      try {
        const [ignore, config] = await Promise.all(['.aglitignore','.aglit-config'].map(name => readPolicy(root, name, cache)));
        if (!previous || ignore !== previous.ignore || config !== previous.config) {
          patterns = [...excludes, ...(ignore ?? '').split(/\r?\n/), ...(config === null ? [] : projectSyncExcludes(JSON.parse(config), platform))];
          previous = { ignore, config };
        }
        allowed = names.map(name => typeof name === 'string' && !ignored(name, patterns));
      } catch { allowed = names.map(() => false); }
      child.stdin.write(JSON.stringify(allowed) + '\n');
    }
  })();
  service.catch(() => child.kill());
  return { port: ready.port, closed, close: () => { child.kill(); return closed; } };
}
module.exports = { serveProject, assertProjectRoot };
