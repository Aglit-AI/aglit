#!/usr/bin/env node
'use strict';
// Build check for a merge before it reaches the base branch. Dev runs the
// integration branch's later commits and every agent's uncommitted edits, so a
// range that worked on Dev may still depend on something the base never gets.
// This checks out the exact merge commit in a private snapshot (its own index,
// never the shared checkout; see committed-source-snapshot.cjs) and runs the
// checks the base's committed `.aglit/repo.yaml` lists (repo-config.cjs). The
// default is the merge guards plus the package type-checks: every package the
// range changes and every package that depends on them, and `node --check` on
// changed JavaScript files.
// The merge guards (merge-guards.cjs: reverts, release-scanner text, release
// inputs…) run first; they read only Git objects and take seconds.
// Agents keep editing and committing meanwhile; nothing is paused.
//
// Results are kept per Git tree and base (the guards read the range), so a
// passing merge is not checked twice.
// One check runs at a time per checkout; a newer request replaces an older one.
//
//   node scripts/dev/verify-merge-tree.cjs --base <commit> --commit <commit> [--source <checkout>]
// merge-into-base.cjs (CLI) and the project Review tab's "Merge into <base>"
// use verificationStatus(). Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const objectId = value => typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
const OUTPUT_LIMIT = 6000;

function git(source, args) {
  const result = spawnSync('/usr/bin/git', ['-C', source, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 ** 2,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`git ${args[0]} failed: ${String(result.stderr || '').trim().split('\n')[0]}`);
  return result.stdout.trim();
}

function checkRoot(source) {
  const real = fs.realpathSync(source);
  return path.join(os.homedir(), '.aglit-ai/pipeline/merge-check', crypto.createHash('sha256').update(real).digest('hex').slice(0, 12));
}
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}
const alive = pid => { if (!Number.isSafeInteger(pid) || pid <= 1) return false; try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Workspace packages the range touches, plus everything that depends on them,
// and the checks the base's committed config asks for (repo-config.cjs).
function plan(snapshot, changed, configured) {
  const packages = new Map();
  let names = []; try { names = fs.readdirSync(path.join(snapshot, 'packages')); } catch { /* Not a packages/* workspace. */ }
  for (const name of names) {
    const manifest = readJson(path.join(snapshot, 'packages', name, 'package.json'));
    if (!manifest?.name) continue;
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies };
    packages.set(manifest.name, { dir: `packages/${name}`, scripts: manifest.scripts || {},
      uses: Object.keys(dependencies).filter(key => String(dependencies[key]).startsWith('workspace:')) });
  }
  const affected = new Set();
  for (const file of changed) for (const [name, value] of packages) if (file.startsWith(value.dir + '/')) affected.add(name);
  // Root TypeScript settings and the lockfile reach every package.
  if (changed.some(file => /^(?:tsconfig[^/]*\.json|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(file))) for (const name of packages.keys()) affected.add(name);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, value] of packages) if (!affected.has(name) && value.uses.some(used => affected.has(used))) { affected.add(name); grew = true; }
  }
  const checks = [], packageChecks = configured.some(check => check.builtin === 'package-type-checks');
  for (const entry of configured) {
    if (entry.builtin === 'package-type-checks') {
      // Each step of a package's type-check script runs on its own, so a failing
      // first step (desktop-app's line-count check) never hides the TypeScript check.
      checks.push(...[...affected].sort().filter(name => packages.get(name).scripts['type-check']).flatMap(name => {
        const { dir, scripts } = packages.get(name);
        return [scripts['pretype-check'], ...scripts['type-check'].split(/\s*&&\s*/)].filter(Boolean)
          .map(step => ({ name: `${name}: ${step.trim()}`, cwd: dir, step: step.trim(), compare: true }));
      }));
      const scripts = changed.filter(file => /\.(?:c|m)?js$/.test(file) && !/(?:^|\/)(?:node_modules|dist|build|generated|vendor)\//.test(file) &&
        fs.existsSync(path.join(snapshot, file))).slice(0, 400);
      if (scripts.length) checks.push({ name: `node --check (${scripts.length} file${scripts.length === 1 ? '' : 's'})`, cwd: '.', scripts, compare: true });
    } else if (entry.run) {
      const dirs = entry.in === 'changed-packages' ? [...affected].sort().map(name => [name, packages.get(name).dir]) : [[null, '.']];
      for (const [name, dir] of dirs) checks.push({ name: name ? `${entry.name}: ${name}` : entry.name, cwd: dir, step: entry.run, compare: entry.compareWithBase, timeoutMs: entry.timeoutMs });
    }
  }
  return { affected: [...affected].sort(), checks, guards: configured.some(check => check.builtin === 'merge-guards'),
    shared: packageChecks && fs.existsSync(path.join(snapshot, 'scripts/dev/shared-stack-prerequisites.cjs'))
      ? { publicApi: affected.has('@aglit-ai/public-api'), web: affected.has('@aglit-ai/web-app') } : null };
}

function runCommand(command, args, cwd, env, timeoutMs = 30 * 60_000) {
  return new Promise(resolve => {
    const started = Date.now(); let output = '';
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { output += `\nTimed out after ${Math.round(timeoutMs / 60_000)} min.`; child.kill('SIGTERM'); }, timeoutMs);
    child.on('close', () => clearTimeout(timer));
    // Whole output (bounded) so diagnostics can be compared with the base.
    const keep = chunk => { output = (output + chunk).slice(-4 * 1024 ** 2); };
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    child.on('error', error => resolve({ ok: false, ms: Date.now() - started, output: error.message }));
    child.on('close', code => resolve({ ok: code === 0, ms: Date.now() - started, output }));
  });
}

async function runCheck(check, snapshot, env) {
  if (check.scripts) {
    const failures = [], started = Date.now();
    for (const file of check.scripts) { const result = await runCommand('node', ['--check', file], snapshot, env); if (!result.ok) failures.push(result.output.trim()); }
    return { ok: !failures.length, ms: Date.now() - started, output: failures.join('\n') };
  }
  const cwd = path.join(snapshot, check.cwd);
  const bins = [path.join(cwd, 'node_modules/.bin'), path.join(snapshot, 'node_modules/.bin')];
  return runCommand('/bin/sh', ['-c', check.step], cwd, { ...env, PATH: [...bins, env.PATH].join(path.delimiter) }, check.timeoutMs);
}

// Diagnostics without positions or counts, so the same error in a moved line matches.
function diagnostics(output) {
  return new Set(String(output).split('\n').filter(line => /error TS\d+|^\s+- \S|Error:|error:/.test(line))
    .map(line => line.replace(/\(\d+,\d+\)/g, '').replace(/\d+ lines/g, 'N lines').replace(/:\d+:\d+/g, '').trim()));
}

// The node and pnpm the Dev scripts use, even when started from the desktop app.
function toolEnvironment() {
  const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const env = { ...process.env, PATH: [...extra, process.env.PATH || '/usr/bin:/bin'].join(path.delimiter), CI: '', FORCE_COLOR: '0' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  for (const key of Object.keys(env)) if (key.startsWith('AGLIT_DEV_SOURCE') || key === 'AGLIT_DEVELOPMENT_SOURCE_OWNER') delete env[key];
  return env;
}

async function runVerification({ source, base, commit }) {
  const root = checkRoot(source), tree = git(source, ['rev-parse', `${commit}^{tree}`]);
  const resultFile = path.join(root, 'results', `${tree}-${base.slice(0, 12)}.json`), started = new Date().toISOString();
  const status = (state, extra = {}) => writeJson(path.join(root, 'running.json'), { tree, commit, base, pid: process.pid, state, started, ...extra });
  // One snapshot per checkout: never build two trees in it at once.
  const other = readJson(path.join(root, 'running.json'));
  if (other && other.pid !== process.pid && alive(other.pid)) throw Error(`Another merge check (pid ${other.pid}) is running for this checkout; try again when it finishes`);
  status('preparing');
  const { prepareCommittedSource } = require('./committed-source-snapshot.cjs');
  const { snapshot } = prepareCommittedSource({ source, root, commit });
  const changed = git(source, ['diff', '--name-only', '--no-renames', base, commit]).split('\n').filter(Boolean);
  // Checks come from the base's committed config, never from the range.
  const { readRepoConfig } = require('./repo-config.cjs');
  let config;
  try { config = readRepoConfig(source, base); } catch (error) {
    const result = { tree, commit, base, ok: false, affected: [], changed: changed.length, started, finished: new Date().toISOString(),
      checks: [{ name: 'repository settings', ok: false, ms: 0, output: error.message }] };
    writeJson(resultFile, result);
    return result;
  }
  const work = plan(snapshot, changed, config.checks), env = toolEnvironment(), node = 'node', checks = [];
  // The same guards the pre-push hook runs for command-line pushes to master;
  // the project page pushes without hooks, so they run here.
  let guards = null;
  if (work.guards) try { guards = require('./merge-guards.cjs'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  if (guards) {
    status('running', { affected: work.affected, current: 'merge guards' });
    for (const guard of guards.runMergeGuards({ source, base, commit }).guards) {
      checks.push({ name: `merge guard: ${guard.name}`, ok: guard.ok, ms: guard.ms,
        ...(guard.allowed ? { allowed: true } : {}), ...(guard.error ? { note: `could not run: ${guard.error}` } : {}),
        ...(guard.ok ? {} : { output: `${guard.findings.join('\n')}\nIf this is intended, add "Merge-Guard-Allow: ${guard.name}" to a commit message in the range.`.slice(-OUTPUT_LIMIT) }) });
    }
  }
  status('running', { affected: work.affected });
  const prepareShared = () => work.shared
    ? runCommand(node, ['-e', `require('./scripts/dev/shared-stack-prerequisites.cjs').prepareSharedStack(${JSON.stringify(work.shared)})`], snapshot, env)
    : Promise.resolve({ ok: true, ms: 0, output: '' });
  const shared = await prepareShared();
  if (work.shared) checks.push({ name: 'shared package build', ok: shared.ok, ms: shared.ms, ...(shared.ok ? {} : { output: shared.output.slice(-OUTPUT_LIMIT) }) });
  const failed = [];
  if (shared.ok) for (const check of work.checks) {
    status('running', { affected: work.affected, current: check.name });
    const outcome = await runCheck(check, snapshot, env);
    checks.push({ name: check.name, ok: outcome.ok, ms: outcome.ms });
    if (outcome.ok) continue;
    if (check.compare) failed.push({ check, entry: checks[checks.length - 1], output: outcome.output });
    else checks[checks.length - 1].output = outcome.output.slice(-OUTPUT_LIMIT);
  }
  // The base may already fail some of these checks. Only what the merge adds
  // blocks it: rerun the failing checks on the base and keep new diagnostics.
  if (failed.length) {
    const baseTree = git(source, ['rev-parse', `${base}^{tree}`]), baseFile = path.join(root, 'results', `base-${baseTree}.json`);
    const known = readJson(baseFile)?.checks ?? {};
    const missing = failed.filter(item => !(item.check.name in known));
    if (missing.length) {
      status('running', { affected: work.affected, current: `comparing ${missing.length} failing check(s) with ${base.slice(0, 10)}` });
      prepareCommittedSource({ source, root, commit: base });
      const baseShared = await prepareShared();
      for (const item of missing) {
        const outcome = baseShared.ok ? await runCheck(item.check, snapshot, env) : { ok: false, output: '' };
        known[item.check.name] = { ok: outcome.ok, diagnostics: [...diagnostics(outcome.output)] };
      }
      writeJson(baseFile, { tree: baseTree, checks: known });
    }
    for (const { check, entry, output } of failed) {
      const before = known[check.name];
      if (!before || before.ok) { entry.ok = false; entry.output = output.slice(-OUTPUT_LIMIT); continue; }
      const earlier = new Set(before.diagnostics), added = [...diagnostics(output)].filter(line => !earlier.has(line));
      if (added.length) { entry.ok = false; entry.output = added.join('\n').slice(-OUTPUT_LIMIT); }
      else { entry.ok = true; entry.preexisting = true; }
    }
  }
  const result = { tree, commit, base, ok: checks.every(check => check.ok), affected: work.affected, changed: changed.length, checks, started, finished: new Date().toISOString() };
  writeJson(resultFile, result);
  return result;
}

// What the merge button asks: has this exact tree passed, failed, or is it being checked?
// start: begin (or take over with) a check for this tree when none is recorded.
// worker: the checkout's own copy of this script and a Node binary. The desktop
// app bundles this module, so it names the real file to run.
function verificationStatus({ source, base, commit, start = true, worker = { node: process.execPath, script: __filename } }) {
  if (!objectId(base) || !objectId(commit)) throw Error('Exact base and merge commits are required');
  const root = checkRoot(source), tree = git(source, ['rev-parse', `${commit}^{tree}`]);
  const result = readJson(path.join(root, 'results', `${tree}-${base.slice(0, 12)}.json`));
  if (result?.tree === tree) return { state: result.ok ? 'passed' : 'failed', tree, result };
  const running = readJson(path.join(root, 'running.json'));
  if (running && alive(running.pid)) {
    if (running.tree === tree) return { state: 'running', tree, started: running.started, current: running.current ?? null };
    if (!start) return { state: 'pending', tree };
    // A newer range replaces the older check (its process group, including tsc).
    try { process.kill(-running.pid, 'SIGTERM'); } catch { /* It already ended. */ }
  }
  if (!start) return { state: 'pending', tree };
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const log = fs.openSync(path.join(root, 'last-run.log'), 'w', 0o600);
  const env = toolEnvironment();
  if (worker.node === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(worker.node, [worker.script, '--run', '--source', fs.realpathSync(source), '--base', base, '--commit', commit],
    { detached: true, stdio: ['ignore', log, log], env, cwd: fs.realpathSync(source) });
  fs.closeSync(log);
  writeJson(path.join(root, 'running.json'), { tree, commit, base, pid: child.pid, state: 'starting', started: new Date().toISOString() });
  child.unref();
  return { state: 'running', tree, started: new Date().toISOString(), current: null };
}

module.exports = { verificationStatus, runVerification, plan };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const value = name => { const index = argv.indexOf(name); return index < 0 ? undefined : argv[index + 1]; };
  const source = path.resolve(value('--source') ?? git(process.cwd(), ['rev-parse', '--show-toplevel']));
  const base = value('--base') && git(source, ['rev-parse', '--verify', `${value('--base')}^{commit}`]);
  const commit = value('--commit') && git(source, ['rev-parse', '--verify', `${value('--commit')}^{commit}`]);
  if (!base || !commit) { console.error('verify-merge-tree: --base and --commit are required'); process.exit(2); }
  if (argv.includes('--run') || argv.includes('--wait')) {
    // --run is the detached worker; --wait runs the same check in the foreground.
    runVerification({ source, base, commit }).then(result => {
      for (const check of result.checks) console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${check.name} (${Math.round(check.ms / 1000)}s)${check.preexisting ? ' — fails the same way on the base' : ''}${check.ok ? '' : '\n' + check.output}`);
      console.log(result.ok ? `Tree ${result.tree.slice(0, 10)} builds.` : `Tree ${result.tree.slice(0, 10)} does not build.`);
      process.exitCode = result.ok ? 0 : 1;
    }, error => { console.error(`verify-merge-tree: ${error.message}`); process.exitCode = 1; })
      .finally(() => { try { const file = path.join(checkRoot(source), 'running.json'); if (readJson(file)?.pid === process.pid) fs.rmSync(file, { force: true }); } catch { /* best effort */ } });
  } else console.log(JSON.stringify(verificationStatus({ source, base, commit })));
}
