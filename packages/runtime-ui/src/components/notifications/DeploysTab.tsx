// Notifications → Deploys: pick a project, then Merge features (its Review tab: freeze,
// review, verify each feature) or Release features (its Pipelines tab, with every gate). Below, each Pipeline
// step reads like its phone notification: "Pipeline · step succeeded", newest first.
import { useEffect, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Check, ChevronRight, Circle, GitMerge, Loader2, Rocket, X } from 'lucide-react';
import { p1_systemTools } from '../../generated/tool-client';
import { executeTool } from '../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { useWebChatDockStore } from '../../stores/webChatDockStore';
import { ProjectPickerButton } from '../chat/new-chat/NewChatProjectCard';
import { readLastUsedProject, rememberLastUsedProject } from '../chat/new-chat/useNewChatProjectDirectory';

type Computer = { deviceId: string; employeeId: string; name: string };
type Project = Computer & { key: string; projectName: string; path: string };
type StepRow = { key: string; title: string; outcome: 'succeeded' | 'failed' | 'running' | 'waiting';
  detail?: string; commit?: string; at?: string; deviceId: string; computer: string };

const hidden = (computer: Computer) => ({ employeeId: computer.employeeId, deviceId: computer.deviceId,
  userInitiated: true, source: 'user' as const, userHidden: true, persistExecution: false });
const time = (value?: string) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
};
const outcomeOf = (status: string): StepRow['outcome'] | null =>
  status === 'succeeded' ? 'succeeded' : status === 'failed' || status === 'interrupted' ? 'failed'
    : status === 'running' || status === 'preparing' ? 'running' : status === 'blocked' || status === 'queued' ? 'waiting' : null;
const verb: Record<StepRow['outcome'], string> = { succeeded: 'succeeded', failed: 'failed', running: 'running', waiting: 'waiting' };
const action = 'flex min-h-14 w-full items-center gap-3 rounded-2xl border border-[var(--aglit-color-border)] px-3 py-2 text-left hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

export function DeploysTab({ onNavigate }: { onNavigate?(): void } = {}) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const computers: Computer[] = devices.flatMap(device => device.employeeId
    ? [{ deviceId: device.deviceId, employeeId: device.employeeId, name: device.deviceName?.trim() || device.deviceId }] : []);
  // Each read goes to its own computer, so readiness follows that target rather than the page's.
  const identity = useTaskQueryIdentity(computers[0]?.deviceId);
  const enabled = identity.ready && computers.length > 0;

  const catalogs = useQueries({ queries: computers.map(computer => ({
    queryKey: ['deploys-projects', identity.key, computer.deviceId, computer.employeeId],
    enabled, staleTime: 60_000, retry: false,
    queryFn: async (): Promise<Project[]> => {
      const result = await p1_systemTools.system({ action: 'get_team_projects', employee_id: computer.employeeId },
        'Load projects for Deploys', hidden(computer));
      const listed = result.success && result.data && typeof result.data === 'object' && 'team_projects' in result.data
        && Array.isArray(result.data.team_projects) ? result.data.team_projects as Array<Record<string, unknown>> : [];
      return listed.flatMap(project => {
        const path = typeof project.mountedPath === 'string' ? project.mountedPath : project.requires_mount ? undefined : project.path;
        // Underscore folders (provider accounts, credentials) are app internals, not projects to ship.
        return project.enabled === true && typeof project.name === 'string' && !project.name.startsWith('_') && typeof path === 'string' && path
          ? [{ ...computer, key: `${computer.deviceId}:${path}`, projectName: project.name, path }] : [];
      });
    },
  })) });
  const projects = catalogs.flatMap(query => query.data ?? []);
  const loadingProjects = catalogs.some(query => query.isPending && query.fetchStatus !== 'idle');
  const [selection, setSelection] = useState<{ account: typeof account; key: string }>();
  const choose = (key: string) => {
    const project = projects.find(project => project.key === key);
    if (!project) return;
    setSelection({ account, key });
    rememberLastUsedProject(account, project.deviceId, project.path);
  };
  const preferred = readLastUsedProject(account);
  const selectedKey = selection?.account === account && selection ? selection.key
    : preferred && `${preferred.deviceId}:${preferred.path}`;
  const selected = projects.find(project => project.key === selectedKey) ?? (loadingProjects ? undefined : projects[0]);

  const histories = useQueries({ queries: computers.map(computer => ({
    queryKey: ['deploys-steps', identity.key, computer.deviceId, computer.employeeId],
    enabled, staleTime: 30_000, refetchInterval: 60_000, retry: false,
    queryFn: async (): Promise<StepRow[]> => {
      const result = await executeTool({ toolName: 'p1_pipeline', args: { action: 'list' }, ...hidden(computer),
        x_aglit_ai_tool_reason: 'Show recent Pipeline steps' } as Parameters<typeof executeTool>[0]);
      const data = result.data as { pipelines?: unknown } | undefined;
      const pipelines = result.success && Array.isArray(data?.pipelines) ? data.pipelines as Array<Record<string, any>> : [];
      return pipelines.flatMap(pipeline => {
        const run = pipeline.currentRun;
        if (!run || !Array.isArray(run.commands)) return [];
        const name = String(pipeline.name || pipeline.packagePath || pipeline.id);
        const nodes: Array<{ key?: string; name?: string }> = Array.isArray(run.nodes) ? run.nodes : [];
        return (run.commands as Array<Record<string, any>>).flatMap(command => {
          const outcome = typeof command.status === 'string' ? outcomeOf(command.status) : null;
          const attempt = Array.isArray(command.attempts) ? command.attempts.at(-1) : undefined;
          if (!outcome || (outcome !== 'waiting' && !attempt)) return [];
          const step = nodes.find(node => node.key === command.key)?.name || String(command.key);
          const detail = outcome === 'failed' ? attempt?.error : outcome === 'waiting' ? command.waitReason : undefined;
          return [{ key: `${computer.deviceId}:${pipeline.id}:${run.id}:${command.key}`, title: `${name} · ${step}`, outcome,
            detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
            commit: typeof run.sourceCommit === 'string' ? run.sourceCommit.slice(0, 10) : undefined,
            at: attempt?.completedAt || attempt?.startedAt || run.updatedAt || run.createdAt,
            deviceId: computer.deviceId, computer: computer.name }];
        });
      });
    },
  })) });
  const steps = histories.flatMap(query => query.data ?? [])
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0)).slice(0, 30);

  if (!computers.length) return <p className="py-6 text-center text-sm text-[var(--aglit-color-secondary)]">No connected computers.</p>;
  return <div className="space-y-4 py-2">
    <ProjectActions projects={projects} selected={selected} loading={loadingProjects}
      showComputer={computers.length > 1} onChoose={choose} onNavigate={onNavigate} />
    <section aria-label="Pipeline steps">
      {!steps.length && <p className="py-8 text-center text-sm text-[var(--aglit-color-secondary)]">
        {histories.some(query => query.isPending && query.fetchStatus !== 'idle') ? 'Loading steps…' : 'No Pipeline steps yet.'}</p>}
      {steps.map(step => <a key={step.key} href={`/projects?settings=pipelines&deviceId=${encodeURIComponent(step.deviceId)}`}
        onClick={event => { event.preventDefault(); openPipelines(step.deviceId); }}
        className="flex gap-3 border-b border-[var(--aglit-color-border)] px-2 py-3 hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500">
        <StepIcon outcome={step.outcome} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <h3 className="min-w-0 break-words text-sm font-medium">{step.title} {verb[step.outcome]}</h3>
            {step.at && <time className="shrink-0 text-xs text-[var(--aglit-color-secondary)]" dateTime={step.at}>{time(step.at)}</time>}
          </div>
          {step.detail && <p className="mt-0.5 line-clamp-2 break-words text-xs text-[var(--aglit-color-secondary)]">{step.detail}</p>}
          <p className="mt-0.5 text-xs text-[var(--aglit-color-secondary)]">
            {[step.commit, computers.length > 1 ? step.computer : ''].filter(Boolean).join(' · ')}</p>
        </div>
      </a>)}
    </section>
  </div>;
}

function StepIcon({ outcome }: { outcome: StepRow['outcome'] }) {
  const base = 'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full';
  if (outcome === 'succeeded') return <span className={`${base} bg-[var(--aglit-color-success)] text-white`}><Check size={12} aria-label="Succeeded" /></span>;
  if (outcome === 'failed') return <span className={`${base} bg-[var(--aglit-color-danger)] text-white`}><X size={12} aria-label="Failed" /></span>;
  if (outcome === 'running') return <span className={`${base} text-[var(--aglit-color-secondary)]`}><Loader2 size={14} className="animate-spin" aria-label="Running" /></span>;
  return <span className={`${base} text-[var(--aglit-color-secondary)]`}><Circle size={12} aria-label="Waiting" /></span>;
}

/** Opens the existing Pipelines page, where promotion keeps every gate and approval. */
function openPipelines(deviceId?: string) {
  const url = new URL(window.location.href);
  url.searchParams.set('settings', 'pipelines');
  if (deviceId) url.searchParams.set('deviceId', deviceId); else url.searchParams.delete('deviceId');
  window.history.pushState(window.history.state, '', url.pathname + url.search + url.hash);
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
}

/** Opens a project page tab for the chosen project on its own computer. */
function openProject(project: Project, view: 'review' | 'pipelines') {
  const path = `/projects?${new URLSearchParams({ view, project: project.path })}`;
  window.history.pushState({ aglitRemoteRouteScope: { deviceId: project.deviceId, employeeId: null, sessionId: null } }, '', path);
  const state = window.history.state;
  window.dispatchEvent(new Event('aglit:remote-url-changed'));
  window.dispatchEvent(new PopStateEvent('popstate', { state }));
}

function ProjectActions({ projects, selected, loading, showComputer, onChoose, onNavigate }: {
  projects: Project[]; selected?: Project; loading: boolean; showComputer: boolean; onChoose(key: string): void; onNavigate?(): void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', escape, true); };
  }, [open]);
  const go = (view: 'review' | 'pipelines') => { if (!selected) return; onNavigate?.(); openProject(selected, view); };
  const label = (project: Project) => `${project.projectName}${showComputer ? ` · ${project.name}` : ''}`;
  const card = (view: 'review' | 'pipelines', Icon: typeof GitMerge, title: string, text: string) =>
    <button type="button" className={action} disabled={!selected} onClick={() => go(view)}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--aglit-color-raised)]"><Icon size={16} aria-hidden="true" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-[var(--aglit-color-secondary)]">{text}</span></span>
      <ChevronRight size={16} className="shrink-0 text-[var(--aglit-color-secondary)]" aria-hidden="true" />
    </button>;
  return <section aria-label="Project" className="space-y-3">
    <div ref={menu} className="relative min-w-0">
      <ProjectPickerButton path={selected?.path ?? null} label={selected ? label(selected) : loading ? 'Loading projects…' : 'No projects'}
        disabled={projects.length < 2} open={open} onClick={() => setOpen(value => !value)} />
      {open && <ul role="listbox" aria-label="Projects"
        className="absolute left-0 top-full z-10 mt-1 max-h-72 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-1 shadow-lg">
        {projects.map(project => <li key={project.key} role="option" aria-selected={project.key === selected?.key}>
          <button type="button" onClick={() => { onChoose(project.key); setOpen(false); }}
            className={`flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm hover:bg-[var(--aglit-color-raised)] ${project.key === selected?.key ? 'font-medium' : ''}`}>
            <span className="truncate">{label(project)}</span>
          </button>
        </li>)}
      </ul>}
    </div>
    <div className="grid gap-2">
      {card('review', GitMerge, 'Merge features', '1 Freeze code · 2 Review the code · 3 Verify each feature')}
      {card('pipelines', Rocket, 'Release features', 'Promote the merged build through Staging and Production')}
    </div>
  </section>;
}
