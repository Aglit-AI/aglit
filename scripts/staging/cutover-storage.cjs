'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {readCutoverJournal} = require('./cutover-journal.cjs');

const legacyStores = ['kv','r2','do'];
function originalDirectory(file,{privateRoot=false}={}) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  // Miniflare creates 0755 child directories. Both possible parents are 0700;
  // preserve those original child modes and reject group/other write permission.
  if (!stat.isDirectory() || stat.uid !== process.getuid() || fs.realpathSync(file) !== file || (stat.mode & (privateRoot ? 0o077 : 0o022))) {
    throw Error('Original protected Staging store directory required');
  }
  return stat;
}
function durableDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// Preserve the original SQLite stores outside the active server directory
// without copying or deleting them. Neither direction touches installation
// keys. The application and direct writers must already be stopped.
async function relocateLegacyStorage({state,binding,custody,assertWritersStopped,direction}) {
  const {owner,bindingSha256,candidateSourceSha,candidateArtifactSha256} = binding;
  const assertCustody = () => custody.assertInstaller(state,owner,bindingSha256,candidateSourceSha,candidateArtifactSha256);
  assertCustody();
  const journal = readCutoverJournal(state,binding);
  if (!['archive','restore'].includes(direction) || journal.phases.includes('commit-only-recovery') ||
      !journal.phases.includes('before-candidate-activation') || journal.phases.includes('original-restored')) {
    throw Error('Staging storage moves require an uncommitted candidate');
  }
  await assertWritersStopped();
  const server = path.join(state,'server');
  const backup = path.join(state,'legacy-storage-'+owner);
  const serverStat = originalDirectory(server,{privateRoot:true});
  if (!serverStat) throw Error('Original Staging server state missing');
  if (direction === 'archive' && !originalDirectory(backup,{privateRoot:true})) {
    // Staging may already have failed after a partial move. A new archive is
    // only eligible when we can see all original stores and no replacement.
    for (const name of legacyStores) if (!originalDirectory(path.join(server,name))) throw Error('Original Miniflare store is incomplete');
    fs.mkdirSync(backup,{mode:0o700});
    durableDirectory(state);
  }
  const backupStat = originalDirectory(backup,{privateRoot:true});
  if (direction === 'restore' && !backupStat) {
    for (const name of legacyStores) if (!originalDirectory(path.join(server,name))) throw Error('Original Miniflare store is incomplete');
    return;
  }
  if (!backupStat || backupStat.dev !== serverStat.dev) throw Error('Same-volume Staging store archive required');
  const allowed = new Set(legacyStores);
  if (fs.readdirSync(backup).some(name => !allowed.has(name))) throw Error('Unexpected Staging legacy archive member');
  // The candidate creates its own runner directory before it serves. Preserve
  // that directory for inspection before restoring a Miniflare-only layout.
  const orange = path.join(server,'open-orange');
  const failedOrange = path.join(state,'uncommitted-open-orange-'+owner);
  if (originalDirectory(orange,{privateRoot:true})) {
    if (direction !== 'restore' || originalDirectory(failedOrange,{privateRoot:true})) {
      throw Error('Ambiguous pre-commit OpenOrange runner directory');
    }
    assertCustody();
    await assertWritersStopped();
    fs.renameSync(orange,failedOrange);
    durableDirectory(server);
    durableDirectory(state);
  }
  const [from,to] = direction === 'archive' ? [server,backup] : [backup,server];
  // Validate the whole layout before a partial archive can be continued.
  for (const name of legacyStores) {
    const original = originalDirectory(path.join(server,name));
    const archived = originalDirectory(path.join(backup,name));
    if (Boolean(original) === Boolean(archived)) throw Error('Ambiguous Miniflare store ownership: '+name);
    if ((original || archived).dev !== serverStat.dev) throw Error('Same-volume Miniflare store required');
  }
  for (const name of legacyStores) {
    assertCustody();
    await assertWritersStopped();
    const source = path.join(from,name), destination = path.join(to,name);
    if (!originalDirectory(source)) continue; // A recoverable partial move landed this directory already.
    if (originalDirectory(destination)) throw Error('Original Miniflare destination appeared during relocation');
    fs.renameSync(source,destination);
    durableDirectory(from);
    durableDirectory(to);
  }
  return {backup};
}

module.exports = {relocateLegacyStorage};
