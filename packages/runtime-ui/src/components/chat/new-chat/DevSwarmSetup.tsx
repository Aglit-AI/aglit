// Project page Setup tab: a guided checklist for running a dev swarm on this
// checkout. Each step says what it does and shows whether it is in place; "Set up
// dev swarm" hands the unfinished steps to an agent chat. Branches, automation
// and the stress test act directly on the project computer (dev-swarm-setup.ts).
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Check, Circle, RefreshCw, X } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { StressResult, type StressRun } from './DevSwarmStressResult';
import { ProjectCredentials } from './ProjectCredentials';

type ReadyCheck = { ok: boolean; detail?: string };
type Setup = {
  branches: { base: string | null; integration: string; file: string | null; current_branch: string | null; error?: string; pending?: { base: string | null; integration: string } };
  readiness: {
    guards: ReadyCheck;
    integration_branch: { ok: boolean; on_branch: boolean; from_last_fetch?: boolean };
    dev_runtime: { ok: boolean; builds_checkout: boolean; state?: string; serving?: string; watching?: boolean; message?: string; detail?: string; commit?: string };
    pipelines: { ok: boolean; files: string[] };
    git_access: ReadyCheck;
    stress: { state: StressRun['state']; finished?: string; message?: string; passed: Record<string, boolean | 'skipped'> } | null;
  };
  automation: { auto_sync: boolean; stress_every_hours: 0 | 6 | 24; last_auto_sync: { at: string; outcome: string; message: string } | null };
};

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string;
  onStartProjectChat?(path: string, message: string): Promise<void>;
  onOpenView?(view: 'Pipelines' | 'Review'): void;
};

const small = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-[var(--aglit-color-border)] px-3 text-xs font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--aglit-color-primary)] px-4 text-sm font-semibold text-[var(--aglit-color-on-primary)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const input = 'min-h-10 w-full rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-2 font-mono text-xs';
const short = (sha?: string) => sha ? sha.slice(0, 8) : '—';
const when = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

type Step = { id: string; title: string; what: string; ok: boolean | null; status: ReactNode; agent?: string; body?: ReactNode; actions?: ReactNode };

// whole: the full setup (ends with the load test); otherwise one step's Fix.
function setupBrief(path: string, setup: Setup, steps: Step[], whole = false) {
  const { base, integration } = setup.branches;
  const todo = steps.filter(step => step.ok === false && step.agent);
  return [
    `Set up this checkout for a dev swarm (${path}): base branch ${base ?? 'master'}, integration branch ${integration}.`,
    'Follow skills/agentic-dev-swarm/SKILL.md and docs/agent-guidance/shared-checkout-concurrency.md. Other agents may already be editing this checkout: never stash, reset, switch branches or move the checked-out branch; publish with scripts/dev/commit-owned-paths.cjs and advance the checkout with scripts/dev/advance-shared-checkout.cjs.',
    '',
    'Steps still open on the project page Setup tab:',
    ...todo.map((step, index) => `${index + 1}. ${step.title}: ${step.agent}`),
    '',
    whole ? 'Finish with the stress test (p1_repo action stress_test, call until dev_stress.state is passed, failed or unavailable) and report its numbers, then the state of each step above.'
      : 'Report the state of this step when done. Do not run the stress test.',
    'Ask me only for a real decision or a human-only action.',
  ].join('\n');
}

export function DevSwarmSetup(props: Props) {
  const { employeeId, deviceId, teamId, path } = props;
  return <div className="space-y-4 py-4 text-xs">
    <ProjectCredentials employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} />
    <DevSwarmChecklist {...props} />
  </div>;
}

function DevSwarmChecklist({ employeeId, deviceId, teamId, path, onStartProjectChat, onOpenView }: Props) {
  const [setup, setSetup] = useState<Setup>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; step?: string }>();
  const [busy, setBusy] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [stress, setStress] = useState<StressRun>();
  const [draft, setDraft] = useState<{ base: string; integration: string }>();
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const call = async (action: string, reason: string, extra: Record<string, unknown> = {}) => {
    const reply = await p1_systemTools.system({ action, employee_id: employeeId, path, ...(teamId ? { team_id: teamId } : {}), ...extra } as Parameters<typeof p1_systemTools.system>[0],
      reason, { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
    if (!reply.success) {
      const message = reply.error ? String(reply.error) : '';
      if (/Invalid arguments for p1_system action/.test(message)) throw Error('Update Aglit on the project computer to set up a dev swarm from here.');
      throw Error(message ? message.replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
    }
    return reply.data as Record<string, unknown> | undefined;
  };

  useEffect(() => {
    let current = true;
    void call('inspect_dev_swarm_setup', 'Read dev swarm setup').then(data => {
      if (!current) return;
      const next = data?.swarm_setup as Setup | undefined;
      setSetup(next);
      setError('');
      if (next) setDraft(previous => previous ?? { base: next.branches.base ?? 'master', integration: next.branches.integration });
    }, failure => { if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t read the setup.'); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, deviceId, teamId, path, refresh]);

  const act = async (kind: string, work: () => Promise<void>, step?: string) => {
    if (busy) return;
    setBusy(kind); setNotice(undefined);
    try { await work(); } catch (failure) { setNotice({ text: failure instanceof Error ? failure.message : 'That didn’t work.', step }); }
    finally { if (mounted.current) setBusy(''); }
  };
  const reload = () => setRefresh(value => value + 1);
  const saveBranches = () => act('branches', async () => {
    if (!draft) return;
    const data = await call('set_dev_swarm_branches', `Set dev swarm branches to ${draft.base} and ${draft.integration}`, { base_branch: draft.base.trim(), integration_branch: draft.integration.trim() });
    const update = (data?.swarm_setup as { branch_update?: { message?: string } } | undefined)?.branch_update;
    setNotice({ text: update?.message ?? 'Saved.', step: 'branches' });
    reload();
  }, 'branches');
  const setAutoSync = (value: boolean) => act('automation', async () => {
    await call('set_dev_swarm_automation', 'Change dev swarm automation on this computer', { auto_sync: value });
    reload();
  }, 'sync');
  const rebuild = () => act('rebuild', async () => {
    await call('rebuild_dev_runtime', 'Rebuild this computer’s Dev runtime');
    setNotice({ text: 'Rebuild requested. The checklist updates when the build finishes.', step: 'dev' });
    setTimeout(() => { if (mounted.current) reload(); }, 15_000);
  }, 'dev');
  // The project computer runs the test in the background; ask until it reports.
  const stressTest = () => act('stress', async () => {
    const deadline = Date.now() + 12 * 60_000;
    let outcome: StressRun | undefined;
    do {
      if (outcome) await new Promise(resolve => setTimeout(resolve, 5_000));
      const data = await call('stress_test_dev_swarm', 'Stress test dev swarm on this computer');
      outcome = data?.dev_stress as StressRun | undefined;
      if (mounted.current) setStress(outcome);
    } while (mounted.current && outcome?.state === 'running' && Date.now() < deadline);
    if (mounted.current) reload();
  }, 'stress');
  const startChat = (message: string, step?: string) => act(step ? `chat:${step}` : 'chat', async () => {
    if (!onStartProjectChat) return;
    await onStartProjectChat(path, message);
  }, step);

  if (!setup) return error ? <p role="alert" className="py-4 text-sm text-[var(--aglit-color-danger)]">Setup unavailable: {error}</p>
    : <div aria-hidden="true" className="my-4 h-64 animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />;

  const { branches, readiness: r, automation } = setup;
  const dev = r.dev_runtime;
  const stressOk = r.stress?.state === 'passed' ? true : r.stress?.state === 'failed' ? false : null;
  const branchesChanged = draft && (draft.base.trim() !== (branches.base ?? '') || draft.integration.trim() !== branches.integration);
  const steps: Step[] = [
    { id: 'branches', title: 'Branches', ok: !branches.error && !!branches.base,
      what: 'Agents commit to the integration branch. You review it on the Review tab and merge reviewed ranges into the base. Saved in .aglit/repo.yaml.',
      status: branches.error ?? (branches.file ? `${branches.integration} → ${branches.base}` : `Defaults: ${branches.integration} → ${branches.base ?? 'master'} (no .aglit/repo.yaml yet)`),
      body: <div className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1"><span className="text-[var(--aglit-color-secondary)]">Integration branch</span>
            <input className={input} value={draft?.integration ?? ''} spellCheck={false} autoCapitalize="off" onChange={event => setDraft(value => ({ base: value?.base ?? '', integration: event.target.value }))} /></label>
          <label className="space-y-1"><span className="text-[var(--aglit-color-secondary)]">Base branch</span>
            <input className={input} value={draft?.base ?? ''} spellCheck={false} autoCapitalize="off" onChange={event => setDraft(value => ({ integration: value?.integration ?? '', base: event.target.value }))} /></label>
        </div>
        {branches.pending && <p className="text-[var(--aglit-color-secondary)]">Published on origin: {branches.pending.integration} → {branches.pending.base ?? 'master'}. This checkout reads it after the next sync.</p>}
      </div>,
      actions: <button type="button" className={small} disabled={!!busy || !branchesChanged} onClick={() => void saveBranches()}
        title="Publishes .aglit/repo.yaml to the integration branch with commit-owned-paths. The checkout's branch is not moved.">{busy === 'branches' ? 'Publishing…' : 'Save branches'}</button> },
    { id: 'git', title: 'Git access', ok: r.git_access.ok,
      what: 'This computer reaches origin with its own Git credential. Private keys are not copied between computers.',
      status: r.git_access.ok ? 'origin answers' : r.git_access.detail ?? 'origin did not answer',
      agent: 'Git on this computer cannot reach origin. Check this OS account’s SSH config or credential helper (docs/development/git-onboarding.md); do not copy keys between computers.' },
    { id: 'guards', title: 'Git guards', ok: r.guards.ok,
      what: 'Hooks that refuse a branch move that would leave files stale, require a review guide in commit messages, and check pushes to the base.',
      status: r.guards.ok ? `Installed: ${r.guards.detail}` : r.guards.detail ?? 'Not installed',
      agent: 'Install the shared-checkout Git guards: sh scripts/dev/install-git-guards.sh in the checkout. If a hook is not ours, merge it by hand instead of overwriting it.' },
    { id: 'integration', title: 'Integration branch', ok: r.integration_branch.ok && r.integration_branch.on_branch,
      what: `origin has ${branches.integration} and this checkout is on it, so agents publish to it and Sync works.`,
      status: !r.integration_branch.ok ? `origin has no ${branches.integration}${r.integration_branch.from_last_fetch ? ' as of the last fetch' : ' yet'}` : r.integration_branch.on_branch ? `On ${branches.integration}` : `Checkout is on ${branches.current_branch ?? 'a detached HEAD'}`,
      agent: `Create ${branches.integration} on origin from ${branches.base ?? 'master'} if missing (non-forced push of the base tip), then bring this checkout onto ${branches.integration} without losing anyone's local edits (advance-shared-checkout.cjs, never checkout -f, reset or stash).` },
    { id: 'dev', title: 'Dev hot reload', ok: dev.ok,
      what: 'This computer’s Dev runtime builds this checkout from source, so edits show up in the Dev app as agents save them.',
      status: !dev.builds_checkout ? 'No Dev runtime on this computer builds this checkout'
        : dev.state === 'building' ? 'Building…' : dev.serving === 'committed' ? `Serving committed ${short(dev.commit)}: the working tree failed to build` : dev.state === 'failed' ? 'Build failed' : 'Serving the working tree',
      agent: 'Start or repair the Dev runtime for this checkout (scripts/dev/watch-computer-use.cjs via the private Dev runtime service) and verify an owned reversible edit reaches the Dev app through hot reload.',
      body: dev.detail && !dev.ok ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[var(--aglit-color-raised)] p-2 font-mono text-[11px]">{dev.message ? `${dev.message}\n` : ''}{dev.detail}</pre> : undefined,
      actions: dev.builds_checkout ? <button type="button" className={small} disabled={!!busy || dev.watching === false} onClick={() => void rebuild()}>{busy === 'rebuild' ? 'Requesting…' : 'Rebuild Dev'}</button> : undefined },
    { id: 'pipelines', title: 'Package Pipelines', ok: r.pipelines.ok,
      what: 'Each package’s .aglit/pipelines.yaml builds and deploys from the branch on your devices. Register them on the Pipelines tab.',
      status: r.pipelines.ok ? `${r.pipelines.files.length} package(s) committed` : 'No .aglit/pipelines.yaml committed',
      agent: 'Commit .aglit/pipelines.yaml for the packages that build or deploy (docs/agent-guidance/package-pipelines.md), then register the repository on the Pipelines tab.',
      actions: <button type="button" className={small} onClick={() => onOpenView?.('Pipelines')}>Open Pipelines</button> },
    { id: 'sync', title: 'Regular syncs', ok: automation.auto_sync ? true : null,
      what: `Every 15 minutes, this computer syncs ${branches.integration} from ${branches.base ?? 'master'} when the preview has no conflicts. Conflicts wait for you on the Review tab.`,
      status: automation.last_auto_sync ? `Last sync ${when(automation.last_auto_sync.at)}: ${automation.last_auto_sync.message}` : '',
      actions: <Toggle label="Sync automatically" on={automation.auto_sync} disabled={!!busy} onChange={value => void setAutoSync(value)} /> },
    { id: 'stress', title: 'Load test for concurrent changes', ok: stressOk,
      what: 'Simulated agents publish from one shared checkout in a throwaway repository while this checkout and the Dev API are loaded read-only. It stops early if memory runs low. About a minute.',
      status: !r.stress ? 'Not run yet' : r.stress.state === 'passed' ? `Passed ${when(r.stress.finished)}`
        : `${r.stress.state === 'failed' ? 'Failed' : r.stress.state} ${when(r.stress.finished)}${r.stress.message ? ` · ${r.stress.message}` : ''}`,
      body: stress && <StressResult run={stress} />,
      actions: <button type="button" className={small} disabled={!!busy} onClick={() => void stressTest()}>{busy === 'stress' ? 'Running…' : 'Try'}</button> },
  ];
  const required = steps;
  const done = steps.filter(step => step.ok === true).length;
  const open = steps.filter(step => step.ok === false && step.agent);

  return <>
    <section className="space-y-3 rounded-lg border border-[var(--aglit-color-border)] p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-base font-semibold">Dev swarm setup</h2>
          <p className="max-w-2xl text-sm text-[var(--aglit-color-secondary)]">
            Many agents edit this checkout at once and publish to <span className="font-mono">{branches.integration}</span>. The Review tab shows what landed, keeps it in sync with <span className="font-mono">{branches.base ?? 'master'}</span> and merges what you approve.
            Finish the steps below once per project computer.
          </p>
        </div>
        <button type="button" className={small} aria-label="Refresh setup" title="Refresh" disabled={!!busy} onClick={reload}><RefreshCw size={13} aria-hidden="true" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="h-2 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-[var(--aglit-color-raised)]" role="progressbar" aria-valuemin={0} aria-valuemax={required.length} aria-valuenow={done} aria-label="Setup progress">
          <div className="h-full rounded-full bg-[var(--aglit-color-success)]" style={{ width: `${Math.round(done / Math.max(required.length, 1) * 100)}%` }} />
        </div>
        <span className="text-sm">{done} of {required.length} ready</span>
        {onStartProjectChat && <button type="button" className={primary} disabled={!!busy || !open.length}
          onClick={() => void startChat(setupBrief(path, setup, steps, true))}>
          {busy === 'chat' ? 'Starting chat…' : 'Set up dev swarm'}
        </button>}
      </div>
      {notice && !notice.step && <p role="status" className="text-sm">{notice.text}</p>}
    </section>
    <ol className="space-y-2">
      {steps.map((step, index) => <li key={step.id} className="flex gap-3 rounded-lg border border-[var(--aglit-color-border)] p-3">
        <StepMark ok={step.ok} index={index + 1} />
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold">{step.title}</p>
            <p className="text-[var(--aglit-color-secondary)]">{step.what}</p>
            {step.status && <p className={`break-words ${step.ok === false ? 'text-[var(--aglit-color-danger)]' : ''}`}>{step.status}</p>}
            {step.body}
            {notice?.step === step.id && <p role="status">{notice.text}</p>}
          </div>
          {(step.actions || step.ok === false && step.agent && onStartProjectChat) && <div className="flex shrink-0 flex-wrap items-center gap-2">
            {step.actions}
            {step.ok === false && step.agent && onStartProjectChat && <button type="button" className={small} disabled={!!busy}
              title="Opens a chat with a request to fix this step" onClick={() => void startChat(setupBrief(path, setup, [step]), step.id)}>{busy === `chat:${step.id}` ? 'Starting…' : 'Fix'}</button>}
          </div>}
        </div>
      </li>)}
    </ol>
  </>;
}

function StepMark({ ok, index }: { ok: boolean | null; index: number }) {
  const tone = ok === true ? 'bg-[var(--aglit-color-success)] text-white' : ok === false ? 'bg-[var(--aglit-color-danger)] text-white' : 'bg-[var(--aglit-color-raised)] text-[var(--aglit-color-secondary)]';
  return <span aria-label={ok === true ? 'Done' : ok === false ? 'Needs work' : 'Optional'} className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${tone}`}>
    {ok === true ? <Check size={13} aria-hidden="true" /> : ok === false ? <X size={13} aria-hidden="true" /> : index ? index : <Circle size={10} aria-hidden="true" />}
  </span>;
}

function Toggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange(value: boolean): void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
    className="inline-flex min-h-10 items-center gap-2 rounded-md px-2 hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50">
    <span className={`relative inline-block h-5 w-9 rounded-full transition-colors ${on ? 'bg-[var(--aglit-color-success)]' : 'bg-[var(--aglit-color-border)]'}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </span>
    <span>{on ? 'On' : 'Off'}</span>
  </button>;
}
