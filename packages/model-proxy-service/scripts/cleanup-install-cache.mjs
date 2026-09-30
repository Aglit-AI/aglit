import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

function canonicalReference(path) {
  let ancestor = resolve(path);
  const tail = [];
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) {
    tail.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  return join(realpathSync(ancestor), ...tail);
}

export function planInstallCleanup(root, livePaths, now = Date.now()) {
  root = realpathSync(root);
  livePaths = livePaths.map(path => {
    try {
      return canonicalReference(path);
    } catch (error) {
      if (resolve(path).startsWith(root + '/')) throw error;
      return resolve(path);
    }
  });
  const current = existsSync(join(root, 'current')) ? realpathSync(join(root, 'current')) : null;
  const releasesRoot = join(root, 'releases');
  const releases = existsSync(releasesRoot)
    ? readdirSync(releasesRoot)
        .map(name => join(releasesRoot, name))
        .filter(path => {
          const stat = lstatSync(path);
          return stat.isDirectory() && !stat.isSymbolicLink();
        })
        .sort()
        .reverse()
    : [];
  const keep = new Set([current, ...releases.slice(0, 2)]);
  const referenced = path => livePaths.some(ref => ref === path || ref.startsWith(path + '/'));
  const oldEnough = path => now - lstatSync(path).mtimeMs > 7 * 24 * 60 * 60 * 1000;
  const result = releases.filter(path => !keep.has(path) && !referenced(path) && oldEnough(path));
  const runtimes = join(root, 'runtimes');
  if (existsSync(runtimes)) {
    const installedNames = readdirSync(runtimes)
      .filter(
        name =>
          /^node-v[\d.]+-darwin-(arm64|x64)$/.test(name) &&
          lstatSync(join(runtimes, name)).isDirectory() &&
          !lstatSync(join(runtimes, name)).isSymbolicLink()
      )
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const name of installedNames.slice(1)) {
      const path = join(runtimes, name);
      if (oldEnough(path) && !referenced(path)) result.push(path);
    }
    for (const name of readdirSync(runtimes)) {
      const path = join(runtimes, name);
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        !/^node-v[\d.]+-darwin-(arm64|x64)\.tar\.gz$/.test(name) ||
        !oldEnough(path)
      )
        continue;
      const installed = path.slice(0, -'.tar.gz'.length);
      const bin = join(installed, 'bin', 'node');
      if (!existsSync(bin) || lstatSync(installed).isSymbolicLink()) continue;
      const version = spawnSync(bin, ['--version'], { encoding: 'utf8' });
      const expected = /^node-(v[\d.]+)-/.exec(name)?.[1];
      if (version.status === 0 && version.stdout.trim() === expected && !referenced(path))
        result.push(path);
    }
  }
  return result;
}

if (process.argv[1] && realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) {
  const root = process.argv[2];
  if (!root || lstatSync(root).isSymbolicLink())
    throw new Error('A real service directory is required.');
  // Include provider executable mappings as well as gateway working directories.
  const refs = spawnSync(
    '/usr/sbin/lsof',
    ['-u', String(process.getuid()), '-d', 'cwd,txt', '-Fn'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  if (refs.status !== 0 || refs.error)
    throw new Error('Cannot prove live process references; refusing cleanup.');
  const paths = refs.stdout
    .split('\n')
    .filter(line => line.startsWith('n/'))
    .map(line => line.slice(1));
  const launchDir = join(process.env.HOME, 'Library/LaunchAgents');
  for (const name of readdirSync(launchDir).filter(name =>
    /^ai\.aglit\.model-proxy.*\.plist$/.test(name)
  )) {
    const plist = spawnSync(
      '/usr/bin/plutil',
      ['-convert', 'json', '-o', '-', join(launchDir, name)],
      { encoding: 'utf8' }
    );
    if (plist.status !== 0)
      throw new Error('Cannot prove configured launch references; refusing cleanup.');
    const value = JSON.parse(plist.stdout);
    const configured = [
      value.WorkingDirectory,
      ...(value.ProgramArguments || []),
      value.EnvironmentVariables?.MODEL_PROXY_CODEX_CLI_PATH,
    ];
    paths.push(...configured.filter(path => typeof path === 'string' && path.startsWith('/')));
  }
  const candidates = planInstallCleanup(root, paths);
  const apply = process.argv.includes('--apply');
  for (const path of candidates) {
    // Recheck symlink/current changes immediately before reclaiming an old install.
    if (!planInstallCleanup(root, paths).includes(path)) continue;
    if (apply) rmSync(path, { recursive: true });
    console.log(JSON.stringify({ action: apply ? 'removed' : 'eligible', path }));
  }
  console.log(JSON.stringify({ service: basename(root), apply, candidates: candidates.length }));
}
