const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Windows .cmd launchers cannot be passed to execFileSync/spawnSync directly.
// Run their known Node CLI entrypoints with argument arrays, without a shell.
function nativePackageManager(name, {
  platform = process.platform,
  nodeExecutable = process.execPath,
  env = process.env,
  exists = fs.existsSync,
  findShims = () => execFileSync('where.exe', [`${name}.cmd`], { encoding: 'utf8', env, windowsHide: true }).trim().split(/\r?\n/),
} = {}) {
  if (!['npm', 'pnpm'].includes(name)) throw new Error(`Unsupported package manager: ${name}`);
  if (platform !== 'win32') {
    // GUI-launched pipelines inherit a minimal PATH that can select Homebrew's
    // obsolete pnpm. Reuse the user's normal pnpm installation first.
    const home = env.HOME || require('node:os').homedir();
    const candidates = name === 'pnpm' ? [
      ...(env.PNPM_HOME ? [path.join(env.PNPM_HOME, 'pnpm')] : []),
      path.join(home, '.local', 'bin', 'pnpm'),
    ] : [];
    return { executable: candidates.find(exists) || name, args: [] };
  }
  const directories = [path.win32.dirname(nodeExecutable)];
  try { directories.push(...findShims().map(shim => path.win32.dirname(shim))); } catch {}
  const relative = name === 'npm'
    ? ['node_modules/npm/bin/npm-cli.js']
    : ['node_modules/pnpm/bin/pnpm.cjs', 'node_modules/pnpm/bin/pnpm.mjs', 'node_modules/corepack/dist/pnpm.js'];
  const candidates = directories.flatMap(directory => relative.map(entry => path.win32.join(directory, entry)));
  const inherited = env.npm_execpath;
  if (inherited && relative.some(entry => inherited.replace(/\\/g, '/').endsWith(entry))) candidates.unshift(inherited);
  const cli = candidates.find(exists);
  if (!cli) throw new Error(`Cannot locate the Windows ${name} Node CLI entrypoint`);
  return { executable: nodeExecutable, args: [cli] };
}
module.exports = { nativePackageManager };
