// Project page checkout actions: sync the integration branch with its base,
// show stale files, path leases and the Dev runtime build, and merge a reviewed
// range of the integration branch into the base. Callers have already resolved
// an owner-only, registered, local project path (project-preferences.ts).
//
// Git runs without repository hooks: project files are synced between team
// members and must never run code on this computer. Network steps (fetch, push)
// are asynchronous. The bundled checkout worker handles local Git, including
// merge planning and the shared-checkout lock, off the API event loop.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { DevSwarmReviewError, readReviewBranches } from './dev-swarm-review';
import type { CheckoutAdvance, CheckoutInspection, CheckoutOperation } from './dev-swarm-checkout-worker';

const { mergeIntoBase } = require('../../../../../../scripts/dev/merge-into-base.cjs');
const { verificationStatus } = require('../../../../../../scripts/dev/verify-merge-tree.cjs');

const run = promisify(execFile);
const noHooks = ['-c', `core.hooksPath=${join(tmpdir(), 'aglit-no-git-hooks')}`];
const networkOptions = { timeout: 90_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } };
const devProfileRoot = join(homedir(), '.aglit-ai/pipeline/pdev/Aglit Computer Use');

function checkoutWorkerPath(): string {
  const name = 'dev-swarm-checkout-worker.js';
  const devDist = process.env.NODE_ENV !== 'production' && process.env.AGLIT_ELECTRON_DIST_DIR;
  const packaged = join(__dirname, name).replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked');
  const candidates = [
    ...(devDist && isAbsolute(devDist) ? [join(devDist, 'desktop-app', 'electron', name)] : []),
    packaged,
    join(__dirname, name),
    resolve(__dirname, '../../../../dist-electron/desktop-app/electron', name),
  ];
  const workerPath = candidates.find(candidate => existsSync(candidate));
  if (!workerPath) throw new DevSwarmReviewError('The bundled Dev Swarm checkout worker is unavailable.');
  return workerPath;
}

let checkoutQueue = Promise.resolve();
function runCheckout<T extends CheckoutInspection | CheckoutAdvance | true>(operation: CheckoutOperation): Promise<T> {
  // Retire the worker after each command. One checkout job at a time keeps
  // overlapping auto-sync and manual previews from increasing memory pressure.
  const next = checkoutQueue.then(() => new Promise<T>((resolveResult, reject) => {
    const worker = new Worker(checkoutWorkerPath(), { workerData: operation });
    let result: T | undefined;
    let failure: Error | undefined;
    worker.once('message', (value: T) => { result = value; });
    worker.once('error', error => { failure = error; });
    worker.once('exit', code => {
      if (code === 0 && result !== undefined) resolveResult(result);
      else reject(failure ?? new DevSwarmReviewError('The Dev Swarm checkout worker exited before reporting a result.'));
    });
  }));
  checkoutQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function git(projectPath: string, ...args: string[]) {
  return (await run('git', [...noHooks, '-C', projectPath, ...args], networkOptions)).stdout.trim();
}

async function branches(projectPath: string) {
  const configured = await readReviewBranches(projectPath);
  const branch = (await git(projectPath, 'symbolic-ref', '-q', '--short', 'HEAD').catch(() => '')) || null;
  let baseBranch = configured.baseBranch;
  // A local origin/master answers without the ls-remote round trip (about 1.5 s).
  if (!baseBranch && await tip(projectPath, 'refs/remotes/origin/master')) baseBranch = 'master';
  if (!baseBranch) {
    const remote = await git(projectPath, 'ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/master').catch(() => '');
    baseBranch = /\trefs\/heads\/master$/m.test(remote) ? 'master' : /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(remote)?.[1];
  }
  if (!baseBranch || baseBranch === configured.integrationBranch) {
    throw new DevSwarmReviewError('Set distinct branches.base and branches.integration in .aglit/repo.yaml.');
  }
  return { branch, baseBranch, integrationBranch: configured.integrationBranch };
}

async function fetchBranches(projectPath: string, names: string[]): Promise<string | undefined> {
  try {
    await git(projectPath, 'fetch', '-q', 'origin', ...names.map(name => `+refs/heads/${name}:refs/remotes/origin/${name}`));
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    // A missing integration branch is created on the first sync; fetch the rest.
    const missing = /couldn't find remote ref refs\/heads\/(\S+)/.exec(message)?.[1];
    if (missing && names.includes(missing) && names.length > 1) return fetchBranches(projectPath, names.filter(name => name !== missing));
    return message ? message.split('\n').filter(Boolean).pop()?.slice(0, 300) : 'fetch failed';
  }
}

// Creates origin's integration branch at the base tip when it does not exist.
// The lease expects the ref to be absent, so an existing branch is never moved.
async function createIntegrationBranch(projectPath: string, names: { baseBranch: string; integrationBranch: string }) {
  if (await tip(projectPath, `refs/remotes/origin/${names.integrationBranch}`)) return false;
  const baseTip = await tip(projectPath, `refs/remotes/origin/${names.baseBranch}`);
  if (!baseTip) return false;
  await runCheckout({ kind: 'scan', root: projectPath, head: baseTip });
  await git(projectPath, 'push', '-q', `--force-with-lease=refs/heads/${names.integrationBranch}:`, 'origin', `${baseTip}:refs/heads/${names.integrationBranch}`);
  await git(projectPath, 'update-ref', `refs/remotes/origin/${names.integrationBranch}`, baseTip).catch(() => undefined);
  return true;
}

// Agents in a shared checkout fetch constantly; the status view skips its own
// fetch when one finished in the last 30 s. Sync and merge always fetch.
async function fetchedRecently(projectPath: string) {
  const gitDir = resolve(projectPath, await git(projectPath, 'rev-parse', '--git-dir').catch(() => '.git'));
  const fetched = await stat(join(gitDir, 'FETCH_HEAD')).catch(() => null);
  return Boolean(fetched && Date.now() - fetched.mtimeMs < 30_000);
}

async function tip(projectPath: string, ref: string) {
  return git(projectPath, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).catch(() => null);
}

async function count(projectPath: string, range: string) {
  return Number(await git(projectPath, 'rev-list', '--count', range).catch(() => '0')) || 0;
}

// Credentials embedded in an https origin never leave this computer.
async function originUrl(projectPath: string) {
  const url = await git(projectPath, 'remote', 'get-url', 'origin').catch(() => '');
  if (/^[\w.-]+@[\w.-]+:[\w./-]+$/.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') return undefined;
    // A query or fragment may carry credentials or alter the repository identity.
    // Omit ambiguous origins instead of forwarding them to project discovery.
    if (parsed.search || parsed.hash) return undefined;
    if (parsed.protocol === 'https:') { parsed.username = ''; parsed.password = ''; }
    else parsed.password = '';
    return parsed.href;
  } catch { return undefined; }
}

export async function devRuntime(projectPath: string) {
  try {
    const status = JSON.parse(await readFile(join(devProfileRoot, 'source-watch-status.json'), 'utf8'));
    if (typeof status?.source !== 'string' || await realpath(status.source) !== await realpath(projectPath)) return undefined;
    // The watcher restarts itself without rewriting the status file, so the
    // live owner lock, not status.watcher_pid, says whether one is running.
    const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
    let watching = false;
    try { if (Number.isSafeInteger(owner?.pid) && owner.pid > 1) { process.kill(owner.pid, 0); watching = true; } } catch { /* Watcher restarts under its service. */ }
    return {
      state: ['building', 'serving', 'failed'].includes(status.state) ? status.state : 'unknown',
      serving: status.serving === 'committed' || status.serving === 'working-tree' ? status.serving : undefined,
      commit: typeof status.commit === 'string' && /^[a-f0-9]{40}$/.test(status.commit) ? status.commit : undefined,
      app_pid: Number.isSafeInteger(status.app_pid) ? status.app_pid : undefined,
      message: typeof status.message === 'string' ? status.message.slice(0, 500) : undefined,
      detail: typeof status.detail === 'string' ? status.detail.slice(0, 4000) : undefined,
      at: typeof status.at === 'string' ? status.at : undefined,
      watching,
    };
  } catch { return undefined; }
}

export async function inspectDevSwarmCheckout(projectPath: string) {
  const names = await branches(projectPath);
  const fetch_error = await fetchedRecently(projectPath) ? undefined : await fetchBranches(projectPath, [names.baseBranch, names.integrationBranch]);
  const head = await tip(projectPath, 'HEAD');
  const baseTip = await tip(projectPath, `refs/remotes/origin/${names.baseBranch}`);
  const integrationTip = await tip(projectPath, `refs/remotes/origin/${names.integrationBranch}`);
  if (!head) throw new DevSwarmReviewError('This checkout has no commits yet.');
  const gitDir = resolve(projectPath, await git(projectPath, 'rev-parse', '--git-dir'));
  const behindBase = baseTip ? await count(projectPath, `HEAD..${baseTip}`) : 0;
  const behindIntegration = integrationTip ? await count(projectPath, `HEAD..${integrationTip}`) : 0;
  const local = await runCheckout<CheckoutInspection>({
    kind: 'inspect',
    root: projectPath,
    gitDir,
    previewRef: baseTip && names.branch === names.integrationBranch ? `origin/${names.baseBranch}` : undefined,
  });
  const resolutionRecord = await readFile(join(gitDir, 'aglit-auto-resolved.json'), 'utf8').then(raw => { try { return JSON.parse(raw); } catch { return null; } }).catch(() => null);
  const autoResolved = Array.isArray(resolutionRecord?.paths) ? resolutionRecord.paths.filter((item: { path?: unknown; reason?: unknown }) =>
    typeof item?.path === 'string' && typeof item?.reason === 'string') : [];
  const dirty = (await git(projectPath, 'status', '--porcelain', '-uall').catch(() => '')).split('\n').filter(Boolean).length;
  return {
    branch: names.branch ?? undefined,
    head,
    base_branch: names.baseBranch,
    integration_branch: names.integrationBranch,
    base_tip: baseTip ?? undefined,
    integration_tip: integrationTip ?? undefined,
    behind_base: behindBase,
    behind_integration: behindIntegration,
    unpublished: integrationTip ? await count(projectPath, `${integrationTip}..HEAD`) : 0,
    integration_ahead_of_base: baseTip && integrationTip ? await count(projectPath, `${baseTip}..${integrationTip}`) : 0,
    local_changes: dirty,
    auto_resolved: autoResolved,
    ...local,
    resolve_tooling: existsSync(join(projectPath, 'scripts/dev/path-lease.cjs')),
    origin_url: await originUrl(projectPath),
    dev_runtime: await devRuntime(projectPath),
    fetch_error,
  };
}

/** Merge the remote integration branch, then the base, into the checkout; push the integration branch. */
export async function syncDevSwarmCheckout(projectPath: string, expectedBaseTip?: string) {
  const names = await branches(projectPath);
  const fetchError = await fetchBranches(projectPath, [names.baseBranch, names.integrationBranch]);
  if (fetchError) throw new DevSwarmReviewError(`Couldn’t fetch from origin: ${fetchError}`);
  const baseTip = await tip(projectPath, `refs/remotes/origin/${names.baseBranch}`);
  if (expectedBaseTip && baseTip !== expectedBaseTip) {
    throw new DevSwarmReviewError(`${names.baseBranch} moved since the preview. Review the new preview and sync again.`);
  }
  const created = await createIntegrationBranch(projectPath, names).catch(error => {
    throw new DevSwarmReviewError(`Couldn’t create ${names.integrationBranch} on origin: ${(error instanceof Error ? error.message : '').split('\n').filter(Boolean).pop() ?? ''}`);
  });
  if (names.branch !== names.integrationBranch) {
    // Never switches the checkout's branch: other agents may be working in it.
    throw new DevSwarmReviewError(`${created ? `Created ${names.integrationBranch} on origin from ${names.baseBranch}. ` : ''}This checkout is on ${names.branch ?? 'a detached HEAD'}, not ${names.integrationBranch}; switch it to ${names.integrationBranch} to sync.`);
  }
  const before = await tip(projectPath, 'HEAD');
  const autoResolved: { path: string; reason: string }[] = [];
  for (const ref of [`origin/${names.integrationBranch}`, `origin/${names.baseBranch}`]) {
    if (!await tip(projectPath, `refs/remotes/${ref}`)) continue;
    const result = await runCheckout<CheckoutAdvance>({ kind: 'advance', root: projectPath, ref });
    autoResolved.push(...result.autoResolved);
    if (result.conflicts.length) {
      return { synced: false, pushed: false, head: await tip(projectPath, 'HEAD') ?? undefined, conflicts: result.conflicts, auto_resolved: autoResolved, merging: ref };
    }
  }
  const head = await tip(projectPath, 'HEAD');
  let pushed = false, push_error: string | undefined;
  const upstream = await tip(projectPath, `refs/remotes/origin/${names.integrationBranch}`);
  if (head && head !== upstream) {
    try {
      await runCheckout({ kind: 'scan', root: projectPath, head, base: upstream ?? undefined });
      await git(projectPath, 'push', '-q', 'origin', `${head}:refs/heads/${names.integrationBranch}`);
      pushed = true;
    } catch (error) {
      push_error = (error instanceof Error ? error.message.split('\n').filter(Boolean).pop() : 'push refused')?.slice(0, 300);
    }
  }
  return { synced: true, pushed, push_error, head: head ?? undefined, previous_head: before ?? undefined, conflicts: [], auto_resolved: autoResolved };
}

type BuildCheck = { state: 'running' | 'pending' | 'passed' | 'failed' | 'unavailable'; tree?: string; current?: string | null;
  started?: string; message?: string; failures?: { name: string; output: string }[];
  checks?: { name: string; ok: boolean; preexisting?: boolean; allowed?: boolean; seconds: number }[] };

// The merge check runs the checkout's own build scripts (verify-merge-tree.cjs).
// Synced project files never run code here, so it runs only where this computer's
// Dev runtime already builds this checkout from source, with a real Node.
async function checkMergeBuild(projectPath: string, base: string, commit: string): Promise<BuildCheck> {
  const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
  const node = [join(homedir(), '.local/bin/node'), '/opt/homebrew/bin/node', '/usr/local/bin/node'].find(file => existsSync(file));
  const script = join(projectPath, 'scripts/dev/verify-merge-tree.cjs');
  if (!owner || typeof owner.source !== 'string' || await realpath(owner.source).catch(() => '') !== await realpath(projectPath) || !node || !existsSync(script)) {
    return { state: 'unavailable', message: 'The build check runs on a computer whose Dev runtime builds this checkout.' };
  }
  const status = verificationStatus({ source: projectPath, base, commit, worker: { node, script } });
  const failures = status.state === 'failed' ? (status.result.checks as { name: string; ok: boolean; output?: string }[])
    .filter(check => !check.ok).map(check => ({ name: check.name, output: String(check.output ?? '').slice(-1500) })) : undefined;
  const checks = status.result ? (status.result.checks as { name: string; ok: boolean; preexisting?: boolean; allowed?: boolean; ms: number }[])
    .map(check => ({ name: check.name, ok: check.ok, ...(check.preexisting ? { preexisting: true } : {}), ...(check.allowed ? { allowed: true } : {}), seconds: Math.round(check.ms / 1000) })) : undefined;
  return { state: status.state, tree: status.tree, current: status.current ?? null, started: status.started ?? status.result?.started,
    ...(failures ? { failures } : {}), ...(checks ? { checks } : {}) };
}

/**
 * Merge the integration branch through `through` into the base on origin, without touching the checkout.
 * The exact merged tree must pass the build check first; until then this returns pushed: false with
 * the check's state, and the Review tab asks again.
 */
export async function mergeDevSwarmRange(projectPath: string, through: string, { push = true }: { push?: boolean } = {}) {
  const names = await branches(projectPath);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const fetchError = await fetchBranches(projectPath, [names.baseBranch, names.integrationBranch]);
    if (fetchError) throw new DevSwarmReviewError(`Couldn’t fetch from origin: ${fetchError}`);
    let result;
    try {
      result = mergeIntoBase({ root: projectPath, base: names.baseBranch, integration: names.integrationBranch, through,
        hooks: false, fetch: false, push: false, attempts: 1 });
    } catch (error) {
      throw new DevSwarmReviewError(error instanceof Error ? error.message : 'Couldn’t prepare the merge.');
    }
    const summary = { base: names.baseBranch, integration: names.integrationBranch, through: result.through,
      commit: result.commit, commits: result.commits, fast_forward: result.fast_forward, conflicts: result.conflicts as string[] };
    if (result.conflicts.length) return { ...summary, pushed: false };
    const [baseTree, mergedTree] = (await git(projectPath, 'rev-parse', `${result.base_tip}^{tree}`, `${result.commit}^{tree}`)).split('\n');
    if (baseTree === mergedTree) return { ...summary, commit: result.base_tip, commits: 0, fast_forward: false, pushed: false, reason: 'nothing_to_merge' as const };
    const build_check = await checkMergeBuild(projectPath, result.base_tip, result.commit);
    // check_dev_swarm_range: the same merge and checks, never pushed.
    if (build_check.state !== 'passed' || !push) return { ...summary, pushed: false, build_check };
    try {
      await runCheckout({ kind: 'scan', root: projectPath, head: result.commit, base: result.base_tip });
      await git(projectPath, 'push', '-q', 'origin', `${result.commit}:refs/heads/${names.baseBranch}`);
      await git(projectPath, 'update-ref', `refs/remotes/origin/${names.baseBranch}`, result.commit).catch(() => undefined);
      return { ...summary, pushed: true, build_check };
    } catch (error) {
      if (attempt === 3) throw new DevSwarmReviewError(`Push to ${names.baseBranch} was refused: ${(error instanceof Error ? error.message : '').split('\n').filter(Boolean).pop() ?? ''}`);
    }
  }
  throw new DevSwarmReviewError('The merge was not published.');
}

export type StressSummary = {
  swarm?: { skipped?: string; passed?: boolean; agents?: number; rounds?: number; commits?: number; push_retries?: number;
    advances?: number; advance_retries?: number; commit_p95_ms?: number | null; seconds?: number;
    invariants?: Record<string, boolean>; failures?: string[] };
  checkout?: { skipped?: string; passed?: boolean; git_status_p95_ms?: number | null; advance_preview_p95_ms?: number | null; errors?: string[] };
  http?: { skipped?: string; passed?: boolean; requests?: number; p95_ms?: number | null; errors?: number };
  host?: { cores?: number; max_load1?: number; min_free_percent?: number; swap_growth_mb?: number | null; stopped_early?: string | null };
};
export type StressRun = { state: 'running' | 'passed' | 'failed' | 'unavailable'; started?: string; finished?: string; message?: string; report?: StressSummary };

// One stress test per computer at a time; the result waits for the next call
// (the Review tab or p1_repo polls, like the merge check).
let stressRun: { projectPath: string; run: StressRun; delivered: boolean } | undefined;
// The Setup tab keeps the last result per checkout (dev-swarm-setup.ts).
const stressFinished = new Set<(projectPath: string, run: StressRun) => void>();
export function onDevSwarmStressFinished(listener: (projectPath: string, run: StressRun) => void) { stressFinished.add(listener); }

function summarizeStress(report: any): StressSummary {
  const s = report?.swarm ?? {}, c = report?.checkout ?? {}, h = report?.http ?? {}, l = report?.host_load ?? {};
  const text = (value: unknown) => String(value ?? '').slice(0, 300);
  return {
    swarm: s.skipped ? { skipped: text(s.skipped) } : { passed: !!s.passed, agents: s.agents, rounds: s.rounds, commits: s.commits,
      push_retries: s.push_retries, advances: s.advances, advance_retries: s.advance_retries, commit_p95_ms: s.commit_latency?.p95_ms ?? null,
      seconds: s.seconds, invariants: Object.fromEntries(Object.entries(s.invariants ?? {}).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>,
      failures: [...(s.commit_failures ?? []).map((f: any) => `agent ${f.agent} round ${f.round}: ${text(f.error)}`), ...(s.advance_errors ?? []).map(text)].slice(0, 10) },
    checkout: c.skipped ? { skipped: text(c.skipped) } : { passed: !!c.passed, git_status_p95_ms: c.git_status?.p95_ms ?? null,
      advance_preview_p95_ms: c.advance_preview?.p95_ms ?? null, errors: (c.errors ?? []).slice(0, 5).map(text) },
    http: h.skipped ? { skipped: text(h.skipped) } : { passed: !!h.passed, requests: h.requests, p95_ms: h.p95_ms ?? null, errors: h.errors },
    host: { cores: l.cores, max_load1: l.max_load1, min_free_percent: l.min_free_percent, swap_growth_mb: l.swap_growth_mb ?? null, stopped_early: l.stopped_early ?? null },
  };
}

/**
 * Stress test whether this computer can host a dev swarm on this checkout
 * (scripts/dev/stress-dev-swarm.cjs): simulated agents publishing in a temp
 * repository, read-only load on the real checkout, a Dev API burst, and a memory
 * guard. The first call starts it; later calls return running, then the result.
 */
export async function stressTestDevSwarm(projectPath: string): Promise<StressRun> {
  if (stressRun?.run.state === 'running') {
    if (stressRun.projectPath !== projectPath) throw new DevSwarmReviewError('A stress test for another project is running on this computer. Try again when it finishes.');
    return stressRun.run;
  }
  if (stressRun && stressRun.projectPath === projectPath && !stressRun.delivered) {
    stressRun.delivered = true;
    return stressRun.run;
  }
  // Like the merge check, it runs the checkout's own scripts, so only where this
  // computer's Dev runtime already builds this checkout from source.
  const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
  const node = [join(homedir(), '.local/bin/node'), '/opt/homebrew/bin/node', '/usr/local/bin/node'].find(file => existsSync(file));
  const script = join(projectPath, 'scripts/dev/stress-dev-swarm.cjs');
  if (!owner || typeof owner.source !== 'string' || await realpath(owner.source).catch(() => '') !== await realpath(projectPath) || !node || !existsSync(script)) {
    return { state: 'unavailable', message: 'The stress test runs on a computer whose Dev runtime builds this checkout.' };
  }
  const run: StressRun = { state: 'running', started: new Date().toISOString() };
  stressRun = { projectPath, run, delivered: false };
  void run_(node, script, projectPath).then(({ stdout, failed }) => {
    try {
      const report = JSON.parse(stdout);
      Object.assign(run, { state: report.passed ? 'passed' : 'failed', report: summarizeStress(report),
        ...(report.host_load?.stopped_early ? { message: `Stopped early: ${report.host_load.stopped_early}` } : {}) });
    } catch {
      Object.assign(run, { state: 'failed', message: (failed || 'The stress test did not report a result.').slice(0, 500) });
    }
    run.finished = new Date().toISOString();
    for (const listener of stressFinished) { try { listener(projectPath, run); } catch { /* A listener never fails the run. */ } }
  });
  return run;
}

async function run_(node: string, script: string, cwd: string): Promise<{ stdout: string; failed?: string }> {
  try {
    const { stdout } = await run(node, [script, '--json'], { cwd, timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return { stdout };
  } catch (error) {
    // Exit 1 = the test ran and failed; its JSON report is still on stdout.
    const failure = error as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    return { stdout: failure.stdout ?? '', failed: failure.killed ? 'The stress test ran longer than 10 minutes and was stopped.' : String(failure.stderr || failure.message || '').trim().split('\n').pop() };
  }
}

/** Ask this computer's Dev source watcher to retry the working tree (and its committed fallback). */
export async function rebuildDevRuntime(projectPath: string) {
  const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
  if (!owner || typeof owner.source !== 'string' || !Number.isSafeInteger(owner.pid) || owner.pid <= 1 ||
      await realpath(owner.source).catch(() => '') !== await realpath(projectPath)) {
    throw new DevSwarmReviewError('No Dev runtime on this computer builds this checkout.');
  }
  if (process.platform === 'win32') throw new DevSwarmReviewError('Rebuild from the project page is available on macOS Dev hosts.');
  const command = (await run('ps', ['-o', 'command=', '-p', String(owner.pid)], { timeout: 5_000 }).catch(() => ({ stdout: '' }))).stdout;
  // The service runs the watcher inside start-private-dev-runtime.cjs; `pnpm dev` runs it directly.
  if (!/scripts\/dev\/(?:watch-computer-use|start-private-dev-runtime)\.cjs/.test(command)) throw new DevSwarmReviewError('The Dev source watcher is restarting. Try again in a moment.');
  process.kill(owner.pid, 'SIGUSR2');
  return { requested: true };
}
