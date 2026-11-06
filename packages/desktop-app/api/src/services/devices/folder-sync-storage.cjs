'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const folderSyncRoot = (home = os.homedir()) => path.join(home, 'aglit-ai', 'folder-sync');
const legacyFolderSyncRoot = (home = os.homedir()) => path.join(home, '.aglit-ai', 'folder-sync');
const markerKind = 'aglit-folder-sync-moved-v1';
async function stat(file) {
  try { return await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function ownedDirectory(file) {
  const value = await fs.lstat(file);
  if (!value.isDirectory() || value.isSymbolicLink() || await fs.realpath(file) !== path.resolve(file) ||
      process.getuid && value.uid !== process.getuid()) throw Error('Original owned sync directory required');
}
async function movedMarker(file, root) {
  const value = await stat(file);
  if (!value || !value.isFile() || value.isSymbolicLink() || value.nlink !== 1 || value.size > 4096 ||
      process.getuid && value.uid !== process.getuid()) return false;
  let marker;
  try { marker = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return false; }
  return marker.kind === markerKind && marker.target === root && Object.keys(marker).sort().join(',') === 'kind,target';
}
async function migrationComplete(legacy, root) {
  if (!await movedMarker(legacy, root)) return false;
  await ownedDirectory(root); return true;
}
// One atomic move retains documents, blocks, recovery and profile bindings.
// A small file at the old directory name makes older runtimes fail closed
// instead of silently recreating an independent hidden sync tree.
async function migrateFolderSyncStorage(root, legacy) {
  root = path.resolve(root); legacy = path.resolve(legacy);
  if (root === legacy) throw Error('Distinct sync migration paths required');
  const before = await stat(legacy);
  if (!before) return;
  if (await migrationComplete(legacy, root)) return;
  try { await ownedDirectory(legacy); }
  catch (error) { if (await migrationComplete(legacy, root)) return; throw error; }
  if (await stat(root)) {
    if (await migrationComplete(legacy, root)) return;
    throw Error('Both sync directories exist; preserve both and reconcile before migration');
  }
  await fs.mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
  await ownedDirectory(path.dirname(root));
  try { await fs.rename(legacy, root); }
  catch (error) {
    if (await migrationComplete(legacy, root)) return;
    throw error;
  }
  try {
    await fs.writeFile(legacy, JSON.stringify({ kind: markerKind, target: root }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (await migrationComplete(legacy, root)) return;
    // Never combine or remove a directory recreated by another process.
    if (!await stat(legacy)) await fs.rename(root, legacy);
    throw error;
  }
  await ownedDirectory(root);
}
module.exports = { folderSyncRoot, legacyFolderSyncRoot, migrateFolderSyncStorage };
