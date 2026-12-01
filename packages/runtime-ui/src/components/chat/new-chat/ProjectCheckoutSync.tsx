import { createProjectReadCache, projectReadScope, useProjectReadScope } from './project-read-cache';
// Project page checkout panel: sync the integration branch with its base
// (preview first), hand conflicts to an agent that leases only those files,
// flag stale files, and show what the Dev runtime is serving.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { ReviewChatProgress, type StartReviewChat } from './ReviewChatProgress';

type Conflict = { path: string; reason: string; kind: 'merge' | 'local' | 'lease' };
type Status = {
  branch?: string;
  head: string;
  base_branch: string;
  integration_branch: string;
  base_tip?: string;
  integration_tip?: string;
  behind_base: number;
  behind_integration: number;
  unpublished: number;
  integration_ahead_of_base: number;
  local_changes: number;
  auto_resolved?: { path: string; reason: string }[];
  preview?: { updates: number; merged_local: number; auto_resolved?: { path: string; reason: string }[]; conflicts: Conflict[] };
  stale: { path: string; commit: string }[];
  leases: { id: string; paths: string[]; owner: string; reason: string; expires_at: string }[];
  resolve_tooling: boolean;
  dev_runtime?: { state: string; serving?: string; commit?: string; message?: string; detail?: string; at?: string; watching: boolean };
  fetch_error?: string;
  origin_url?: string;
};

// The Pipelines view offers to register this project's package Pipelines when
// the device has none for it (management/pipelines/remote-browser.mts).
export type ProjectPipelineSource = { deviceId: string; repositoryUrl: string; branch: string; name: string };
const pipelineSourceEvent = 'aglit:project-pipeline-source';
function publishPipelineSource(source: ProjectPipelineSource | null) {
  const host = window as unknown as { __aglitProjectPipelineSource?: ProjectPipelineSource | null };
  if (JSON.stringify(host.__aglitProjectPipelineSource ?? null) === JSON.stringify(source)) return;
  host.__aglitProjectPipelineSource = source;
  window.dispatchEvent(new Event(pipelineSourceEvent));
}
type SyncResult = { auto_resolved?: { path: string; reason: string }[]; synced: boolean; pushed: boolean; push_error?: string; head?: string; previous_head?: string; merging?: string; conflicts: Conflict[] };

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string;
  onStartProjectChat?: StartReviewChat;
  /** Setup tab: Dev runtime, stress test and the rest of the dev swarm setup. */
  onOpenSetup?(): void;
  /** Shown inside the Merge features steps: no card of its own. */
  inStep?: boolean;
};

const small = 'min-h-9 rounded-md border border-[var(--aglit-color-border)] px-3 text-xs font-medium hover:bg-[var(--aglit-color-raised)] disabled:opacity-50';
const short = (sha?: string) => sha ? sha.slice(0, 8) : '—';

function resolvePrompt(status: Status, conflicts: Conflict[], ref: string) {
  return [
    `Resolve the sync conflicts in this project checkout so ${status.integration_branch} contains ${ref}, without pausing other agents.`,
    'Read docs/agent-guidance/shared-checkout-concurrency.md first. Other agents keep editing this checkout while you work; touch only the conflicting files.',
    `1. Lease only these paths: node scripts/dev/path-lease.cjs acquire --owner "<this chat>" --reason "Sync from ${ref}" -- <paths>. Keep the lease ID.`,
    `2. For each path, write the resolved committed content to a scratch file outside the checkout (it must not contain anyone's uncommitted work) and, where the file has local edits, a second scratch file that keeps the owner's local edits on top.`,
    `3. Preview, then apply: node scripts/dev/advance-shared-checkout.cjs --merge ${ref} --lease <id> --resolve <path>=<file> [--resolve-local <path>=<file>] --dry-run, then the same command without --dry-run. It only updates a file if nobody changed it since the preview.`,
    `4. Push ${status.integration_branch} non-forced. If the push is refused, merge origin/${status.integration_branch} the same way and push again. Never force-push, rebase or reset.`,
    '5. Release the lease (node scripts/dev/path-lease.cjs release <id>) even if a step failed, and report the merge commit and each file you resolved.',
    'Start your final message with Resolution resolved: only if the checkout is no longer conflicting, otherwise Resolution still conflicting:. Use plain text, not a heading, then explain what happened.',
    '',
    'Conflicting paths:',
    ...conflicts.map(conflict => `- ${JSON.stringify(conflict.path)} (${conflict.kind}: ${conflict.reason})`),
  ].join('\n');
}

// Last status per project computer and path, so returning to the tab (or a
// brief device reconnect) shows the checkout at once while it refreshes.
const statusCache = createProjectReadCache<Status>();
import.meta.hot?.dispose(() => statusCache.dispose());

const pill = 'inline-flex items-center rounded-full bg-[var(--aglit-color-raised)] px-2 py-0.5 text-[11px] text-[var(--aglit-color-secondary)]';

export function ProjectCheckoutSync(props: Props) {
  const scope = useProjectReadScope();
  return <ScopedProjectCheckoutSync key={scope} {...props} authScope={scope} />;
}

function ScopedProjectCheckoutSync({ employeeId, deviceId, teamId, path, onStartProjectChat, onOpenSetup, inStep, authScope }: Props & { authScope: number }) {
  const cacheKey = JSON.stringify([employeeId, deviceId, teamId, path]);
  const [cached, setCached] = useState<{ key: string; status: Status | undefined }>(() => ({ key: cacheKey, status: statusCache.get(authScope, cacheKey) }));
  const status = cached.key === cacheKey ? cached.status : statusCache.get(authScope, cacheKey);
  const setStatus = (value: Status | undefined) => {
    if (authScope !== projectReadScope()) return;
    if (value) statusCache.set(authScope, cacheKey, value); else statusCache.delete(authScope, cacheKey);
    setCached({ key: cacheKey, status: value });
  };
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'refresh' | 'sync' | 'resolve'>('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<SyncResult>();
  const [refresh, setRefresh] = useState(0);
  const [resolutionChat, setResolutionChat] = useState<string>();
  const refreshAfterResolution = useCallback(() => {
    setResult(undefined);
    setRefresh(value => value + 1);
  }, []);
  const inFlight = useRef(false);

  useEffect(() => {
    publishPipelineSource(deviceId && status?.origin_url
      ? { deviceId, repositoryUrl: status.origin_url, branch: status.integration_branch, name: path.split(/[\\/]/).filter(Boolean).pop() ?? 'this project' }
      : null);
  }, [deviceId, path, status?.origin_url, status?.integration_branch]);
  useEffect(() => () => publishPipelineSource(null), []);

  const call = async (action: string, reason: string, extra: Record<string, unknown> = {}) => {
    const reply = await p1_systemTools.system({
      action, employee_id: employeeId, path, ...(teamId ? { team_id: teamId } : {}), ...extra,
    } as Parameters<typeof p1_systemTools.system>[0], reason, {
      employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false,
    });
    if (!reply.success) {
      const message = reply.error ? String(reply.error) : '';
      // Computers on an older build reject the action name in schema validation.
      if (/Invalid arguments for p1_system action/.test(message)) throw Error('Update Aglit on the project computer to sync and check this checkout from here.');
      throw Error(message ? message.replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
    }
    return reply.data as Record<string, unknown> | undefined;
  };

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const data = await call('inspect_dev_swarm_checkout', 'Read project checkout status');
        if (!current || authScope !== projectReadScope()) return;
        setStatus(data?.checkout_status as Status | undefined);
        setError('');
      } catch (failure) {
        if (!current || authScope !== projectReadScope()) return;
        setStatus(undefined);
        if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t read the checkout.');
      } finally {
        if (current && authScope === projectReadScope()) timer = setTimeout(() => void load(), 60_000);
      }
    };
    void load();
    return () => { current = false; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authScope, employeeId, deviceId, teamId, path, refresh]);

  const run = async (kind: typeof busy, work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setNotice('');
    try { await work(); } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : 'That didn’t work.');
    } finally {
      inFlight.current = false;
      setBusy('');
    }
  };

  const sync = () => run('sync', async () => {
    const data = await call('sync_dev_swarm_checkout', `Sync ${status?.integration_branch} with ${status?.base_branch}`,
      status?.base_tip ? { commit_sha: status.base_tip } : {});
    const outcome = data?.checkout_sync as SyncResult | undefined;
    setResult(outcome);
    if (outcome?.synced) setNotice(outcome.push_error ? `Synced locally; push refused: ${outcome.push_error}`
      : outcome.head === outcome.previous_head ? 'Already up to date.' : `Synced to ${short(outcome.head)}${outcome.pushed ? ' and pushed' : ''}.`);
    setRefresh(value => value + 1);
  });

  const conflicts = result?.conflicts.length ? result.conflicts : status?.preview?.conflicts ?? [];
  const conflictRef = result?.merging ?? `origin/${status?.base_branch ?? 'master'}`;
  const resolve = () => run('resolve', async () => {
    if (!status || !onStartProjectChat) return;
    await onStartProjectChat(path, resolvePrompt(status, conflicts, conflictRef), 'Resolve sync conflicts', setResolutionChat, 'review');
  });
  if (!status) return error ? <p role="alert" className="text-xs text-[var(--aglit-color-secondary)]">Checkout status unavailable: {error}</p>
    : <div aria-hidden="true" className="h-[74px] animate-pulse rounded-lg bg-[var(--aglit-color-raised)]" />;
  const onIntegration = status.branch === status.integration_branch;
  const dev = status.dev_runtime;
  const upToDate = onIntegration && !status.behind_base && !status.behind_integration;
  const devTone = dev && (dev.state === 'failed' || dev.serving === 'committed') ? 'bg-[var(--aglit-color-danger)]' : dev?.state === 'building' ? 'bg-[var(--aglit-color-warning)]' : 'bg-[var(--aglit-color-success)]';
  return <section aria-label="Checkout" className={inStep ? 'space-y-2 text-xs' : 'space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-3 text-xs'}>
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm"><span className="font-semibold">{status.branch ?? 'Detached HEAD'}</span>{' '}
          <code className="text-[var(--aglit-color-secondary)]">{short(status.head)}</code></p>
        <div className="flex flex-wrap gap-1">
          <span className={pill}>{status.behind_base ? `${status.behind_base} behind ${status.base_branch}` : `up to date with ${status.base_branch}`}</span>
          {status.behind_integration > 0 && <span className={pill}>{status.behind_integration} behind origin</span>}
          {status.unpublished > 0 && <span className={pill}>{status.unpublished} unpublished</span>}
          {status.local_changes > 0 && <span className={pill}>{status.local_changes} local changes</span>}
        </div>
      </div>
      <button type="button" className={small} aria-label="Refresh checkout status" title="Refresh" disabled={!!busy} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={13} aria-hidden="true" /></button>
      {onIntegration && <button type="button" className={`${small} ${upToDate ? '' : 'border-transparent bg-[var(--aglit-color-primary)] font-semibold text-[var(--aglit-color-on-primary)]'}`}
        disabled={!!busy || upToDate || !!status.fetch_error} onClick={() => void sync()}
        title="Merges origin, then the base, into this checkout. Other agents keep working; conflicting committed files keep this branch’s version.">
        {busy === 'sync' ? 'Syncing…' : upToDate ? 'Up to date' : `Sync from ${status.base_branch}`}
      </button>}
    </div>
    {error && <p role="status" className="text-[var(--aglit-color-secondary)]">Reconnecting to the project computer… showing the last status.</p>}
    {!onIntegration && <p className="text-[var(--aglit-color-secondary)]">Sync is available when this checkout is on {status.integration_branch}.</p>}
    {status.fetch_error && <p role="alert" className="text-[var(--aglit-color-danger)]">Couldn’t fetch from origin: {status.fetch_error}</p>}
    {onIntegration && status.preview && !upToDate && !conflicts.length && <p className="text-[var(--aglit-color-secondary)]">
      Sync brings in {status.preview.updates} file(s){status.preview.merged_local ? `, ${status.preview.merged_local} merged with local edits` : ''}.
    </p>}
    {(result?.auto_resolved?.length || status.auto_resolved?.length || status.preview?.auto_resolved?.length) ? <details>
      <summary className="cursor-pointer font-semibold">Kept branch content for merge conflicts</summary>
      <ul className="mt-1 space-y-0.5">{(result?.auto_resolved?.length ? result.auto_resolved : status.auto_resolved?.length ? status.auto_resolved : status.preview?.auto_resolved ?? []).map(item =>
        <li key={item.path} className="break-all"><code>{item.path}</code> — {item.reason}</li>)}</ul>
    </details> : null}
    {conflicts.length > 0 && <div className="space-y-2 rounded-md bg-[var(--aglit-color-raised)] p-2">
      <p className="font-semibold">{conflicts.length} file(s) need a resolution before {conflictRef} can merge</p>
      <ul className="space-y-0.5 font-mono">{conflicts.slice(0, 20).map(conflict => <li key={conflict.path} className="break-all">{conflict.path} <span className="font-sans text-[var(--aglit-color-secondary)]">({conflict.reason})</span></li>)}</ul>
      {!resolutionChat && (onStartProjectChat && status.resolve_tooling
        ? <button type="button" className={small} disabled={!!busy} onClick={() => void resolve()}>{busy === 'resolve' ? 'Starting chat…' : 'Resolve with agent'}</button>
        : <p className="text-[var(--aglit-color-secondary)]">Resolve these in a chat on the project computer.</p>)}
      <p className="text-[var(--aglit-color-secondary)]">The agent leases only these files; everyone else keeps committing.</p>
    </div>}
    {resolutionChat && <ReviewChatProgress key={resolutionChat} employeeId={employeeId} deviceId={deviceId} sessionId={resolutionChat} kind="resolution" onResult={refreshAfterResolution} />}
    {status.leases.length > 0 && <div>
      <p className="font-semibold">Sync in progress</p>
      {status.leases.map(lease => <p key={lease.id} className="break-all text-[var(--aglit-color-secondary)]">{lease.owner}: {lease.paths.slice(0, 5).join(', ')}{lease.paths.length > 5 ? ` +${lease.paths.length - 5}` : ''} (until {new Date(lease.expires_at).toLocaleTimeString()})</p>)}
    </div>}
    {status.stale.length > 0 && <details>
      <summary className="cursor-pointer font-semibold text-[var(--aglit-color-danger)]">{status.stale.length} file(s) undo a recent commit</summary>
      <p className="mt-1 text-[var(--aglit-color-secondary)]">These files on disk match the version before the listed commit, so committing them would revert it. Restore them from {status.branch ?? 'HEAD'} unless that is intended.</p>
      <ul className="mt-1 space-y-0.5 font-mono">{status.stale.slice(0, 30).map(file => <li key={file.path} className="break-all">{file.path} <span className="text-[var(--aglit-color-secondary)]">← {short(file.commit)}</span></li>)}</ul>
    </details>}
    {dev && (dev.state === 'failed' || dev.serving === 'committed' || !dev.watching) && <p className="flex flex-wrap items-center gap-2 border-t border-[var(--aglit-color-border)] pt-2">
      <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${devTone}`} />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">Dev runtime</span>{' '}
        <span className="text-[var(--aglit-color-danger)]">{dev.serving === 'committed' ? `serving committed ${short(dev.commit)} (working tree failed)` : dev.state === 'failed' ? 'build failed' : 'watcher restarting'}</span>
      </span>
      {onOpenSetup && <button type="button" className={small} onClick={onOpenSetup}>Details in Setup</button>}
    </p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
