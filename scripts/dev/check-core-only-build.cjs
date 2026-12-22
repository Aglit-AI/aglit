#!/usr/bin/env node
'use strict';

// Core-only build check. LICENSE, CONTRIBUTING.md, ee/README.md and
// packages/edition-spi/README.md promise that the core builds and runs with ee/
// deleted. This checks that promise for one commit:
//
//   node scripts/dev/check-core-only-build.cjs [--ref <rev>] [--only a,b] [--keep]
//
// It never moves, renames or deletes ee/, and never writes into the checkout it
// runs in. It exports the commit's tracked files WITHOUT ee/ (git archive) into
// a fresh temporary directory and builds there. Nothing is installed:
//   - the checkout's node_modules are reached through symlinks; links to
//     workspace packages point at the exported copies, not at the checkout;
//   - built outputs and generated sources that Git ignores (BUILT below) are
//     copied from the checkout when present. Build the workspace at the same
//     commit first, or steps fail on a missing or stale dist.
//
// Steps (--only takes these names):
//   spi          type-check packages/edition-spi
//   server       self-host server build with the default edition core
//                (worker, CLI and Console UI; heavy, minutes)
//   cloud-api    type-check packages/public-api, then bundle its core Worker entry
//   desktop-api  type-check packages/desktop-app/api (heavy, minutes)
//   imports      no file outside ee/ imports ee/, except the optional loaders
//
// Options:
//   --ref <rev>   commit to check (default HEAD). Only committed files are checked.
//   --only a,b    run only these steps
//   --keep        leave the temporary directory in place and print its path
//
// Exit code 0: every selected step passed. 1: a step failed. 2: usage or
// environment problem. Needs node, git and tar. One step runs at a time, at low
// priority.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const STEPS = ['spi', 'server', 'cloud-api', 'desktop-api', 'imports'];
// The only core files that may name ee/, and only through an optional require
// or import.meta.glob. Documented in packages/edition-spi/README.md.
const LOADERS = new Set([
  'packages/desktop-app/api/src/edition/load.ts',
  'packages/runtime-ui/src/edition/index.ts',
  'packages/runtime-ui/src/edition/InvitationRoute.tsx',
  'packages/mobile-app/edition/index.ts',
]);
// Git-ignored inputs the builds read. Copied, never linked, so no build can
// write back into the checkout.
const BUILT = [
  'packages/types/dist',
  'packages/types/src/generated',
  'packages/crypto/dist',
  'packages/public-api-client/dist',
  'packages/sdk/dist',
  'packages/runtime-api/dist',
  'packages/host-setup-shared/dist',
  'packages/shared-ui/dist',
  'packages/pipeline-app/dist',
  'packages/runtime-ui/dist',
  'packages/runtime-ui/src/generated',
  'packages/desktop-app/api/src/generated',
];
const NESTED_WORKSPACES = ['packages/sdk/typescript', 'packages/desktop-app/store-controller'];
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEMP_PREFIX = 'aglit-core-only-';
const LIMIT_MS = 30 * 60 * 1000;

const sourceRoot = fs.realpathSync(path.resolve(__dirname, '../..'));
// Real path: macOS /var is a link to /private/var, and bundlers report real paths.
const tempParent = fs.realpathSync(os.tmpdir());
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };

let tempRoot = null;
let exportRoot = null;
let running = null;
let keep = false;

function stopRunning() {
  if (!running) return;
  // Each command runs in its own process group; stop the whole group.
  try { process.kill(-running.pid, 'SIGTERM'); } catch { /* already gone */ }
  running = null;
}

process.on('exit', () => {
  stopRunning();
  if (!tempRoot) return;
  if (keep) { console.log('[core-only] Kept ' + tempRoot); return; }
  // Remove only the directory this run created, by its recorded path.
  if (path.dirname(tempRoot) !== tempParent || !path.basename(tempRoot).startsWith(TEMP_PREFIX)) return;
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); }
  catch (error) { console.error('[core-only] Could not remove ' + tempRoot + ': ' + error.message); }
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => process.exit(signal === 'SIGINT' ? 130 : 143));
}

function usage(message) {
  console.error('[core-only] ' + message);
  console.error('Usage: node scripts/dev/check-core-only-build.cjs [--ref <rev>] [--only ' + STEPS.join(',') + '] [--keep]');
  process.exit(2);
}

function git(args) {
  return execFileSync('git', args, {
    cwd: sourceRoot, env: gitEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function exportSource(sha) {
  return new Promise((resolve, reject) => {
    const archive = spawn('git', ['archive', '--format=tar', sha, '--', '.', ':(exclude)ee'],
      { cwd: sourceRoot, env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    const extract = spawn('tar', ['-xf', '-', '-C', exportRoot], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    let pending = 2;
    let failed = false;
    const done = (name, code) => {
      if (code !== 0) { failed = true; errors += name + ' exited with ' + code + '\n'; }
      pending -= 1;
      if (pending > 0) return;
      if (failed) reject(new Error('Export failed: ' + errors.trim()));
      else resolve();
    };
    archive.stderr.on('data', chunk => { errors += chunk; });
    extract.stderr.on('data', chunk => { errors += chunk; });
    archive.on('error', error => reject(new Error('git archive did not start: ' + error.message)));
    extract.on('error', error => reject(new Error('tar did not start: ' + error.message)));
    extract.stdin.on('error', () => { /* tar stopped early; its exit code reports it */ });
    archive.stdout.pipe(extract.stdin);
    archive.on('close', code => done('git archive', code));
    extract.on('close', code => done('tar', code));
  });
}

// One entry of the checkout's node_modules. A link to a workspace package is
// re-pointed at the exported copy, so nothing resolves back into the checkout
// (where ee/ exists). Everything else links to the installed package.
function linkDependency(from, to) {
  let target = from;
  if (fs.lstatSync(from).isSymbolicLink()) {
    try { target = fs.realpathSync(from); } catch { return; }
    const relative = path.relative(sourceRoot, target);
    const inCheckout = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    if (inCheckout && !relative.split(path.sep).includes('node_modules')) {
      target = path.join(exportRoot, relative);
      if (!fs.existsSync(target)) return;
    }
  }
  fs.symlinkSync(target, to);
}

// A real directory of links, not one link to node_modules: tool caches
// (node_modules/.cache, .vite) then stay inside the export.
function mirrorNodeModules(relative) {
  const from = path.join(sourceRoot, relative);
  const to = path.join(exportRoot, relative);
  if (!fs.existsSync(from) || !fs.existsSync(path.dirname(to)) || fs.existsSync(to)) return;
  fs.mkdirSync(to);
  for (const name of fs.readdirSync(from)) {
    if (name.startsWith('.') && name !== '.bin') continue;
    const entry = path.join(from, name);
    if (name === '@aglit-ai' && !fs.lstatSync(entry).isSymbolicLink()) {
      fs.mkdirSync(path.join(to, name));
      for (const child of fs.readdirSync(entry)) {
        if (!child.startsWith('.')) linkDependency(path.join(entry, child), path.join(to, name, child));
      }
    } else linkDependency(entry, path.join(to, name));
  }
}

function prepareDependencies() {
  if (!fs.existsSync(path.join(sourceRoot, 'node_modules/typescript/bin/tsc'))) {
    throw new Error('No installed dependencies in ' + sourceRoot + '. Install them in this checkout first.');
  }
  mirrorNodeModules('node_modules');
  const workspaces = fs.readdirSync(path.join(exportRoot, 'packages')).map(name => path.join('packages', name));
  for (const workspace of [...workspaces, ...NESTED_WORKSPACES]) mirrorNodeModules(path.join(workspace, 'node_modules'));
  const missing = [];
  for (const relative of BUILT) {
    const from = path.join(sourceRoot, relative);
    const to = path.join(exportRoot, relative);
    if (!fs.existsSync(from) || !fs.existsSync(path.dirname(to))) { missing.push(relative); continue; }
    // Tracked files from the commit win over the checkout's copies.
    fs.cpSync(from, to, { recursive: true, force: false });
  }
  return missing;
}

function run(command, args, options = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const lines = [];
    let partial = '';
    let settled = false;
    let timer = null;
    const finish = (ok, note) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running = null;
      if (partial) lines.push(partial);
      if (note) lines.push(note);
      resolve({ ok, seconds: (Date.now() - started) / 1000, lines });
    };
    const take = chunk => {
      const parts = (partial + chunk).split('\n');
      partial = parts.pop();
      for (const part of parts) {
        lines.push(part.replace(/\r/g, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
        if (lines.length > 200) lines.shift();
      }
    };
    const child = spawn(command, args, {
      cwd: options.cwd || exportRoot,
      env: options.env || { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    running = child;
    // Stay below serving processes on a shared computer.
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* best effort */ }
    timer = setTimeout(() => {
      stopRunning();
      finish(false, 'Stopped: no result after ' + LIMIT_MS / 60000 + ' minutes.');
    }, LIMIT_MS);
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    child.on('error', error => finish(false, 'Could not start ' + command + ': ' + error.message));
    child.on('close', (code, signal) => finish(code === 0, code === 0 ? '' : 'Exited with ' + (signal || code) + '.'));
  });
}

function typeCheck(project, nodeArgs = []) {
  return {
    title: 'tsc --noEmit -p ' + project,
    command: process.execPath,
    args: [...nodeArgs, path.join(exportRoot, 'node_modules/typescript/bin/tsc'), '-p', project, '--noEmit', '--pretty', 'false'],
    // The same check in the checkout, where ee/ is present.
    withTeamFeatures: [...nodeArgs, path.join(sourceRoot, 'node_modules/typescript/bin/tsc'), '-p', project, '--noEmit', '--pretty', 'false'],
  };
}

// A type check that fails without ee/ is only a core-only failure if the errors
// are new. Run the same check in the checkout and keep the errors it does not
// have. The checkout may hold uncommitted edits, so this is a comparison, not proof.
async function onlyWithoutTeamFeatures(item, result) {
  const errors = lines => new Set(lines.filter(line => / error TS\d+: /.test(line)));
  const here = errors(result.lines);
  if (here.size === 0 || result.lines.length >= 200) return result;
  const baseline = await run(item.command, item.withTeamFeatures, { cwd: sourceRoot });
  const known = errors(baseline.lines);
  const added = [...here].filter(line => !known.has(line));
  const note = here.size - added.length + ' error(s) also occur in the checkout with ee/ present, so removing ee/ did not cause them.';
  return added.length === 0
    ? { ok: true, seconds: result.seconds + baseline.seconds, lines: [note] }
    : { ok: false, seconds: result.seconds + baseline.seconds, lines: [...added, note] };
}

function serverBuild() {
  // build.cjs needs a publisher PUBLIC key. Use a throwaway one; its private
  // half is never written anywhere. --qualification-only marks the output as
  // not a release.
  const key = path.join(tempRoot, 'check-publisher-public.pem');
  fs.writeFileSync(key, crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }));
  return {
    title: 'packages/server/scripts/build.cjs (edition core)',
    command: process.execPath,
    args: [path.join(exportRoot, 'packages/server/scripts/build.cjs'), '--qualification-only',
      '--license-public-key', key, '--outdir', path.join(tempRoot, 'server', 'dist')],
    cwd: path.join(exportRoot, 'packages/server'),
  };
}

function coreWorkerCommand() {
  // Bundle the core Worker entry, the one build:worker-public-api:core names.
  // The hosted packages/public-api/wrangler.toml is not used: its [build]
  // command is the release-source gate, which needs a Git checkout at current
  // origin/master, and it carries hosted routes and resource ids. Only the
  // compatibility settings cross over, as in packages/server/scripts/build.cjs.
  const publicApi = path.join(exportRoot, 'packages/public-api');
  const toml = fs.readFileSync(path.join(publicApi, 'wrangler.toml'), 'utf8');
  const date = /^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml);
  const flags = /^compatibility_flags\s*=\s*(\[[^\]\n]*\])/m.exec(toml);
  if (!date || !flags) throw new Error('packages/public-api/wrangler.toml: compatibility settings not found');
  const work = path.join(tempRoot, 'cloud-api');
  fs.mkdirSync(path.join(work, 'home'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(work, 'empty.env'), '');
  fs.writeFileSync(path.join(work, 'wrangler.json'), JSON.stringify({
    name: 'aglit-core-only-check',
    main: path.join(publicApi, 'src/worker/public-api-worker.ts'),
    compatibility_date: date[1],
    compatibility_flags: JSON.parse(flags[1]),
    vars: {},
  }));
  const cli = path.join(path.dirname(require.resolve('wrangler/package.json', { paths: [publicApi] })), 'bin/wrangler.js');
  return {
    title: 'wrangler deploy --dry-run packages/public-api/src/worker/public-api-worker.ts',
    command: process.execPath,
    args: [cli, 'deploy', '--dry-run', '--config', path.join(work, 'wrangler.json'),
      '--outdir', path.join(work, 'worker'), '--env-file', path.join(work, 'empty.env')],
    cwd: work,
    env: { PATH: process.env.PATH, HOME: path.join(work, 'home'), WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  };
}

function eePackageNames(sha) {
  const names = [];
  for (const file of git(['ls-tree', '-r', '--name-only', '-z', sha, '--', 'ee']).split('\0')) {
    if (!/^ee\/packages\/[^/]+\/package\.json$/.test(file)) continue;
    try {
      const name = JSON.parse(git(['show', sha + ':' + file])).name;
      if (name) names.push(name);
    } catch { /* an unreadable manifest names nothing */ }
  }
  return names;
}

const SPECIFIERS = [
  { kind: 'static', pattern: /\bfrom\s*(['"])([^'"\n]+)\1/g },
  { kind: 'static', pattern: /\bimport\s*(['"])([^'"\n]+)\1/g },
  { kind: 'optional', pattern: /\bimport\s*\(\s*(['"`])([^'"`\n]+)\1/g },
  { kind: 'optional', pattern: /\brequire(?:\.resolve)?\s*\(\s*(['"`])([^'"`\n]+)\1/g },
  { kind: 'optional', pattern: /\bimport\.meta\.glob\b[^(\n]*\(\s*\[?\s*(['"`])([^'"`\n]+)\1/g },
];

// Rule: outside ee/, a module specifier may name ee/ only in the documented
// loaders, and there only through require or import.meta.glob, which do nothing
// when the folder is absent. A static import of ee/ anywhere is a failure.
function checkImports(sha) {
  const names = eePackageNames(sha);
  const namesEe = specifier => /(?:^|\/)ee\/packages\//.test(specifier)
    || specifier.startsWith('@aglit-ai/ee-')
    || names.some(name => specifier === name || specifier.startsWith(name + '/'));
  const violations = [];
  const loaders = [];
  let scanned = 0;
  for (const file of git(['ls-tree', '-r', '--name-only', '-z', sha]).split('\0')) {
    if (!file || file.startsWith('ee/') || !SOURCE.test(file)) continue;
    const exported = path.join(exportRoot, file);
    let stat;
    try { stat = fs.lstatSync(exported); } catch { continue; }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    const text = fs.readFileSync(exported, 'utf8');
    scanned += 1;
    if (!text.includes('ee/packages/') && !text.includes('@aglit-ai/')) continue;
    for (const { kind, pattern } of SPECIFIERS) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        if (!namesEe(match[2])) continue;
        const where = file + ':' + text.slice(0, match.index).split('\n').length;
        if (LOADERS.has(file) && kind === 'optional') loaders.push('optional loader  ' + where);
        else violations.push((kind === 'static' ? 'static import   ' : 'outside loaders ') + where + '  ' + match[2]);
      }
    }
  }
  return {
    ok: violations.length === 0,
    lines: [...loaders, ...violations, scanned + ' source files outside ee/ scanned; ' + violations.length + ' hard import(s) of ee/.'],
  };
}

function report(step, title, result) {
  console.log((result.ok ? 'PASS  ' : 'FAIL  ') + step + '  ' + title + '  (' + result.seconds.toFixed(1) + ' s)');
  for (const line of result.lines.slice(result.ok ? -6 : -40)) console.log('    | ' + line);
}

async function main() {
  let values;
  try {
    values = parseArgs({ options: {
      ref: { type: 'string' }, only: { type: 'string', multiple: true }, keep: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } }).values;
  } catch (error) { usage(error.message); }
  if (values.help) {
    console.log('Checks that the core builds without ee/.');
    console.log('Usage: node scripts/dev/check-core-only-build.cjs [--ref <rev>] [--only ' + STEPS.join(',') + '] [--keep]');
    process.exit(0);
  }
  keep = values.keep === true;
  const ref = values.ref ?? 'HEAD';
  if (!ref || ref.startsWith('-')) usage('--ref needs a revision');
  const selected = values.only ? values.only.flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean) : STEPS;
  for (const name of selected) if (!STEPS.includes(name)) usage('Unknown step ' + JSON.stringify(name));
  if (selected.length === 0) usage('--only needs at least one step');

  let sha;
  try { sha = git(['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}']).trim(); }
  catch { throw new Error('Commit not found: ' + ref); }

  tempRoot = fs.mkdtempSync(path.join(tempParent, TEMP_PREFIX));
  exportRoot = path.join(tempRoot, 'source');
  fs.mkdirSync(exportRoot);
  console.log('[core-only] Checking ' + sha.slice(0, 12) + ' (' + ref + ') from ' + sourceRoot);
  console.log('[core-only] Only committed files are checked. Export without ee/: ' + exportRoot);
  await exportSource(sha);
  if (fs.existsSync(path.join(exportRoot, 'ee'))) throw new Error('The export still contains ee/; nothing was checked.');
  if (!fs.existsSync(path.join(exportRoot, 'packages'))) throw new Error('The export has no packages/ directory.');

  if (selected.some(name => name !== 'imports')) {
    const missing = prepareDependencies();
    if (missing.length) {
      console.log('[core-only] Not built in this checkout, so not copied (a step that reads one will fail): ' + missing.join(', '));
    }
  }

  const commands = {
    spi: () => [typeCheck('packages/edition-spi/tsconfig.json')],
    server: () => [serverBuild()],
    'cloud-api': () => [typeCheck('packages/public-api/tsconfig.json'), coreWorkerCommand()],
    'desktop-api': () => [typeCheck('packages/desktop-app/api/tsconfig.typecheck.json', ['--max-old-space-size=8192'])],
  };
  const failed = [];
  for (const step of STEPS.filter(name => selected.includes(name))) {
    if (step === 'imports') {
      const started = Date.now();
      const result = checkImports(sha);
      report(step, 'no hard import of ee/ outside ee/', { ...result, seconds: (Date.now() - started) / 1000 });
      if (!result.ok) failed.push(step);
      continue;
    }
    let list;
    try { list = commands[step](); }
    catch (error) {
      report(step, 'prepare', { ok: false, seconds: 0, lines: [error.message] });
      failed.push(step);
      continue;
    }
    for (const item of list) {
      let result = await run(item.command, item.args, { cwd: item.cwd, env: item.env });
      if (!result.ok && item.withTeamFeatures) result = await onlyWithoutTeamFeatures(item, result);
      report(step, item.title, result);
      if (!result.ok) { failed.push(step); break; }
    }
  }

  if (failed.length) {
    console.log('[core-only] FAILED without ee/: ' + failed.join(', '));
    process.exitCode = 1;
  } else console.log('[core-only] The core passed without ee/: ' + selected.join(', '));
}

main().catch(error => {
  console.error('[core-only] ' + (error && error.message ? error.message : String(error)));
  process.exit(2);
});
