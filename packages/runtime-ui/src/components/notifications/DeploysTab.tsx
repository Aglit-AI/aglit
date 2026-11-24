// Notifications → Deploys: per project, who is working in it, Merge features (a
// coordinator chat gets every chat into a mergeable state and reports for review)
// and Release features (the existing Pipelines page, with every gate it enforces),
// plus the recent Pipeline runs.
import { useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { GitMerge, Rocket } from 'lucide-react';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import { p1_systemTools } from '../../generated/tool-client';
import { executeTool } from '../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { startMergeCoordinator } from '../chat/new-chat/mergeCoordinator';
import { navigateToRemoteScopedChatSession } from '../../utils/remoteScopedNavigation';
import { ChatInputPanel } from '../chat/shared/ChatInputPanel';
import { useAttachmentStorageKey } from '../../stores/attachmentStore';
import { notificationComposerClass, notificationComposerProps } from './ChatScreenStage';

type Computer = { deviceId: string; employeeId: string; name: string };
type Project = Computer & { key: string; projectName: string; path: string };
type ProjectChat = { employee_id: string; session_id: string; state: string; title?: string; started_at?: string; updated_at?: string; is_current?: boolean };
type RunRow = { key: string; pipeline: string; status: string; commit?: string; at?: string; deviceId: string };

const hidden = (computer: Computer) => ({ employeeId: computer.employeeId, deviceId: computer.deviceId,
  userInitiated: true, source: 'user' as const, userHidden: true, persistExecution: false });
const stateLabel: Record<string, string> = { awaiting_input: 'Needs you', running: 'Working', completed: 'Done' };
const ago = (value?: string) => {
  const ms = value ? Date.now() - Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return '';
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : minutes < 2880 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
};
const lastProjectKey = 'aglit.notifications.deploys.project';
const row = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

export function DeploysTab() {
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
  const [selectedKey, setSelectedKey] = useState<string | undefined>(() => {
    try { return localStorage.getItem(lastProjectKey) ?? undefined; } catch { return undefined; }
  });
  const choose = (key: string) => {
    setSelectedKey(key);
    try { localStorage.setItem(lastProjectKey, key); } catch { /* remembered for this visit only */ }
  };
  const selected = projects.find(project => project.key === selectedKey) ?? projects[0];

  const histories = useQueries({ queries: computers.map(computer => ({
    queryKey: ['deploys-runs', identity.key, computer.deviceId, computer.employeeId],
    enabled, staleTime: 30_000, retry: false,
    queryFn: async (): Promise<RunRow[]> => {
      const result = await executeTool({ toolName: 'p1_pipeline', args: { action: 'list' }, ...hidden(computer),
        x_aglit_ai_tool_reason: 'Show recent Pipeline runs', x_aglit_ai_risk_score: 0 } as Parameters<typeof executeTool>[0]);
      const data = result.data as { pipelines?: unknown } | undefined;
      const pipelines = result.success && Array.isArray(data?.pipelines) ? data.pipelines as Array<Record<string, any>> : [];
      return pipelines.flatMap(pipeline => {
        const run = pipeline.currentRun;
        return run && typeof run.status === 'string' ? [{ key: `${computer.deviceId}:${pipeline.id}:${run.id}`,
          pipeline: String(pipeline.name || pipeline.packagePath || pipeline.id), status: run.status,
          commit: typeof run.sourceCommit === 'string' ? run.sourceCommit.slice(0, 10) : undefined,
          at: run.updatedAt || run.completedAt || run.createdAt, deviceId: computer.deviceId }] : [];
      });
    },
  })) });
  const runs = histories.flatMap(query => query.data ?? [])
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0)).slice(0, 8);

  if (!computers.length) return <p className="py-6 text-center text-sm text-[var(--aglit-color-secondary)]">No connected computers.</p>;
  return <div className="space-y-5 py-2">
    <section aria-label="Projects" className="space-y-1">
      {loadingProjects && !projects.length && <p role="status" className="px-3 text-sm text-[var(--aglit-color-secondary)]">Loading projects…</p>}
      {!loadingProjects && !projects.length && <p className="px-3 text-sm text-[var(--aglit-color-secondary)]">No projects on your computers.</p>}
      {projects.length > 1 && <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {projects.map(project => <button key={project.key} type="button" aria-pressed={project.key === selected?.key}
          onClick={() => choose(project.key)}
          className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium ${project.key === selected?.key
            ? 'border-[var(--aglit-color-text)] text-[var(--aglit-color-text)]' : 'border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)]'}`}>
          {project.projectName}{computers.length > 1 ? ` · ${project.name}` : ''}
        </button>)}
      </div>}
      {selected && <ProjectDeploys key={selected.key} project={selected} identityKey={identity.key} />}
    </section>
    <section aria-label="Recent Pipeline runs" className="space-y-1">
      <h3 className="px-3 text-xs font-semibold uppercase tracking-wide text-[var(--aglit-color-secondary)]">Recent runs</h3>
      {!runs.length && <p className="px-3 text-sm text-[var(--aglit-color-secondary)]">
        {histories.some(query => query.isPending && query.fetchStatus !== 'idle') ? 'Loading runs…' : 'No Pipeline runs yet.'}</p>}
      {runs.map(run => <a key={run.key} className={row}
        href={`/projects?view=pipelines&pipelineDeviceId=${encodeURIComponent(run.deviceId)}`} onClick={event => { event.preventDefault(); openPipelines(run.deviceId); }}>
        <span className="min-w-0 flex-1 truncate">{run.pipeline}</span>
        {run.commit && <code className="text-xs text-[var(--aglit-color-secondary)]">{run.commit}</code>}
        <span className="text-xs text-[var(--aglit-color-secondary)]">{run.status} {ago(run.at)}</span>
      </a>)}
    </section>
  </div>;
}

/** Opens the existing Pipelines page, where promotion keeps every gate and approval. */
function openPipelines(deviceId?: string) {
  const url = new URL(window.location.href);
  url.searchParams.set('settings', 'pipelines');
  if (deviceId) url.searchParams.set('deviceId', deviceId); else url.searchParams.delete('deviceId');
  window.history.pushState(window.history.state, '', url.pathname + url.search + url.hash);
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
}

function ProjectDeploys({ project, identityKey }: { project: Project; identityKey: string }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attachmentKey = useAttachmentStorageKey(`deploys-${project.key}`, project.deviceId);
  const roster = useQuery({
    queryKey: ['deploys-roster', identityKey, project.deviceId, project.employeeId, project.path],
    staleTime: 20_000, retry: false,
    queryFn: async (): Promise<ProjectChat[]> => {
      const result = await p1_systemTools.system({ action: 'list_project_chats', employee_id: project.employeeId, path: project.path } as unknown as
        Parameters<typeof p1_systemTools.system>[0], 'List project chats', hidden(project));
      const chats = (result.data as { project_chats?: { chats?: ProjectChat[] } } | undefined)?.project_chats?.chats;
      if (!result.success || !Array.isArray(chats)) throw Error('Update Aglit on this computer to see its project chats.');
      return chats.filter(chat => !chat.is_current);
    },
  });
  const merge = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await startMergeCoordinator({ employeeId: project.employeeId, deviceId: project.deviceId, path: project.path, note }); setNote(''); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t start the merge chat.'); }
    finally { setBusy(false); }
  };
  const chats = roster.data ?? [];
  return <div className="space-y-3 rounded-2xl border border-[var(--aglit-color-border)] p-3">
    <div>
      {roster.isPending && <p role="status" className="px-1 text-sm text-[var(--aglit-color-secondary)]">Loading chats…</p>}
      {roster.isError && <p role="alert" className="px-1 text-sm text-[var(--aglit-color-danger)]">{roster.error.message}</p>}
      {roster.isSuccess && !chats.length && <p className="px-1 text-sm text-[var(--aglit-color-secondary)]">No chats worked in this project today.</p>}
      {chats.slice(0, 6).map(chat => <a key={chat.session_id} className={row}
        href={buildEmployeeChatPath(chat.employee_id, { sessionId: chat.session_id, deviceId: project.deviceId })}
        onClick={event => { event.preventDefault(); navigateToRemoteScopedChatSession(chat.session_id, { mode: 'text', employeeId: chat.employee_id, deviceId: project.deviceId }); }}>
        <span className="min-w-0 flex-1 truncate">{chat.title || 'Untitled chat'}</span>
        <span className={`text-xs ${chat.state === 'awaiting_input' ? 'font-medium text-[var(--aglit-color-text)]' : 'text-[var(--aglit-color-secondary)]'}`}>
          {stateLabel[chat.state] ?? chat.state} {ago(chat.updated_at)}</span>
      </a>)}
      {chats.length > 6 && <p className="px-3 text-xs text-[var(--aglit-color-secondary)]">and {chats.length - 6} more</p>}
    </div>
    <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} sessionId={`deploys-${project.key}`}
      attachmentStorageKey={attachmentKey} followUpMessage={note} onMessageChange={setNote}
      allowAppCapture={false} allowAudioCapture={false} allowVideoCapture={false} allowSketchCapture={false} allowCameraCapture={false}
      suggestedFollowUps={note.trim() ? undefined : ['Merge features']}
      onSendClick={() => void merge()} followUpDisabled={busy} isLoadingOverride={busy}
      placeholder="Merge features — optional note for the coordinator" /></div>
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 text-xs text-[var(--aglit-color-secondary)]">
        <GitMerge size={12} className="mr-1 inline -translate-y-px" aria-hidden="true" />
        Merge asks these chats to commit and push, then reports to you. Nothing pauses.
      </p>
      <button type="button" onClick={() => openPipelines()}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-3 text-xs font-medium hover:bg-[var(--aglit-color-raised)]">
        <Rocket size={13} aria-hidden="true" />Release features
      </button>
    </div>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </div>;
}
