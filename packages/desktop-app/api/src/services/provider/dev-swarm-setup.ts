// Project page Setup tab: what a dev swarm on this checkout needs, what is
// already in place, and the two automations a project computer can run on its
// own (sync from the base when the preview is conflict-free, a periodic stress
// test). Everything is stored and run on this computer; nothing in the cloud.
// Callers have already resolved an owner-only, registered, local project path
// (project-preferences.ts). Policy: docs/agent-guidance/shared-checkout-concurrency.md
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PathManager } from '../../utils/path-manager';
import { DevSwarmReviewError, readReviewBranches } from './dev-swarm-review';
import { devRuntime, inspectDevSwarmCheckout, onDevSwarmStressFinished, stressTestDevSwarm, syncDevSwarmCheckout, type StressRun } from './dev-swarm-checkout';

const YAML = require('yaml');
const run = promisify(execFile);
const noHooks = ['-c', `core.hooksPath=${join(tmpdir(), 'aglit-no-git-hooks')}`];
const gitOptions = { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } };
const devProfileRoot = join(homedir(), '.aglit-ai/pipeline/pdev/Aglit Computer Use');
const guardHooks = ['reference-transaction', 'commit-msg', 'pre-push'] as const;
const branchName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._/-]{1,255}$/.test(value) &&
  !value.startsWith('-') && !value.includes('..') && !value.endsWith('/') && !value.endsWith('.lock');

async function git(projectPath: string, ...args: string[]) {
  return (await run('git', [...noHooks, '-C', projectPath, ...args], gitOptions)).stdout.trim();
}
const tip = (projectPath: string, ref: string) => git(projectPath, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).catch(() => null);

// ---- Automation settings, per project computer ----------------------------

type Automation = {
  auto_sync: boolean;
  stress_every_hours: 0 | 6 | 24;
  last_auto_sync?: { at: string; outcome: 'synced' | 'skipped' | 'failed'; message: string; head?: string };
  last_stress?: { state: StressRun['state']; finished?: string; message?: string; passed: Record<string, boolean | 'skipped'> };
};
type AutomationFile = { version: 1; projects: Record<string, Automation> };
const automationFile = () => join(PathManager.getUserDataPath(), 'dev-swarm', 'automation.json');
const defaults = (): Automation => ({ auto_sync: false, stress_every_hours: 0 });

async function readAutomation(): Promise<AutomationFile> {
  try {
    const parsed = JSON.parse(await readFile(automationFile(), 'utf8'));
    if (parsed?.version === 1 && parsed.projects && typeof parsed.projects === 'object') return parsed;
  } catch { /* Missing or unreadable: defaults. */ }
  return { version: 1, projects: {} };
}
let writing: Promise<unknown> = Promise.resolve();
async function updateAutomation(projectPath: string, change: (current: Automation) => Automation) {
  const key = await realpath(projectPath).catch(() => resolve(projectPath));
  const next = writing.then(async () => {
    const file = await readAutomation();
    file.projects[key] = change({ ...defaults(), ...file.projects[key] });
    await mkdir(dirname(automationFile()), { recursive: true });
    const temporary = `${automationFile()}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, automationFile());
    return file.projects[key];
  });
  writing = next.catch(() => undefined);
  return next;
}
async function automationFor(projectPath: string) {
  const key = await realpath(projectPath).catch(() => resolve(projectPath));
  return { ...defaults(), ...(await readAutomation()).projects[key] };
}

export async function setDevSwarmAutomation(projectPath: string, settings: { auto_sync?: boolean; stress_every_hours?: number }) {
  if (settings.stress_every_hours !== undefined && ![0, 6, 24].includes(settings.stress_every_hours)) throw new DevSwarmReviewError('Stress test interval must be off, 6 or 24 hours.');
  const saved = await updateAutomation(projectPath, current => ({ ...current,
    ...(settings.auto_sync !== undefined ? { auto_sync: settings.auto_sync } : {}),
    ...(settings.stress_every_hours !== undefined ? { stress_every_hours: settings.stress_every_hours as 0 | 6 | 24 } : {}) }));
  startDevSwarmAutomation();
  return saved;
}

onDevSwarmStressFinished((projectPath, result) => {
  const report = result.report ?? {};
  const mark = (phase?: { skipped?: string; passed?: boolean }) => phase ? (phase.skipped ? 'skipped' as const : !!phase.passed) : undefined;
  const passed = Object.fromEntries(Object.entries({ swarm: mark(report.swarm), checkout: mark(report.checkout), http: mark(report.http) })
    .filter(([, value]) => value !== undefined)) as Record<string, boolean | 'skipped'>;
  void updateAutomation(projectPath, current => ({ ...current,
    last_stress: { state: result.state, finished: result.finished, message: result.message?.slice(0, 300), passed } })).catch(() => undefined);
});

// ---- Automation loop --------------------------------------------------------

let timer: NodeJS.Timeout | undefined;
let ticking = false;
const tickMs = 15 * 60_000;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const file = await readAutomation();
    for (const [projectPath, settings] of Object.entries(file.projects)) {
      if (!settings.auto_sync && !settings.stress_every_hours) continue;
      if (!existsSync(join(projectPath, '.git'))) continue;
      if (settings.auto_sync) await autoSync(projectPath).catch(() => undefined);
      const last = settings.last_stress?.finished ? Date.parse(settings.last_stress.finished) : 0;
      if (settings.stress_every_hours && Date.now() - last > settings.stress_every_hours * 3600_000) {
        // Starts it in the background; onDevSwarmStressFinished records the result.
        await stressTestDevSwarm(projectPath).catch(() => undefined);
      }
    }
  } finally { ticking = false; }
}

// Sync only what needs no decision: on the integration branch, origin
// reachable, no conflicts in the preview, no resolution in progress.
async function autoSync(projectPath: string) {
  const record = (outcome: 'synced' | 'skipped' | 'failed', message: string, head?: string) =>
    updateAutomation(projectPath, current => ({ ...current, last_auto_sync: { at: new Date().toISOString(), outcome, message: message.slice(0, 300), ...(head ? { head } : {}) } }));
  try {
    const status = await inspectDevSwarmCheckout(projectPath, { background: true });
    if (status.branch !== status.integration_branch) return record('skipped', `Checkout is on ${status.branch ?? 'a detached HEAD'}, not ${status.integration_branch}.`);
    if (status.fetch_error) return record('skipped', `Couldn’t fetch: ${status.fetch_error}`);
    if (!status.behind_base && !status.behind_integration) return;
    if (status.preview?.conflicts.length) return record('skipped', `${status.preview.conflicts.length} file(s) need a resolution; sync from the Review tab.`);
    if (status.leases.length) return record('skipped', 'A conflict resolution is in progress.');
    const result = await syncDevSwarmCheckout(projectPath, status.base_tip);
    if (!result.synced) return record('skipped', `${result.conflicts.length} file(s) conflicted during the sync; resolve from the Review tab.`, result.head);
    return record('synced', result.push_error ? `Synced; push refused: ${result.push_error}` : result.head === result.previous_head ? 'Already up to date.' : `Synced from ${status.base_branch}${result.pushed ? ' and pushed' : ''}.`, result.head);
  } catch (error) {
    return record('failed', error instanceof Error ? error.message : 'Sync failed.');
  }
}

export function startDevSwarmAutomation() {
  if (timer) return;
  timer = setInterval(() => void tick().catch(() => undefined), tickMs);
  timer.unref();
  // First pass shortly after start, so a restart does not wait 15 minutes.
  setTimeout(() => void tick().catch(() => undefined), 60_000).unref();
}
export function stopDevSwarmAutomation() { if (timer) clearInterval(timer); timer = undefined; }

// ---- Readiness ---------------------------------------------------------------

async function guardsInstalled(projectPath: string) {
  // Without the no-hooks override git() adds, or the check would read itself.
  const hooksPath = await run('git', ['-C', projectPath, 'config', '--get', 'core.hooksPath'], gitOptions).then(result => result.stdout.trim(), () => '');
  if (hooksPath) return { ok: false, detail: `core.hooksPath is set to ${hooksPath}; link scripts/git-hooks there.` };
  const hooks = resolve(projectPath, await git(projectPath, 'rev-parse', '--git-path', 'hooks').catch(() => '.git/hooks'));
  const missing: string[] = [];
  for (const hook of guardHooks) {
    const target = join(hooks, hook), source = join(projectPath, 'scripts/git-hooks', hook);
    if (!existsSync(source)) continue;
    const info = await lstat(target).catch(() => null);
    const linked = info?.isSymbolicLink() && await realpath(resolve(hooks, await readlink(target))).catch(() => '') === await realpath(source).catch(() => '-');
    const copied = info?.isFile() && (await readFile(target, 'utf8').catch(() => '')) === (await readFile(source, 'utf8').catch(() => '-'));
    if (!linked && !copied) missing.push(hook);
  }
  return missing.length ? { ok: false, detail: `Missing: ${missing.join(', ')}` } : { ok: true, detail: guardHooks.join(', ') };
}

async function devBuildsCheckout(projectPath: string) {
  const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
  return Boolean(owner && typeof owner.source === 'string' && await realpath(owner.source).catch(() => '') === await realpath(projectPath).catch(() => '-'));
}

async function committedBranches(projectPath: string, ref: string) {
  const text = await git(projectPath, 'show', `${ref}:.aglit/repo.yaml`).catch(() => null);
  if (text === null) return null;
  try {
    const branches = YAML.parse(text, { maxAliasCount: 0 })?.branches ?? {};
    return { base: typeof branches.base === 'string' ? branches.base : undefined, integration: typeof branches.integration === 'string' ? branches.integration : undefined };
  } catch { return null; }
}

export async function inspectDevSwarmSetup(projectPath: string) {
  let branchError: string | undefined;
  const configured = await readReviewBranches(projectPath).catch(error => { branchError = error instanceof Error ? error.message : 'Invalid settings'; return undefined; });
  const current = (await git(projectPath, 'symbolic-ref', '-q', '--short', 'HEAD').catch(() => '')) || undefined;
  const integration = configured?.integrationBranch ?? 'dev-swarm';
  const base = configured?.baseBranch ?? (await tip(projectPath, 'refs/remotes/origin/master') ? 'master' : undefined);
  // A branch edit is published to origin's integration branch; HEAD has it after the next sync.
  const published = await committedBranches(projectPath, `refs/remotes/origin/${integration}`);
  const hasFile = Boolean(await git(projectPath, 'cat-file', '-e', 'HEAD:.aglit/repo.yaml').then(() => true, () => false));
  const [guards, integrationTip, devRun, builds, pipelineFiles, gitAccess, automation] = await Promise.all([
    guardsInstalled(projectPath),
    tip(projectPath, `refs/remotes/origin/${integration}`),
    devRuntime(projectPath),
    devBuildsCheckout(projectPath),
    git(projectPath, 'ls-files', '--', '.aglit/pipelines.yaml', '*/.aglit/pipelines.yaml').then(out => out.split('\n').filter(Boolean), () => [] as string[]),
    // One round trip answers both: origin is reachable, and whether it has the integration branch.
    git(projectPath, 'ls-remote', 'origin', 'HEAD', `refs/heads/${integration}`).then(out => ({ ok: true, integration: out.includes(`\trefs/heads/${integration}`) }),
      error => {
        const lines = String((error as { stderr?: string }).stderr || (error instanceof Error ? error.message : '')).split('\n').map(line => line.trim()).filter(line => line && !/^Command failed/.test(line));
        const reason = lines.find(line => /fatal|denied|could not|unable|error/i.test(line)) ?? lines.pop() ?? 'origin did not answer';
        return { ok: false, integration: undefined as boolean | undefined, detail: reason.replace(/^(fatal|error):\s*/i, '').slice(0, 200) };
      }),
    automationFor(projectPath),
  ]);
  return {
    branches: {
      base: base ?? null, integration, file: hasFile ? '.aglit/repo.yaml' : null, current_branch: current ?? null,
      ...(branchError ? { error: branchError } : {}),
      ...(published && (published.base !== configured?.baseBranch || (published.integration ?? 'dev-swarm') !== integration)
        ? { pending: { base: published.base ?? null, integration: published.integration ?? 'dev-swarm' } } : {}),
    },
    readiness: {
      guards,
      // origin's answer when it is reachable; otherwise the last fetch.
      integration_branch: { ok: gitAccess.integration ?? Boolean(integrationTip), on_branch: current === integration, ...(gitAccess.integration === undefined ? { from_last_fetch: true } : {}) },
      dev_runtime: { ok: builds && devRun?.state !== 'failed' && devRun?.serving !== 'committed', builds_checkout: builds,
        ...(devRun ? { state: devRun.state, serving: devRun.serving, watching: devRun.watching, message: devRun.message, detail: devRun.detail, commit: devRun.commit } : {}) },
      pipelines: { ok: pipelineFiles.length > 0, files: pipelineFiles.slice(0, 50) },
      git_access: { ok: gitAccess.ok, ...('detail' in gitAccess ? { detail: gitAccess.detail } : {}) },
      stress: automation.last_stress ?? null,
    },
    automation: { auto_sync: automation.auto_sync, stress_every_hours: automation.stress_every_hours, last_auto_sync: automation.last_auto_sync ?? null },
  };
}

// ---- Branch settings -----------------------------------------------------------

/**
 * Publish new branches in `.aglit/repo.yaml` onto origin's integration branch with
 * scripts/dev/commit-owned-paths.cjs. The checkout's branch is never moved; its
 * HEAD reads the new settings after the next sync.
 */
export async function setDevSwarmBranches(projectPath: string, base: string, integration: string) {
  if (!branchName(base) || !branchName(integration)) throw new DevSwarmReviewError('Use plain branch names, for example master and dev-swarm.');
  if (base === integration) throw new DevSwarmReviewError('The base and integration branches must differ.');
  // commit-owned-paths runs the checkout's own script, so, like the stress test,
  // only where this computer's Dev runtime already builds this checkout.
  const node = [join(homedir(), '.local/bin/node'), '/opt/homebrew/bin/node', '/usr/local/bin/node'].find(file => existsSync(file));
  const script = join(projectPath, 'scripts/dev/commit-owned-paths.cjs');
  if (!await devBuildsCheckout(projectPath) || !node || !existsSync(script)) {
    throw new DevSwarmReviewError('Branch settings are published from the computer whose Dev runtime builds this checkout.');
  }
  const current = await readReviewBranches(projectPath).catch(() => ({ integrationBranch: 'dev-swarm', baseBranch: undefined as string | undefined }));
  const target = current.integrationBranch;
  if (!await tip(projectPath, `refs/remotes/origin/${target}`)) {
    throw new DevSwarmReviewError(`origin has no ${target} branch yet. Create it from the Setup checklist first.`);
  }
  const file = join(projectPath, '.aglit/repo.yaml');
  const committed = await git(projectPath, 'show', 'HEAD:.aglit/repo.yaml').catch(() => null);
  const onDisk = await readFile(file, 'utf8').catch(() => null);
  if (onDisk !== committed) throw new DevSwarmReviewError('.aglit/repo.yaml has uncommitted edits in this checkout. Publish or restore them first.');
  // Keep comments and other settings (checks) as committed.
  const document = committed !== null ? YAML.parseDocument(committed) : new YAML.Document({});
  if (document.errors?.length) throw new DevSwarmReviewError('.aglit/repo.yaml is not valid YAML.');
  document.setIn(['branches', 'base'], base);
  document.setIn(['branches', 'integration'], integration);
  const next = String(document);
  if (next === committed) return { published: false, message: 'No change.' };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, next);
  const message = [
    `chore(dev-swarm): set branches to ${base} and ${integration}`, '',
    'Guide: dev-swarm-branches | Dev swarm branches',
    'Set from the project page Setup tab.', '',
    '* .aglit/repo.yaml', `  branches.base: ${base}; branches.integration: ${integration}.`, '',
  ].join('\n');
  try {
    const { stdout } = await run(node, [script, '--branch', target, '-m', message, '--', '.aglit/repo.yaml'],
      { cwd: projectPath, timeout: 4 * 60_000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    const commit = /Pushed ([a-f0-9]{40})/.exec(stdout)?.[1];
    return { published: Boolean(commit), ...(commit ? { commit } : {}), branch: target,
      message: commit ? `Published to ${target}. This checkout reads it after the next sync.` : stdout.trim().split('\n').pop()?.slice(0, 300) };
  } catch (error) {
    // Leave the checkout as it was: the edit was not published.
    if (committed === null) await rm(file, { force: true });
    else await writeFile(file, committed);
    const failure = error as { stderr?: string; message?: string };
    throw new DevSwarmReviewError(String(failure.stderr || failure.message || 'Publishing failed.').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400));
  }
}
