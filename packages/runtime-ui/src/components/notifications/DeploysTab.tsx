// Notifications → Releases: project actions, manual promotions, and recent Pipeline steps.
import { useEffect, useRef, useState } from 'react';
import { type QueryFunctionContext, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { Check, ChevronRight, Circle, GitMerge, Loader2, X } from 'lucide-react';
import { getRuntimeAPI } from '../../api/runtime-api';
import { p1_systemTools } from '../../generated/tool-client';
import { executeTool } from '../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { useWebChatDockStore } from '../../stores/webChatDockStore';
import { ProjectPickerButton } from '../chat/new-chat/NewChatProjectCard';
import { isVisibleProjectDirectory, isVisibleRegisteredProject } from '../chat/new-chat/projectDirectory';
import { readLastUsedProject, rememberLastUsedProject } from '../chat/new-chat/useNewChatProjectDirectory';

import { ReadyToRelease, readReleaseCandidates, sameReleaseCandidate, type ReleaseCandidate, type ReleasePipeline } from './ReadyToRelease';
import { pipelineNotices, type OperationalPipeline } from './operationalNotices';
import { collectBlockedPipelines } from './blockedPipelines';

type Computer = { deviceId: string; employeeId: string; name: string };
type Project = Computer & { id: string; key: string; projectName: string; path: string; pipelineComputers: Computer[]; follower?: boolean };
type PipelineStepTarget = { pipelineId: string; runId: string; stage: string; releaseComputer?: Computer };
type StepRow = PipelineStepTarget & { key: string; title: string; outcome: 'succeeded' | 'failed' | 'running' | 'waiting';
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

const retryFailedCatalog = (query: { state: { status: string } }) =>
  query.state.status === 'error' ? 60_000 : false;

function useDeployProjects(live = true, observeOnly = false) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const identity = useTaskQueryIdentity();
  const canLoadRegistry = identity.ready || Boolean(account);
  const registry = useQuery({
    queryKey: ['deploys-registered-projects', identity.key, account],
    enabled: live && canLoadRegistry, staleTime: 60_000, retry: false,
    refetchInterval: retryFailedCatalog,
    queryFn: async ({ signal }) => {
      try {
        const catalog = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_ACCOUNT_FOLDER_CATALOG, {
          input: {}, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        });
        return { groups: catalog.groups.filter(group => group.enabled && !group.deleted && isVisibleProjectDirectory(group.name)),
          memberView: false };
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        const reason = error instanceof Error ? error.message : String(error);
        console.warn('[releases] Registered project catalog unavailable', { reason, status, account, identity: identity.key });
        // The account catalog is the source owner's view: computers refuse it (403) to a team
        // member who doesn't own them. List the team projects each computer grants this
        // account instead, as the Projects picker does (get_team_projects).
        if (status === 403 || /original owner required|account projects unavailable|\(403\)/i.test(reason)) return { groups: [], memberView: true };
        throw error;
      }
    },
  });
  const groups = registry.data?.groups ?? [];
  const memberView = registry.data?.memberView === true;
  const computers = [...new Map([...groups.map(({ source }) => ({
    deviceId: source.device_id, employeeId: source.employee_id,
    name: devices.find(device => device.deviceId === source.device_id)?.deviceName?.trim() || source.device_id })),
    ...devices.flatMap(device => device.enabled !== false && device.employeeId
      ? [{ deviceId: device.deviceId, employeeId: device.employeeId, name: device.deviceName }] : [])]
    .map(computer => [JSON.stringify([computer.deviceId, computer.employeeId]), computer])).values()];
  const enabled = live && registry.isSuccess;
  const isSource = (computer: Computer) => groups.some(group =>
    group.source.device_id === computer.deviceId && group.source.employee_id === computer.employeeId);

  // Only the registered source can supply a project path. Pipeline ownership
  // is independent, so the inventory below still checks every computer.
  const sources = memberView ? computers : computers.filter(isSource);
  const catalogs = useQueries({ queries: sources.map(computer => ({
    queryKey: ['deploys-projects', identity.key, account, computer.deviceId, computer.employeeId, memberView, observeOnly],
    enabled, staleTime: 60_000, retry: false,
    refetchInterval: retryFailedCatalog,
    queryFn: async (): Promise<Project[]> => {
      const result = await p1_systemTools.system({ action: 'get_team_projects', employee_id: computer.employeeId },
        'Load projects for Releases', hidden(computer));
      const data = result.data as { team_projects?: unknown; sync_unavailable?: boolean } | undefined;
      if (!result.success || result.isError || result.deferred || !Array.isArray(data?.team_projects) || data.sync_unavailable) {
        // Watch-only roles cannot enumerate projects. An explicit role denial
        // clears this computer's cached notices without scheduling outage retries.
        if (observeOnly && memberView && result.httpStatus === 403 &&
          (result.code === 'team_role_forbidden' || result.error === 'team_role_forbidden' ||
            result.code === 'review_access_restricted' || result.error === 'review_access_restricted')) return [];
        const reason = result.error || (data?.sync_unavailable ? 'Project sync is unavailable' : 'Project catalog unavailable');
        console.warn('[releases] Project catalog unavailable', { reason, status: result.httpStatus, code: result.code,
          deviceId: computer.deviceId, employeeId: computer.employeeId, memberView });
        throw new Error(reason);
      }
      const listed = data.team_projects as Array<Record<string, unknown>>;
      return listed.flatMap(project => {
        // A member has no owner catalog naming each project's source, so a computer that
        // follows the project lists it too; its pipelines are read by project id.
        const path = typeof project.mountedPath === 'string' ? project.mountedPath
          : project.requires_mount && !memberView ? undefined : project.path;
        return project.enabled === true && typeof project.id === 'string' && typeof project.name === 'string' &&
          typeof path === 'string' && path && isVisibleProjectDirectory(path, project.name) &&
          isVisibleRegisteredProject({id: project.id, name: project.name, path, hidden: project.hidden === true, kind: typeof project.kind === 'string' ? project.kind : undefined}) &&
          (typeof project.path !== 'string' || isVisibleProjectDirectory(project.path))
          ? [{ ...computer, id: project.id, key: `${computer.deviceId}:${path}`, projectName: project.name, path, pipelineComputers: [computer],
            ...(project.requires_mount && typeof project.mountedPath !== 'string' ? { follower: true } : {}) }] : [];
      });
    },
  })) });
  const replicas = catalogs.flatMap(query => query.isError && !observeOnly ? [] : query.data ?? []);
  const projects = (memberView
    // One entry per project, preferring a computer that holds it locally over a follower.
    ? [...new Map([...replicas].sort((a, b) => Number(b.follower === true) - Number(a.follower === true))
      .map(project => [project.id, project])).values()]
    : replicas.filter(project => groups.some(group =>
      group.id === project.id && group.source.device_id === project.deviceId && group.source.employee_id === project.employeeId)))
    .map(project => ({ ...project, pipelineComputers: computers }));
  const loadingProjects = (registry.isPending && registry.fetchStatus !== 'idle')
    || catalogs.some(query => query.isPending && query.fetchStatus !== 'idle');
  const failedCatalogs = catalogs.flatMap((query, index) => query.isError ? [{ query, computer: sources[index] }] : []);
  const sourceUnavailable = failedCatalogs.length > 0;
  return { account, identity, canLoadRegistry, registry, computers, enabled, projects, loadingProjects, failedCatalogs, sourceUnavailable };
}

// Retain only enough to display a notice. A failed read must never supply
// a candidate, a permission, or a link to a previously selected run.
type ReleaseNoticeSnapshot = {
  pipelineId: string;
  controller: string;
  notice: Pick<ReturnType<typeof pipelineNotices>[number], 'kind' | 'key' | 'title' | 'deviceId' | 'requestedAt'>;
};

// Between full sweeps only the computers that last answered as a live controller are asked.
const FULL_SWEEP_MS = 10 * 60_000;
const controllerKey = (computer: Computer) => JSON.stringify([computer.deviceId, computer.employeeId]);

function pipelineInventory(project: Project, identityKey: unknown, account: unknown) {
  return {
    queryKey: ['deploys-pipelines', identityKey, account, project.id, project.pipelineComputers],
    staleTime: 30_000, retry: false,
    queryFn: async ({ signal, client, queryKey }: QueryFunctionContext) => {
      const heldIds = new Set<string>();
      const read = async (computer: Computer) => {
        const result = await executeTool({ toolName: 'p1_pipeline', args: { action: 'list', project_id: project.id }, ...hidden(computer),
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), x_aglit_ai_tool_reason: 'Read current pipeline runs' } as Parameters<typeof executeTool>[0]);
        const data = result.data as { pipelines?: unknown; deviceId?: string; projectId?: string; notice?: string;
          admissionHolds?: { repositoryId: string; reason: string }[]; permissions?: { manage?: boolean } } | undefined;
        if (!result.success || result.isError || result.deferred || data?.projectId !== project.id ||
          data.deviceId !== computer.deviceId || !Array.isArray(data.pipelines)) {
          const reason = result.success ? 'Pipeline history unavailable' : result.error || 'Pipeline history unavailable';
          console.warn('[releases] Pipeline history unavailable', { reason, status: result.httpStatus, code: result.code,
            deviceId: computer.deviceId, employeeId: computer.employeeId, projectId: project.id });
          throw new Error(reason);
        }
        if (data.notice) {
          // A former controller retains its history. Never show it or give it
          // actions. Only a live replacement for every held pipeline covers it.
          const held = data.pipelines as (ReleasePipeline & { repositoryId: string })[];
          if (!held.length || !held.every(pipeline => pipeline.id && pipeline.admissionHold &&
            data.admissionHolds?.some(hold => hold.repositoryId === pipeline.repositoryId && hold.reason === pipeline.admissionHold))) {
            throw new Error('Pipeline history unavailable');
          }
          for (const pipeline of held) heldIds.add(pipeline.id);
          return [];
        }
        return (data.pipelines as ReleasePipeline[]).map(pipeline =>
          ({ ...pipeline, releaseComputer: computer, canPromote: !pipeline.admissionHold && data.permissions?.manage === true }));
      };
      // The query key binds the account, session epoch, project and roster.
      const cached = client.getQueryData<{ snapshots: ReleaseNoticeSnapshot[]; unavailable?: boolean; sweptAt?: number;
        pipelines?: Array<{ releaseComputer: Computer; admissionHold?: unknown }> }>(queryKey);
      // Only a pipeline's controller holds its releases, so asking every team computer each
      // minute only produced refusals. Ask the live controllers; ask the rest when one of them
      // fails or stops being a controller, after an incomplete read, and every FULL_SWEEP_MS
      // to find pipelines that started on another computer.
      const liveControllers = new Set((cached?.pipelines ?? []).filter(pipeline => !pipeline.admissionHold)
        .map(pipeline => controllerKey(pipeline.releaseComputer)));
      // A computer that holds a pipeline without controlling it still supplies that
      // pipeline's row and notice, so it is asked every time too.
      const holders = new Set([...(cached?.pipelines ?? []).map(pipeline => controllerKey(pipeline.releaseComputer)),
        ...(cached?.snapshots ?? []).map(snapshot => snapshot.controller)]);
      const narrow = !cached?.unavailable && Date.now() - (cached?.sweptAt ?? 0) < FULL_SWEEP_MS
        && project.pipelineComputers.some(computer => liveControllers.has(controllerKey(computer)));
      const answers = new Map<string, PromiseSettledResult<Awaited<ReturnType<typeof read>>>>();
      const ask = async (computers: Computer[]) => {
        const settled = await Promise.allSettled(computers.map(read));
        computers.forEach((computer, index) => answers.set(controllerKey(computer), settled[index]));
      };
      await ask(narrow ? project.pipelineComputers.filter(computer => holders.has(controllerKey(computer)))
        : project.pipelineComputers);
      const swept = !narrow || [...answers].some(([key, answer]) => answer.status === 'rejected' ||
        (liveControllers.has(key) && !answer.value.some(pipeline => !pipeline.admissionHold)));
      if (narrow && swept) {
        signal.throwIfAborted();
        await ask(project.pipelineComputers.filter(computer => !answers.has(controllerKey(computer))));
      }
      const settled = project.pipelineComputers.flatMap(computer => {
        const answer = answers.get(controllerKey(computer));
        return answer ? [{ computer, answer }] : [];
      });
      const asked = settled.map(({ computer }) => computer);
      const results = settled.map(({ answer }) => answer);
      signal.throwIfAborted();
      const available = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      if (results.every(result => result.status === 'rejected')) {
        const reasons = [...new Set(results.map(result => result.status === 'rejected' && result.reason instanceof Error
          ? result.reason.message : 'Pipeline history unavailable'))];
        throw new Error(reasons.join(' · ') || 'Pipeline history unavailable');
      }
      // Retained source catalogs may be held after a controller handoff.
      // Prefer the active device without changing either device's holds.
      const pipelines = new Map<string, typeof available[number]>();
      const ambiguous = new Set<string>();
      for (const pipeline of available) {
        if (ambiguous.has(pipeline.id)) continue;
        const previous = pipelines.get(pipeline.id);
        if (previous && !previous.admissionHold && !pipeline.admissionHold) {
          pipelines.delete(pipeline.id);
          ambiguous.add(pipeline.id);
        } else if (!previous || (previous.admissionHold && !pipeline.admissionHold)) pipelines.set(pipeline.id, pipeline);
      }
      const resolved = [...pipelines.values()];
      const missingController = [...heldIds].some(id => !pipelines.has(id) || pipelines.get(id)?.admissionHold);
      // A successful empty list, a transfer or an ambiguous owner retires the
      // previous notice. Unrelated offline devices cannot resurrect it.
      const prior = cached?.snapshots ?? [];
      const failedComputers = asked.filter((_, index) => results[index].status === 'rejected');
      // Every team computer is asked, but only a pipeline's controller holds its releases.
      // One slow or outdated computer that runs no pipeline left "Some release notifications
      // couldn't be checked" up all day (Staging, 2026-12-14). A missed answer counts only
      // when it came from a known controller, or when no live controller answered at all.
      const knownControllers = new Set([...prior.map(snapshot => snapshot.controller),
        ...(cached?.pipelines ?? []).filter(pipeline => !pipeline.admissionHold)
          .map(pipeline => controllerKey(pipeline.releaseComputer))]);
      const liveController = resolved.some(pipeline => !pipeline.admissionHold);
      const missedController = failedComputers.some(computer => knownControllers.has(controllerKey(computer))) ||
        (!liveController && failedComputers.length > 0);
      const failed = new Set(failedComputers.map(controllerKey));
      const retained = prior.filter(({ pipelineId, controller }) => {
        if (ambiguous.has(pipelineId)) return false;
        const current = pipelines.get(pipelineId);
        if (!current) return failed.has(controller);
        return !current.admissionHold && controllerKey(current.releaseComputer) === controller &&
          Boolean((current as OperationalPipeline).currentRunUnavailable);
      });
      const snapshots: ReleaseNoticeSnapshot[] = [...retained];
      for (const pipeline of resolved) {
        if ((pipeline as OperationalPipeline).currentRunUnavailable) continue;
        const [notice] = pipelineNotices([pipeline as OperationalPipeline], project.deviceId, () => ({
          href: projectUrl(project, 'pipelines'), open: () => openProject(project, 'pipelines'),
        }));
        if (!notice) continue;
        const { kind, key, title, deviceId, requestedAt } = notice;
        snapshots.push({ pipelineId: pipeline.id, controller: controllerKey(pipeline.releaseComputer),
          notice: { kind, key, title, deviceId, requestedAt } });
      }
      return { snapshots, retained, pipelines: resolved, permissions: { manage: resolved.some(pipeline => pipeline.canPromote) },
        failedComputers, unavailable: missingController || ambiguous.size > 0 || missedController,
        sweptAt: swept ? Date.now() : cached?.sweptAt };
    },
  };
}
function useObservedPipelineInventory(live: boolean) {
  const { projects, identity, account, enabled, registry, loadingProjects, sourceUnavailable, failedCatalogs } = useDeployProjects(live, true);
  const queries = useQueries({ queries: projects.map(project => ({ ...pipelineInventory(project, identity.key, account),
    enabled, refetchInterval: live ? 60_000 : false as const })) });
  // An unavailable project source can hide every release on its controller.
  const checking = live && (loadingProjects || (enabled && queries.some(query => query.isPending)));
  const incomplete = registry.isError || sourceUnavailable
    || queries.some(query => query.isError || query.data?.unavailable ||
      query.data?.pipelines.some(pipeline => (pipeline as OperationalPipeline).currentRunUnavailable));
  const failedNames = [...new Set([...failedCatalogs.map(({ computer }) => computer.name),
    ...queries.flatMap((query, index) => query.isError ? projects[index].pipelineComputers
      : query.data?.unavailable ? query.data.failedComputers : []).map(computer => computer.name)])];
  return { projects, queries, checking, incomplete, failedNames, catalogFailed: registry.isError || sourceUnavailable,
    scope: JSON.stringify([identity.key, account]) };
}

export function useBlockedPipelines(live: boolean) {
  const { queries } = useObservedPipelineInventory(live);
  return collectBlockedPipelines(queries.flatMap(query => query.isError ? [] : query.data?.pipelines ?? []));
}

export function usePipelineNotices(live: boolean) {
  const { projects, queries, checking, incomplete, failedNames, catalogFailed, scope } = useObservedPipelineInventory(live);
  // A roster change (a computer joining, leaving or renamed) starts a new read under a new
  // key with no answer yet. Keep the same account's last notices for the project meanwhile,
  // shown only as last known status, so the bell count does not drop and return. useQueries
  // gives placeholderData no previous answer, so it is held here.
  const held = useRef<{ scope: string; snapshots: Map<string, ReleaseNoticeSnapshot[]> }>(undefined);
  if (held.current?.scope !== scope) held.current = { scope, snapshots: new Map() };
  const lastSnapshots = held.current.snapshots;
  const notices = projects.flatMap((project, index) => {
    const query = queries[index];
    if (query?.data) lastSnapshots.set(project.id, query.data.snapshots);
    const stale = catalogFailed || query?.isError || !query?.data;
    const previous = stale ? query?.data?.snapshots ?? lastSnapshots.get(project.id) : query?.data?.retained;
    const current = stale ? [] : query?.data?.pipelines ?? [];
    const fresh = pipelineNotices(current as OperationalPipeline[], project.deviceId, (pipelineId, runId, stage) => {
      const releaseComputer = current.find(pipeline => pipeline.id === pipelineId)?.releaseComputer;
      const target = runId && stage ? { pipelineId, runId, stage, releaseComputer } : undefined;
      return { href: projectUrl(project, 'pipelines', target), open: () => openProject(project, 'pipelines', target) };
    });
    const freshKeys = new Set(fresh.map(notice => notice.key));
    return [...(previous ?? []).filter(({ notice }) => !freshKeys.has(notice.key)).map(({ notice }) => ({
      ...notice, detail: 'Last known status. Checking for an update.', action: 'Open pipelines',
      href: projectUrl(project, 'pipelines'), open: () => openProject(project, 'pipelines'),
    })), ...fresh];
  });
  return { notices: [...new Map(notices.map(notice => [notice.key, notice])).values()], checking, incomplete, failedNames };
}

export function DeploysTab({ blockedPipelines, onNavigate }: {
  blockedPipelines: ReturnType<typeof collectBlockedPipelines>; onNavigate?(): void;
}) {
  const { account, identity, canLoadRegistry, registry, computers, enabled, projects, loadingProjects, failedCatalogs } = useDeployProjects();
  const [selection, setSelection] = useState<{ account: typeof account; key: string; deviceId: string }>();
  const choose = (key: string) => {
    const project = projects.find(project => project.key === key);
    if (!project) return;
    setSelection({ account, key, deviceId: project.deviceId });
    rememberLastUsedProject(account, project.deviceId, project.path);
  };
  const preferred = readLastUsedProject(account);
  const explicitSelection = selection?.account === account ? selection : undefined;
  const selectedKey = explicitSelection?.key ?? (preferred && `${preferred.deviceId}:${preferred.path}`);
  const selectedComputerId = explicitSelection?.deviceId ?? preferred?.deviceId;
  const selectedCatalogFailed = failedCatalogs.some(({ computer }) => computer.deviceId === selectedComputerId);
  const selected = projects.find(project => project.key === selectedKey)
    ?? (explicitSelection && (selectedCatalogFailed || loadingProjects) ? undefined : projects[0]);

  const queryClient = useQueryClient();
  const historyKey = ['deploys-steps', identity.key, account, selected?.deviceId, selected?.employeeId, selected?.id, selected?.pipelineComputers];
  const history = useQuery({
    queryKey: historyKey,
    enabled: enabled && Boolean(selected), staleTime: 30_000, refetchInterval: 60_000, retry: false,
    queryFn: async ({ signal }) => {
      const project = selected;
      if (!project) return { steps: [], candidates: [], failedComputers: [], unavailable: false };
      const data = await queryClient.fetchQuery(pipelineInventory(project, identity.key, account));
      const pipelines = data.pipelines as Array<Record<string, any>>;
      const steps: StepRow[] = pipelines.flatMap(pipeline => {
        const computer = pipeline.releaseComputer as Computer;
        const run = pipeline.currentRun;
        if (!run || !Array.isArray(run.commands)) return [];
        const name = String(pipeline.name || pipeline.packagePath || pipeline.id);
        const nodes: Array<{ key?: string; name?: string }> = Array.isArray(run.nodes) ? run.nodes : [];
        return (run.commands as Array<Record<string, any>>).flatMap(command => {
          const awaitingRunner = command.status === 'running' && typeof command.waitReason === 'string' &&
            command.waitReason.startsWith('Runner has not started: ');
          const outcome = awaitingRunner ? 'waiting' : typeof command.status === 'string' ? outcomeOf(command.status) : null;
          const attempt = Array.isArray(command.attempts) ? command.attempts.at(-1) : undefined;
          if (!outcome || (outcome !== 'waiting' && !attempt)) return [];
          const step = nodes.find(node => node.key === command.key)?.name || String(command.key);
          const detail = outcome === 'failed' ? attempt?.error : outcome === 'waiting' ? command.waitReason : undefined;
          return [{ key: `${computer.deviceId}:${pipeline.id}:${run.id}:${command.key}`, title: `${name} · ${step}`, outcome,
            pipelineId: pipeline.id, runId: run.id, stage: command.key, releaseComputer: computer,
            detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
            commit: typeof run.sourceCommit === 'string' ? run.sourceCommit.slice(0, 10) : undefined,
            at: attempt?.completedAt || attempt?.startedAt || run.updatedAt || run.createdAt,
            deviceId: computer.deviceId, computer: computer.name }];
        });
      });
      const readiness = data.permissions?.manage === true
        ? await readReleaseCandidates(data.pipelines as ReleasePipeline[], hidden(project), signal)
        : { candidates: [], unavailable: false };
      return { steps, ...readiness, failedComputers: data.failedComputers, unavailable: data.unavailable || readiness.unavailable };
    },
  });
  const retryHistory = async () => {
    if (!selected) return;
    // A partial inventory is cached as a successful read. Retry must reach the devices.
    const inventory = pipelineInventory(selected, identity.key, account);
    await queryClient.invalidateQueries({ queryKey: inventory.queryKey, exact: true, refetchType: 'none' });
    await history.refetch();
  };
  const promote = async (candidate: ReleaseCandidate, requestId: string) => {
    if (!selected) throw new Error('Choose a project before promoting.');
    const latest = queryClient.getQueryState<NonNullable<typeof history.data>>(historyKey);
    const owner = latest?.data?.candidates.find(row => sameReleaseCandidate(row, candidate))?.releaseComputer;
    if (!owner || latest?.status !== 'success' || latest.fetchStatus !== 'idle' || latest.isInvalidated) {
      throw new Error('The release status changed. Refresh and review the candidate again.');
    }
    const result = await executeTool({ toolName: 'p1_pipeline', ...hidden(owner), args: {
      action: 'promote', pipeline_id: candidate.pipelineId, run_id: candidate.runId, environment: candidate.stage,
      source_commit: candidate.commit, expected_revision: candidate.revision, request_id: requestId,
    }, x_aglit_ai_tool_reason: 'Promote ' + candidate.title });
    const inventoryKey = pipelineInventory(selected, identity.key, account).queryKey;
    await queryClient.cancelQueries({ queryKey: inventoryKey, exact: true });
    await queryClient.invalidateQueries({ queryKey: inventoryKey, exact: true, refetchType: 'none' });
    if (!result.success || result.isError || result.deferred) {
      void queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
      throw new Error(result.error || 'Couldn’t confirm promotion. Check the Pipeline before retrying.');
    }
    await queryClient.cancelQueries({ queryKey: historyKey, exact: true });
    queryClient.setQueryData<typeof history.data>(historyKey, data => data && ({
      ...data, candidates: data.candidates.filter(row => row.key !== candidate.key),
    }));
    await queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
  };
  const steps = [...(history.isError ? [] : history.data?.steps ?? [])]
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0)).slice(0, 30);

  if (registry.isError) return <div className="space-y-2 py-6 text-center text-sm">
    <p role="status">{registry.error?.message ? `Couldn’t load registered projects: ${registry.error.message}` : 'Couldn’t load registered projects.'}</p>
    <button type="button" className="min-h-11 rounded-lg px-3 underline disabled:opacity-50" disabled={registry.isFetching}
      onClick={() => void registry.refetch()}>{registry.isFetching ? 'Retrying…' : 'Retry'}</button>
  </div>;
  if (!canLoadRegistry || (loadingProjects && !computers.length)) return <p role="status" className="py-6 text-center text-sm">Loading projects…</p>;
  if (!computers.length) return <p className="py-6 text-center text-sm text-[var(--aglit-color-secondary)]">No registered projects.</p>;
  return <div className="space-y-4 py-2">
    <ProjectActions projects={projects} selected={selected} loading={loadingProjects}
      onChoose={choose} onNavigate={onNavigate} />
    <DeploysReadError label="Projects unavailable" failures={failedCatalogs} />
    {blockedPipelines.length > 0 && <section aria-label="Blocked pipelines" className="space-y-1">
      <h2 className="px-2 text-sm font-semibold">Blocked pipelines</h2>
      <ul>{blockedPipelines.map(({ id, name, reason }) => <li key={id} className="border-b border-[var(--aglit-color-border)] px-2 py-2">
        <h3 className="break-words text-sm font-medium">{name}</h3>
        <p className="break-words text-xs text-[var(--aglit-color-secondary)]">{reason}</p>
      </li>)}</ul>
    </section>}
    {selected && <ReadyToRelease key={JSON.stringify(historyKey)} candidates={history.isError ? [] : history.data?.candidates ?? []}
      refreshing={history.isFetching} onPromote={promote} hrefFor={candidate => projectUrl(selected, 'pipelines', candidate)}
      onOpen={candidate => { onNavigate?.(); openProject(selected, 'pipelines', candidate); }} />}
    {selected && history.data?.unavailable && !history.isError &&
      <DeploysReadError label={history.data.failedComputers.length
        ? 'Couldn’t check releases on these computers' : 'Some release candidates couldn’t be verified'}
        failures={[{ query: { isFetching: history.isFetching, refetch: retryHistory } }]}
        computers={history.data.failedComputers} />}
    <section aria-label="Pipeline steps">
      {selected && history.isError && <DeploysReadError label={history.error?.message && history.error.message !== 'Pipeline history unavailable'
        ? `Pipeline steps unavailable: ${history.error.message.replace(/\.$/, '')}` : 'Pipeline steps unavailable'} failures={[{ query: history }]} />}
      {selected && !steps.length && !history.isError && !history.data?.unavailable && <p className="py-8 text-center text-sm text-[var(--aglit-color-secondary)]">
        {history.isPending ? 'Loading steps…' : 'No Pipeline steps yet.'}</p>}
      {selected && steps.map(step => <a key={step.key} href={projectUrl(selected, 'pipelines', step)}
        onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); onNavigate?.(); openProject(selected, 'pipelines', step);
        }}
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

function DeploysReadError({ label, failures, computers }: {
  computers?: Computer[];
  label: string;
  failures: Array<{ computer?: Computer; query: { isFetching: boolean; refetch(): Promise<unknown> } }>;
}) {
  if (!failures.length) return null;
  const names = (computers ?? failures.flatMap(({ computer }) => computer ? [computer] : [])).map(computer => computer.name);
  const retrying = failures.some(({ query }) => query.isFetching);
  return <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
    <p role="status" className="min-w-0 break-words text-[var(--aglit-color-secondary)]">
      {label}{names.length ? ` — ${names.join(', ')}` : ''}.
    </p>
    <button type="button" disabled={retrying} className="min-h-11 rounded-lg px-3 underline disabled:opacity-50"
      onClick={() => { for (const { query } of failures) void query.refetch(); }}>
      {retrying ? 'Retrying…' : 'Retry'}
    </button>
  </div>;
}

function StepIcon({ outcome }: { outcome: StepRow['outcome'] }) {
  const base = 'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full';
  if (outcome === 'succeeded') return <span className={`${base} bg-[var(--aglit-color-success)] text-white`}><Check size={12} aria-label="Succeeded" /></span>;
  if (outcome === 'failed') return <span className={`${base} bg-[var(--aglit-color-danger)] text-white`}><X size={12} aria-label="Failed" /></span>;
  if (outcome === 'running') return <span className={`${base} text-[var(--aglit-color-secondary)]`}><Loader2 size={14} className="animate-spin" aria-label="Running" /></span>;
  return <span className={`${base} text-[var(--aglit-color-secondary)]`}><Circle size={12} aria-label="Waiting" /></span>;
}

/** Opens a project page tab for the chosen project on its own computer. */
function projectUrl(project: Project, view: 'review' | 'pipelines', target?: PipelineStepTarget) {
  const params = new URLSearchParams({ view, project: project.path });
  if (target) {
    params.set('pipelineDeviceId', target.releaseComputer?.deviceId ?? project.deviceId);
    params.set('pipelineId', target.pipelineId);
    params.set('pipelineRunId', target.runId);
    params.set('pipelineNodeKey', target.stage);
  }
  if (new URLSearchParams(window.location.search).get('client') === 'mobile') params.set('client', 'mobile');
  return '/projects?' + params;
}
function openProject(project: Project, view: 'review' | 'pipelines', target?: PipelineStepTarget) {
  const path = projectUrl(project, view, target);
  window.history.pushState({ aglitRemoteRouteScope: { deviceId: project.deviceId, employeeId: project.employeeId, sessionId: null } }, '', path);
  const state = window.history.state;
  window.dispatchEvent(new Event('aglit:remote-url-changed'));
  window.dispatchEvent(new PopStateEvent('popstate', { state }));
}

function ProjectActions({ projects, selected, loading, onChoose, onNavigate }: {
  projects: Project[]; selected?: Project; loading: boolean; onChoose(key: string): void; onNavigate?(): void;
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
  const label = (project: Project) => project.projectName;
  return <section aria-label="Project" className="space-y-3">
    <div ref={menu} className="relative min-w-0">
      <ProjectPickerButton path={selected?.path ?? null} label={selected ? label(selected) : loading ? 'Loading projects…' : projects.length ? 'Choose a project' : 'No projects'}
        disabled={projects.length === 0} open={open} onClick={() => setOpen(value => !value)} />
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
    <button type="button" className={action} disabled={!selected} onClick={() => {
      if (selected) { onNavigate?.(); openProject(selected, 'review'); }
    }}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--aglit-color-raised)]"><GitMerge size={16} aria-hidden="true" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Merge features</span>
        <span className="block text-xs text-[var(--aglit-color-secondary)]">Merge your dev swarm changes to master</span></span>
      <ChevronRight size={16} className="shrink-0 text-[var(--aglit-color-secondary)]" aria-hidden="true" />
    </button>
  </section>;
}
