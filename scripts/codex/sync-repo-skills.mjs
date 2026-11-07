import { lstat, stat, mkdir, readdir, readlink, realpath, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo-scoped discovery is the default. An explicit target also supports personal catalogs.
const repoRoot = await realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--target')) {
  throw new Error('Usage: node scripts/codex/sync-repo-skills.mjs [--target <skills-directory>]');
}
const requestedTarget = args.length ? path.resolve(args[1]) : path.join(repoRoot, '.agents/skills');
const source = path.join(repoRoot, 'skills');
await mkdir(requestedTarget, { recursive: true });
// Normalize macOS /var and /private/var aliases before computing relative links.
const target = await realpath(requestedTarget);
let linked = 0;
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
  const skill = path.join(source, entry.name);
  if (entry.isSymbolicLink() && !(await stat(skill)).isDirectory()) continue;
  try {
    await lstat(path.join(skill, 'SKILL.md'));
  } catch {
    continue;
  }
  const destination = path.join(target, entry.name);
  try {
    const existing = await lstat(destination);
    // Migrate only links to this checkout's former canonical directory.
    if (existing.isSymbolicLink() &&
        path.resolve(target, await readlink(destination)) === path.join(repoRoot, 'codex-skills', entry.name)) {
      await unlink(destination);
      await symlink(path.relative(target, skill), destination, 'dir');
    }
    if ((await realpath(destination)) !== (await realpath(skill))) {
      throw new Error('Refusing to replace an existing skill: ' + destination);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Relative links survive moving/cloning the checkout.
    await symlink(path.relative(target, skill), destination, 'dir');
  }
  linked++;
}
console.log('Linked ' + linked + ' repo skills into ' + target);
