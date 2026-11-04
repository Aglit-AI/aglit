import { createHash } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** Complete upload payload identity, including lazy chunks, headers and routing
 * files. The smaller entry-content publication check is not an artifact hash. */
export function snapshotWebArtifact(directory) {
  if (resolve(directory) !== directory || realpathSync(directory) !== directory) throw Error('Canonical Web artifact directory required.');
  const files = []; let total = 0;
  function visit(relative) {
    const parent = join(directory, relative);
    const parentStat = lstatSync(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw Error('Web artifact directory link rejected.');
    for (const name of readdirSync(parent).sort()) {
      if (!/^[A-Za-z0-9_.@-]+$/.test(name)) throw Error('Unsupported Web artifact filename.');
      const pathname = relative ? relative + '/' + name : name;
      const file = join(directory, pathname), before = lstatSync(file);
      if (before.isDirectory() && !before.isSymbolicLink()) { visit(pathname); continue; }
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32 * 1024 * 1024) throw Error('Bounded regular Web artifact files required.');
      total += before.size;
      if (total > 512 * 1024 * 1024 || files.length >= 4096) throw Error('Web artifact exceeds its upload budget.');
      const bytes = readFileSync(file), after = lstatSync(file);
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) throw Error('Web artifact changed during capture.');
      files.push({ pathname, size: bytes.length, sha256: sha(bytes) });
    }
  }
  visit('');
  if (!files.some(file => file.pathname === 'index.html') || !files.some(file => file.pathname === 'release.json')) throw Error('Built Web entry and release identity required.');
  return { artifactSha256: sha(JSON.stringify(files)), files };
}

export function assertWebArtifact(directory, expected) {
  if (JSON.stringify(snapshotWebArtifact(directory)) !== JSON.stringify(expected)) throw Error('Retained candidate payload changed; preserve the original run.');
}

export function freezeWebArtifact(sourceDirectory, destination) {
  const before = snapshotWebArtifact(sourceDirectory);
  // Exclusive creation retains every prior attempt, including partial captures.
  // A caller must reconcile an interrupted capture rather than overwrite it.
  if (resolve(destination) !== destination || realpathSync(resolve(destination, '..')) !== resolve(destination, '..')) throw Error('Canonical candidate parent required.');
  mkdirSync(destination, { mode: 0o700 });
  for (const file of before.files) {
    const parts = file.pathname.split('/'); parts.pop();
    if (parts.length) mkdirSync(join(destination, ...parts), { recursive: true, mode: 0o700 });
    copyFileSync(join(sourceDirectory, file.pathname), join(destination, file.pathname), constants.COPYFILE_EXCL);
  }
  assertWebArtifact(sourceDirectory, before);
  assertWebArtifact(destination, before);
  return before;
}
