'use strict';

// Compare the files a replacement SMB view must expose before retiring a replica.
// Run once on each host. Keep manifests private: they contain project filenames.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { ignored, projectSyncExcludes } = require(path.join(process.cwd(),
  'packages/desktop-app/api/src/services/devices/folder-sync-policy.cjs'));

async function inventory(rootPath, configPath) {
  const root = await fs.realpath(rootPath);
  const { folder } = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const excludes = [...folder.excludes];
  for (const policy of ['.aglitignore', '.aglit-config']) {
    let handle;
    try {
      handle = await fs.open(path.join(root, policy), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 65536) throw Error('Invalid project policy: ' + policy);
      const source = await handle.readFile('utf8');
      excludes.push(...(policy === '.aglitignore' ? source.split(/\r?\n/) : projectSyncExcludes(JSON.parse(source))));
    } finally { await handle.close(); }
  }
  const files = Object.create(null);
  async function visit(directory) {
    for (const entry of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      const relative = path.posix.join(directory, entry.name);
      if (ignored(relative + (entry.isDirectory() ? '/' : ''), excludes)) continue;
      if (entry.isDirectory()) { await visit(relative); continue; }
      const name = path.join(root, relative);
      if (entry.isSymbolicLink()) { files[relative] = { link: await fs.readlink(name) }; continue; }
      if (!entry.isFile()) throw Error('Unsupported project entry: ' + relative);
      const handle = await fs.open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile()) throw Error('Changed file type: ' + relative);
        const hash = createHash('sha256');
        for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
        const after = await fs.lstat(name, { bigint: true });
        if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs)
          throw Error('File changed during inventory: ' + relative);
        files[relative] = { digest: hash.digest('hex'), executable: Boolean(before.mode & 0o111n) };
      } finally { await handle.close(); }
    }
  }
  await visit('');
  return { group: folder.account_group_id, files };
}

async function main() {
  const [operation, left, right] = process.argv.slice(2);
  if (!left || !right || process.argv.length !== 5) throw Error('Use scan PROJECT RECORD or compare SOURCE_MANIFEST REPLICA_MANIFEST');
  if (operation === 'scan') return console.log(JSON.stringify(await inventory(left, right)));
  if (operation !== 'compare') throw Error('Unknown operation');
  const [source, replica] = await Promise.all([left, right].map(async file => JSON.parse(await fs.readFile(file, 'utf8'))));
  if (!source.group || source.group !== replica.group) throw Error('Project group mismatch');
  const differs = (name) => JSON.stringify(source.files[name]) !== JSON.stringify(replica.files[name]);
  const sourceOnly = Object.keys(source.files).filter(name => !Object.hasOwn(replica.files, name));
  const replicaOnly = Object.keys(replica.files).filter(name => !Object.hasOwn(source.files, name));
  const changed = Object.keys(replica.files).filter(name => Object.hasOwn(source.files, name) && differs(name));
  console.log(JSON.stringify({ sourceOnly, replicaOnly, changed }));
  if (sourceOnly.length || replicaOnly.length || changed.length) process.exitCode = 2;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
