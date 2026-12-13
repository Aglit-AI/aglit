import { parseChatRoute } from '@aglit-ai/types';
import { getRemoteSurfaceHostUrl } from '../config/mobileRuntimeConfig';
import { recordNativeComputerOperation, recordNativeStartupTiming } from './nativeComputerDiagnostics';
import { markEmployeeOpen } from './mobileStartupTiming';
import { DEVICE_LOCAL_NAMESPACE } from './nativeGuestAdmission';
import { retainMobileRuntimeState } from '../voice/retainMobileRuntimeState';
import { holdPrivateMetroRefresh } from '../voice/privateMetroRefresh';
import { sessionEmployeeTool, watchDelegatedTasks } from './delegatedTaskDelivery';
import { previewsMobileBrowser } from './browserActions';
import { reportMobileDevVoice } from '../voice/devVoiceDiagnostics';
import { AppState } from 'react-native';
import { NativeTaskStore } from './taskStore';
import { createNativeTaskNotifications, requestNativeTaskNotificationPermission } from './taskNotifications';
import { requireMobileComputerTerms } from './mobileComputerTerms';
import { createNativeActivityStreams } from './nativeActivityStreams';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';
import * as Crypto from 'expo-crypto';
import { OnDeviceComputer } from './runtime';
import { openComputerPersistence, openNativeSessionPersistence, openNativeTaskPersistence, openNativePreviewPersistence, type MissingSnapshotKind } from './persistence';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';
import { NativeSessionStore, normalizeNativeHarnessEvents } from './sessionStore';
import { createMobileNativeRuntime, nativeRuntimeBase64, followNativeProject } from './nativeRuntime';
import { createNativeChatAttachments } from './nativeChatAttachments';
import { bindNativeCodexAccount, isMobileCodexAccount, mobileComputerInstructions, mobileCodexVoiceRpc, mobileCodexVoicePlan } from './provider';
import { createCodexVoiceGateway, createCodexVoiceTranscript, codexVoicePlanEligible, codexVoiceFailureMessage } from '@aglit-ai/runtime-api/provider/codex-voice';
import { SUPPORTED_REALTIME_VOICES } from '@aglit-ai/types';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { PrivateNativeVoiceGateway } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { validateNativeInput } from './schemaValidation';
import { createMobileNativeStreamRuntime } from './nativeStreamRuntime';
import { createMobileForegroundPublisher, type MobileStreamInput } from './mobileLiveStream';
import { snapshotMobileDesktopView } from './mobileCapture';

export type WindowSurface = { app: 'browser' | 'terminal' | 'files'; tag: number; width: number; height: number };
export type DesktopSurface = { tag: number; width: number; height: number; input(input: MobileStreamInput, signal: AbortSignal): Promise<boolean> };

type StorageNoticeKind = MissingSnapshotKind | 'task-owner';

const { hostRevokers, retiredComputers, computers, taskStores, employeeTools,
  taskTools, sessionStores, missingSnapshots } = retainMobileRuntimeState('local-host:v1', () => ({
  hostRevokers: new Map<string, () => void>(),
  retiredComputers: new Set<string>(),
  computers: new Map<string, Promise<OnDeviceComputer>>(),
  taskStores: new Map<string, Promise<NativeTaskStore>>(),
  employeeTools: new Map<string, import('./employeeTool').MobileEmployeeTool>(),
  taskTools: new Map<string, import('./provider').MobileCodexSession['taskTool']>(),
  sessionStores: new Map<string, Promise<NativeSessionStore>>(),
  missingSnapshots: new Map<string, Set<StorageNoticeKind>>(),
}));
function rememberMissingSnapshot(key: string, kind: StorageNoticeKind) {
  const kinds = missingSnapshots.get(key) ?? new Set<MissingSnapshotKind>();
  kinds.add(kind); missingSnapshots.set(key, kinds);
}

const cacheKey = (computer?: LocalComputerRef) => computer ? computerStorageBinding(computer).cacheKey : 'legacy-compatibility';
/** No-argument access preserves the old native QA/setup entrypoint. Product callers
 * must pass a ref issued by the authenticated native account registry. */
export function getLocalComputer(computerRef?: LocalComputerRef) {
  const key = cacheKey(computerRef); // Validates the opaque ref before changing provider scope.
  if (retiredComputers.has(key)) throw new Error('This employee was permanently deleted');
  let opening = computers.get(key);
  if (!opening) {
    opening = openComputerPersistence(computerRef, kind => rememberMissingSnapshot(key, kind)).then(storage => OnDeviceComputer.open(storage, employeeTools.get(key)?.sharedModels)).catch(error => { computers.delete(key); throw error; });
    computers.set(key, opening);
  }
  return opening.then(runtime => {
    const selected = runtime.modelSettings();
    bindNativeCodexAccount(computerRef ? computerStorageBinding(computerRef).providerNamespace ?? computerRef.accountNamespace : undefined, runtime.configuredProvider,
      selected.useModelProxy ? selected.connectionId?.slice('remote:'.length) : '');
    return runtime;
  });
}
const projectToolRunners = retainMobileRuntimeState('native-project-tools:v1', () => new Map<string, (sessionId: string, input: unknown, signal?: AbortSignal) => Promise<Record<string, unknown>>>());
const admissionChecks = retainMobileRuntimeState('local-host-admission:v1', () => new Map<string, () => boolean>());
/** Claiming an original guest must preserve executing work and authentication handoffs. */
export async function retireLocalComputerForAdmission(key: string, beforeRetire: () => void) {
  const [runtime, sessions, tasks] = await Promise.all([computers.get(key), sessionStores.get(key), taskStores.get(key)]);
  runtime?.assertIdleForAccountLink();
  if (sessions?.isBusy() || tasks?.hasActiveWork() || admissionChecks.get(key)?.() === false ||
      sessions?.summaries().some(summary => summary.hasPendingApproval || summary.awaitingUserMessage || summary.pausedAction ||
        sessions.conversation(summary.id).pendingApprovals?.some(approval => approval.status === 'pending')))
    throw Error('Finish the current chat, task, or approval before linking this computer');
  // No await between the final checks and synchronous revocation/retirement.
  beforeRetire();
  return retireLocalComputer(key);
}
export async function retireLocalComputer(key: string) {
  retiredComputers.add(key);
  const tasks = taskStores.get(key), sessions = sessionStores.get(key), computer = computers.get(key);
  hostRevokers.get(key)?.(); hostRevokers.delete(key);
  if (computer) (await computer).stop();
  if (tasks) await (await tasks).close();
  if (sessions) await (await sessions).close();
  taskStores.delete(key); taskTools.delete(key); employeeTools.delete(key); sessionStores.delete(key); computers.delete(key); missingSnapshots.delete(key);
}
/** Local timing only: stage names and milliseconds, never identities or content. */
function startupStages(started: number) {
  const stages: Record<string, number> = {};
  let previous = started;
  return {
    mark(stage: string) { const now = performance.now(); stages[stage] = Math.round(now - previous); previous = now; },
    done(stage: string) {
      const value = { stage, ms: Math.round(performance.now() - started), stages };
      console.info('[MobileStartupTiming]', JSON.stringify(value));
      recordNativeStartupTiming(value);
      markEmployeeOpen('local-host', stages);
    },
  };
}
export type NativeRuntimeDiagnostic = { operationId: string; status: number; error?: string; tool?: string; action?: string };
export async function openLocalHost(report?: (event: NativeRuntimeDiagnostic) => void, computerRef?: LocalComputerRef, employeeTool?: import('./employeeTool').MobileEmployeeTool) {
  const suppliedReport = report;
  report = event => { recordNativeComputerOperation(event); suppliedReport?.(event); };
  const started = performance.now();
  await requireMobileComputerTerms();
  const key = cacheKey(computerRef);
  const providerNamespace = computerRef ? computerStorageBinding(computerRef).providerNamespace ?? computerRef.accountNamespace : undefined;
  const chatAttachments = computerRef ? createNativeChatAttachments(computerStorageBinding(computerRef).directory) : undefined;
  if (employeeTool) employeeTools.set(key, employeeTool); else employeeTools.delete(key);
  const timing = startupStages(started);
  // These saved-state reads are independent of the computer runtime: start them
  // together instead of one Keychain/file round trip after another. Each keeps
  // its own validation; a rejection is still raised where it is awaited.
  const sessionPersistence = sessionStores.has(key) ? undefined
    : openNativeSessionPersistence(computerRef, kind => rememberMissingSnapshot(key, kind));
  const previews = openNativePreviewPersistence(computerRef).then(async persistence => {
    try { return { persistence, saved: await persistence.load() as unknown, error: undefined as unknown }; }
    catch (error) { return { persistence, saved: undefined as unknown, error }; }
  });
  void sessionPersistence?.catch(() => {}); void previews.catch(() => {});
  const runtime = await getLocalComputer(computerRef);
  timing.mark('computer');
  runtime.setSsh(employeeTool?.ssh);
  const releaseProjectShare = runtime.setProjectShare(employeeTool?.projectSync,computerRef?.accountNamespace);
  let sessions = sessionStores.get(key);
  if (!sessions) { sessions = (async () => {
    const persistence = await (sessionPersistence ?? openNativeSessionPersistence(computerRef, kind => rememberMissingSnapshot(key, kind)));
    return NativeSessionStore.open({
      employeeId: persistence.employeeId, deviceId: runtime.state().device_id,
      state: () => runtime.state(), persistence, uuid: Crypto.randomUUID,
      // The phone employee's composer is used by the phone's owner. This is a local label,
      // not a verified account identity.
      userAuthor: () => ({ kind: 'user' as const, id: 'phone-owner', displayName: 'You' }),
      runner: ({ sessionId, workingDirectory, clientMessageId, threadId, timing, taskId }, publish) => runtime.createSessionRunner({
        workingDirectory,
        getChatTitle: () => store.getChatTitle(sessionId),
        approveTool: (id, input, signal): Promise<boolean> => store.requestToolApproval(sessionId, id, input, signal),
        requestUserInput: (request, signal) => store.requestUserInput(sessionId, request, signal),
        setChatTitle: title => store.setChatTitle(sessionId, title),
        projectTool: { execute: (input, signal) => {
          const run = projectToolRunners.get(key);
          if (!run) return Promise.reject(Error('Native project runtime is opening; retry shortly'));
          return run(sessionId, input, signal);
        } },
        todoTool: { execute: input => store.todo(sessionId, input) },
        clientMessageId, threadId, timing, employeeTool: sessionEmployeeTool(store, sessionId, () => runtime.state().assistant_name, () => employeeTools.get(key)), taskTool: taskTools.get(key), instructions: mobileComputerInstructions(runtime.state().assistant_name, runtime.state().system_prompt) + (taskId ? `\nThis chat belongs to saved local task ${JSON.stringify(taskId)}. Inspect it with p1_task get. A finished response does not complete the task. For a one-time task, use p1_task update with status completed only after verifying the requested work is done. If progress needs a concrete user answer or user-only login action, finish independent work, then call native request_user_input and wait; do not end with only blocked or a prose question. Preserve native tool approvals in their original UI. Keep unfinished work open; machine/resource waits use supported recovery and waiting. Keep recurring tasks active.` : ''),
        publish: normalizeNativeHarnessEvents(publish),
      }, chatAttachments ? async reference => {
        const image = await chatAttachments.read(sessionId, reference);
        return `data:${image.mimeType};base64,${image.bodyBase64}`;
      } : undefined, store.chatProviderSettings(sessionId)),
    });
  })().catch(error => { sessionStores.delete(key); throw error; });
  sessionStores.set(key, sessions); }
  const store: NativeSessionStore = await sessions;
  timing.mark('sessions');
  const notices = computerRef ? createNativeTaskNotifications(computerRef) : { notify: async () => {}, reschedule: async () => {} };
  const previousTasks = taskStores.get(key);
  const openingTasks = (async () => { if (previousTasks) await (await previousTasks).close();
    return NativeTaskStore.open({ sessions: store, agentName:()=>runtime.state().assistant_name, reserveTicket:taskId=>employeeTools.get(key)?.reserveTicket?.(taskId) ?? Promise.resolve(null), persistence: await openNativeTaskPersistence(computerRef, kind => rememberMissingSnapshot(key, kind)), uuid: Crypto.randomUUID,
    canStart: () => AppState.currentState === 'active' && runtime.state().configured && runtime.state().provider_connected,
    beforeMutation: async () => { await requestNativeTaskNotificationPermission(); },
    onUnavailableSavedTasks: () => rememberMissingSnapshot(key, 'task-owner'),
    ...notices, report: error => report?.({ operationId: 'nativeTasks', status: 503, error }),
  });
  })();
  taskStores.set(key, openingTasks);
  const tasks = await openingTasks;
  timing.mark('tasks');
  if (taskStores.get(key) !== openingTasks) { await tasks.close(); throw new Error('Mobile task runtime replaced'); }
  // Tasks skipped while the provider was warming must resume on this same host.
  void runtime.initialProviderReady.then(connected => { if (connected && taskStores.get(key) === openingTasks) tasks.wake(); });
  taskTools.set(key, { description: 'Manage tasks saved on this phone. request_json is a JSON object with action: list, get, create, update, delete, run, cancel, list_runs, get_run, get_active_count, or open_project_chat. create requires name; update/get/delete/run/cancel/list_runs/get_run require taskId; get_run also requires runId; open_project_chat requires task_id. create/update accept description, kind (task/project), status (draft/active/paused/completed), priority, parentTaskId, blockedByTaskIds, trigger and sequence. Default sequence sends description or name to this phone assistant. Do not supply sequence overrides, attachments, agent IDs, email/webhook triggers or custom cron. Time triggers only: {type:time,frequency:once|hourly|daily|weekly|monthly,startDate:YYYY-MM-DD,timeOfDay:HH:mm,timezone:IANA,daysOfWeek:[0..6]}. Run saved tasks without overrides. Execution resumes while this computer is open in Aglit; local alerts remind users to open it.', execute: input => tasks.execute(input) });
  const delegationDelivery = watchDelegatedTasks(store, () => employeeTools.get(key), () => AppState.currentState === 'active' && taskStores.get(key) === openingTasks, error => report?.({operationId:'delegatedTasks',status:503,error}));
  const taskForeground = AppState.addEventListener('change', state => { if (state === 'active') { tasks.wake(); delegationDelivery.wake(); } });
  let surface: DesktopSurface | null = null;
  let windowSurface: WindowSurface | null = null;
  const ownedStreamBindings = new Set(['stream-only-device', `stream-only-device-${store.employeeId}`]);
  const restoredPreviews = await previews;
  const previewPersistence = restoredPreviews.persistence;
  let savingPreviews = false;
  let queuedPreviewSave: unknown;
  const streams = createMobileNativeStreamRuntime({
    encode: nativeRuntimeBase64,
    employeeId: store.employeeId, deviceId: store.deviceId, uuid: Crypto.randomUUID, validate: validateNativeInput,
    savePreviews(snapshot) {
      queuedPreviewSave = snapshot;
      if (savingPreviews) return;
      savingPreviews = true;
      void (async () => {
        try {
          while (queuedPreviewSave !== undefined) {
            const latest = queuedPreviewSave; queuedPreviewSave = undefined;
            try { await previewPersistence.save(latest); }
            catch (error) { report?.({ operationId: 'saveNativePreviews', status: 503, error: error instanceof Error ? error.message : 'Preview cache unavailable' }); }
          }
        } finally { savingPreviews = false; }
      })();
    },
    assertSession(id) { if (!ownedStreamBindings.has(id)) store.conversation(id); },
    state() { const state = runtime.state(); return { name: state.name, platform: state.platform === 'android' ? 'android' : 'ios', width: surface?.width ?? 0, height: surface?.height ?? 0 }; },
    createPublisher: options => {
      const current = surface;
      if (!current) throw new Error('Wait for the mini desktop to finish layout');
      return createMobileForegroundPublisher({ ...options, source: 'view-render', viewTag: current.tag, configuration: { iceServers: [] },
        onInputRejected: report ? reason => report({ operationId: 'desktopInput:rejected', status: 400, error: reason }) : undefined,
        async onInput(input, signal) { const target = surface; if (!target || target.tag !== current.tag) throw new Error('Desktop surface changed'); const handled = await target.input(input, signal); if (input.type !== 'move') report?.({ operationId: 'desktopInput:' + input.type, status: handled ? 200 : 400 }); },
      });
    },
    publish: event => store.publishLiveStream(event.sessionId, event.event),
  });
  try { if (restoredPreviews.error !== undefined) throw restoredPreviews.error; streams.restorePreviews(restoredPreviews.saved); }
  catch (error) { report?.({ operationId: 'restoreNativePreviews', status: 503, error: error instanceof Error ? error.message : 'Preview cache unavailable' }); }
  const activity = createNativeActivityStreams({
    employeeId: store.employeeId, deviceId: store.deviceId, uuid: Crypto.randomUUID, encode: nativeRuntimeBase64,
    assertSession: id => { store.conversation(id); }, getFile: path => { const value = runtime.cachedFile(path); if (value === undefined) throw new Error('File preview unavailable'); return value; },
    validate: validateNativeInput, publish: (id, stream) => store.publishLiveStream(id, stream),
  });
  const unsubscribeActivity = store.subscribe(event => {
    try {
      if (['tool_start', 'tool_complete', 'tool_error'].includes(event.type)) {
        const currentId = (event.data as { id?: string } | undefined)?.id;
        activity.restore(event.sessionId, store.conversation(event.sessionId).toolExecutions.filter(tool => tool.id !== currentId));
      }
      activity.receive(event);
    }
    catch (error) { report?.({ operationId: 'nativeActivity', status: 503, error: error instanceof Error ? error.message : 'Native activity unavailable' }); }
  });
  let alive = true, previewRevision = 0, previewInFlight = false;
  type LocalApproval = { sessionId: string; id: string; employeeId: string };
  let localApproval: LocalApproval | null = null;
  const localApprovalListeners = new Set<(value: LocalApproval | null) => void>();
  const localActionControllers = new Set<AbortController>();
  const notifyLocalApproval = (value: LocalApproval | null) => {
    localApproval = value; for (const listener of localApprovalListeners) listener(value);
  };
  const unbindLocalToolRunner = runtime.bindLocalToolRunner(async (input, signal, execute) => {
    if (!alive) throw new Error('Computer closed');
    const releaseRefresh = holdPrivateMetroRefresh();
    const controller = new AbortController(); localActionControllers.add(controller);
    const abort = () => controller.abort(); signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    try {
      return await store.runLocalTool(input, controller.signal,
        (snapshot, present) => execute(snapshot, async (approved, approvalSignal) => {
          try { return await present(approved, approvalSignal); }
          finally { notifyLocalApproval(null); }
        }, controller.signal), (sessionId, id) => { if (alive) notifyLocalApproval({ sessionId, id, employeeId: store.employeeId }); });
    } finally { signal.removeEventListener('abort', abort); localActionControllers.delete(controller); releaseRefresh(); }
  });
  const initialPreviews = new Set<string>();
  let previewRetry: ReturnType<typeof setTimeout> | null = null;
  let pendingPreview: { sessionId: string; revision: number; expiresAt: number; attempts: number; browser: boolean; waitingForVideo?: boolean; desktopCaptured?: boolean } | null = null;
  let queuedPreview: { sessionId: string; surface: DesktopSurface; revision: number } | null = null;
  function clearPreviewRetry() { if (previewRetry) clearTimeout(previewRetry); previewRetry = null; }
  function requestPreview(sessionId: string, browser = false) {
    clearPreviewRetry();
    const revision = ++previewRevision; queuedPreview = null;
    pendingPreview = { sessionId, revision, expiresAt: Date.now() + (browser ? 90_000 : 10_000), attempts: 0, browser };
    queuePreview();
  }
  function initialPreview(sessionId: string) {
    if (initialPreviews.has(sessionId)) return;
    // The successful bridge request has already validated this exact binding.
    initialPreviews.add(sessionId);
    if (ownedStreamBindings.has(sessionId)) { requestPreview(sessionId, windowSurface?.app === 'browser'); return; }
    const history = store.conversation(sessionId);
    activity.restore(sessionId, history.toolExecutions);
    // A restored chat shows its own saved pixels. Current phone contents cannot
    // stand in for a historical tool result when no capture was saved.
    if (streams.hasPreview(sessionId) || history.toolExecutions.length) return;
    requestPreview(sessionId, windowSurface?.app === 'browser');
  }
  function finishPreview(revision: number) {
    clearPreviewRetry();
    if (pendingPreview?.revision === revision) pendingPreview = null;
    if (queuedPreview?.revision === revision) queuedPreview = null;
  }
  function queuePreview() {
    if (!alive || !pendingPreview || pendingPreview.expiresAt < Date.now()) { pendingPreview = null; return; }
    if (!surface || previewRetry || (!pendingPreview.waitingForVideo && pendingPreview.attempts >= 4)) return;
    queuedPreview = { sessionId: pendingPreview.sessionId, surface, revision: pendingPreview.revision };
    void capturePreview();
  }
  function browserPresentation(page: string | undefined) {
    if (!page) return;
    const url = new URL(page);
    if (url.origin !== new URL(getRemoteSurfaceHostUrl()).origin) return;
    const route = parseChatRoute(url.pathname, url.searchParams);
    if (route?.employeeId)
      return employeeTools.get(key)?.devicePresentation?.(null, route.employeeId, route.deviceId);
  }
  async function capturePreview() {
    if (!alive || previewInFlight || !queuedPreview) return;
    const request = queuedPreview; queuedPreview = null; previewInFlight = true;
    const pending = pendingPreview;
    if (!pending || pending.revision !== request.revision) { previewInFlight = false; return; }
    pending.attempts++;
    try {
      streams.ensureDesktop(request.sessionId);
      if (!pending.desktopCaptured) {
        const image = await snapshotMobileDesktopView(request.surface.tag);
        if (!alive || previewRevision !== request.revision || surface !== request.surface) return;
        streams.publishDesktopFrame(request.sessionId, image);
        pending.desktopCaptured = true;
      }
      // Browser activation registers its surface in a React effect. Resolve it
      // after desktop capture, and retain one short-lived receipt if not ready.
      const browserWindow = windowSurface;
      if (pending.browser && browserWindow?.app === 'browser') {
        const page = runtime.browserPageUrl?.();
        const presentation = browserPresentation(page);
        const videoCapture = page && presentation && runtime.browserVideoPreview?.(page);
        pending.waitingForVideo = Boolean(videoCapture);
        const browserImage = videoCapture ? await videoCapture : await snapshotMobileDesktopView(browserWindow.tag);
        if (!browserImage) return;
        if (!alive || previewRevision !== request.revision || surface !== request.surface ||
          windowSurface !== browserWindow || page !== runtime.browserPageUrl?.()) return;
        streams.publishBrowserFrame(request.sessionId, browserImage,
          videoCapture ? { width: browserImage.width, height: browserImage.height } :
            { width: browserWindow.width, height: browserWindow.height }, presentation);
        finishPreview(request.revision);
      } else if (!pending.browser) finishPreview(request.revision);
    } catch {
      // Attached native surfaces can still be waiting for their first layout.
      // Retry briefly without exposing native errors or creating a capture loop.
    } finally {
      previewInFlight = false;
      if (alive && pendingPreview?.revision === request.revision && surface === request.surface) {
        if ((pendingPreview.waitingForVideo || pendingPreview.attempts < 4) && pendingPreview.expiresAt > Date.now()) {
          previewRetry = setTimeout(() => { previewRetry = null; queuePreview(); }, pendingPreview.waitingForVideo ? 1000 : 250 * pendingPreview.attempts);
        } else {
          finishPreview(request.revision);
          report?.({ operationId: 'desktopPreviewFrame', status: 503, error: pending.waitingForVideo ? 'Console video did not provide a preview frame' : 'Unable to capture the mini desktop after layout' });
        }
      }
      if (alive && queuedPreview) void capturePreview();
    }
  }
  // Subscribe on this host rather than the cached runner factory: reopening a
  // computer must announce into its current stream registry, not an invalidated one.
  const unsubscribeBrowserStreams = store.subscribe(event => {
    if (!alive || !['tool_start', 'tool_complete'].includes(event.type) || !runtime.state().configured) return;
    const record = event.data;
    if (!record || typeof record !== 'object' || Array.isArray(record)) return;
    const tool = record as Record<string, unknown>, args = tool.arguments;
    if (tool.toolName !== 'mini_computer.local_tool' || !args || typeof args !== 'object' || Array.isArray(args)) return;
    const action = (args as Record<string, unknown>).action;
    if (typeof action !== 'string' || !(previewsMobileBrowser(action) || ['terminal_execute', 'files_read', 'files_write', 'files_edit', 'files_delete', 'window_control'].includes(action))) return;
    // A newer desktop action supersedes any pending older pixels. Keep at most
    // one native snapshot in flight and one latest completion waiting behind it.
    clearPreviewRetry();
    ++previewRevision; queuedPreview = null; pendingPreview = null;
    try {
      store.conversation(event.sessionId); // A real chat, never a stream-only alias or webpage selector.
      if (event.type === 'tool_complete') requestPreview(event.sessionId, previewsMobileBrowser(action));
      else if (surface) streams.ensureDesktop(event.sessionId);
    } catch (error) {
      report?.({ operationId: 'ensureDesktopLiveStream', status: 503, error: error instanceof Error ? error.message : 'Unable to announce the mini desktop' });
    }
  });
  timing.mark('previews');
  timing.done('local-host-ready');
  runtime.setSharedModels(employeeTools.get(key)?.sharedModels);
  void runtime.initialProviderReady.then(connected => { if (connected && alive) tasks.wake(); });
  const projectSyncListeners = new Set<() => void>();
  const base = createMobileNativeRuntime({
    chatAttachments,
    projectsChanged: () => { for (const listener of projectSyncListeners) listener(); },
    voiceGeneration: () => mobileCodexVoiceRpc.generation,
    accountNamespace: computerRef?.accountNamespace, employeeTool: employeeTools.get(key), computer: runtime, sessions: store, tasks, voiceAvailable: async () => { if (!runtime.state().provider_connected && !await runtime.providerStatus()) return false; return codexVoicePlanEligible(await mobileCodexVoicePlan(providerNamespace)); }, memories: () => runtime.codexMemories(), sharedMemories: input => runtime.sharedCodexMemories(input), updateMemory: input => runtime.updateCodexMemory(input), updateName: (name,gender) => runtime.updateName(name,gender), updateSystemPrompt: prompt => runtime.updateSystemPrompt(prompt), settings: () => runtime.agentSettings(), updateApprovalSettings: settings => runtime.updateApprovalSettings(settings), updateSkillNotes: text => runtime.updateSkillNotes(text), models: () => runtime.providerModels(), modelSettings: () => runtime.modelSettings(), modelCatalog: (proxy, connectionId, localOnly) => runtime.modelCatalog(proxy, connectionId, localOnly), updateModelSelection: (provider, model, proxy) => runtime.updateModelSelection(provider, model, proxy), state: () => runtime.state(), validate: validateNativeInput, report });
  const runProjectTool = async (sessionId: string, input: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    if (!alive || signal?.aborted) throw Error('Project operation stopped');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Project arguments required');
    const args = input as Record<string, unknown>;
    if (!['get_team_projects', 'initialize_project', 'rename_project', 'remove_project'].includes(String(args.action)) ||
        args.employee_id !== undefined && args.employee_id !== store.employeeId) throw Error('Unsupported native project request');
    store.conversation(sessionId);
    const reply = await base.request({version:1,operationId:'executeAgentTool',pathParams:{employeeId:store.employeeId},query:{},body:{
      jsonrpc:'2.0',id:Crypto.randomUUID(),method:'tools/call',params:{name:'p1_system',arguments:{...args,employee_id:store.employeeId}},
      context:{sessionId,employeeId:store.employeeId},_meta:{sessionId,conversationSessionId:sessionId,stream:false,persistExecution:false}}});
    if (!alive || signal?.aborted) throw Error('Project operation stopped');
    // This private bridge returns UTF-8 JSON; decode without Node or WebView globals.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let bits = 0, value = 0, encoded = '';
    if (reply.bodyBase64.length > 4 * 1024 * 1024) throw Error('Project response too large');
    for (const char of reply.bodyBase64) {
      if (char === '=') break;
      const digit = alphabet.indexOf(char); if (digit < 0) throw Error('Invalid project response');
      value = (value << 6) | digit; bits += 6;
      if (bits >= 8) { bits -= 8; encoded += '%' + ((value >> bits) & 255).toString(16).padStart(2,'0'); }
    }
    const payload = JSON.parse(decodeURIComponent(encoded));
    if (reply.status !== 200 || payload.error) throw Error(typeof payload.error === 'string' ? payload.error : 'Native project operation failed');
    const data = payload.result?._meta?.result;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid project result');
    return data;
  };
  projectToolRunners.set(key, runProjectTool);
  type VoiceCall = { callId: string; sessionId: string; preparing: boolean; negotiated?: boolean; accountPlan?: string;
    owner?: ReturnType<typeof createCodexVoiceGateway>; unsubscribe?: () => void };
  let voiceCall: VoiceCall | undefined;
  let voiceStop: Promise<void> = Promise.resolve();
  const voiceFailureListeners = new Set<(failure: { callId: string; message: string }) => void>();
  const voiceReady = () => alive && runtime.state().configured && runtime.state().provider_connected &&
    isMobileCodexAccount(providerNamespace);
  if (__DEV__) console.info('[NativeVoiceTiming]', JSON.stringify({ stage: 'host-bound', revision: 7 }));
  reportMobileDevVoice('host-bound', { revision: 7 });
  const voiceGateway: PrivateNativeVoiceGateway = {
    onFailure(listener) { voiceFailureListeners.add(listener); return () => { voiceFailureListeners.delete(listener); }; },
    async answerOffer(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !['employeeId', 'sessionId', 'callId', 'sdp', 'voice'].includes(key)) ||
          input.employeeId !== store.employeeId || typeof input.sessionId !== 'string') throw new Error('Original chat required for voice.');
      const { sessionId, ...body } = input;
      validateNativeInput(RUNTIME_API_ROUTE_DEFS.answerCodexVoiceOffer.requestBodySchema!, body);
      store.conversation(sessionId);
      if (!voiceReady()) throw new Error('Open your connected computer before starting voice.');
      if (voiceCall) throw new Error('Stop the current voice call before starting another.');
      const call: VoiceCall = { callId: input.callId, sessionId, preparing: true };
      voiceCall = call;
      const started = performance.now();
      const observed = new Set<string>();
      const mark = (stage: string) => {
        if (__DEV__ && observed.size < 16 && !observed.has(stage)) {
          observed.add(stage);
          console.info('[NativeVoiceTiming]', JSON.stringify({ stage, ms: Math.round(performance.now() - started) }));
          reportMobileDevVoice(stage, { ms: Math.round(performance.now() - started) });
        }
      };
      mark('offer');
      try {
        // End is synchronous in the UI, while native stop is asynchronous.
        // Finish that stop before starting another call on the same thread.
        await voiceStop;
        if (!voiceReady() || voiceCall !== call) throw new Error('Voice start was cancelled.');
        call.accountPlan = await mobileCodexVoicePlan(providerNamespace);
        if (!voiceReady() || voiceCall !== call) throw new Error('Voice start was cancelled.');
        if (!codexVoicePlanEligible(call.accountPlan)) throw new Error('Codex voice requires an eligible paid ChatGPT account or a configured voice-capable proxy.');
        mark('account-ready');
        const threadId = await store.prepareNativeVoiceThread(sessionId);
        call.preparing = false;
        if (!voiceReady() || voiceCall !== call) throw new Error('Voice start was cancelled.');
        mark('thread-ready');
        call.owner = createCodexVoiceGateway(mobileCodexVoiceRpc,
          () => voiceReady() && voiceCall === call, SUPPORTED_REALTIME_VOICES, {
            voiceInstructions: 'You are connected to the user’s Aglit mini computer on this phone. When asked to use its browser, files or terminal, delegate the work to the backing Codex agent in this same chat, which has the mini_computer tools. Wait for its actual results before claiming an action completed. The mini computer browser is separate from other iPhone apps.',
            getThreadId: async () => {
              if (store.nativeThreadId(sessionId) !== threadId) throw new Error('The native chat changed.');
              return threadId;
            },
          });
        const transcribe = createCodexVoiceTranscript(threadId, call.callId,
          transcript => store.publishNativeVoiceTranscript(sessionId, threadId, transcript), { stream: true });
        let failed = false;
        const failVoice = async (message?: string) => {
          if (failed || voiceCall !== call) return;
          failed = true;
          try {
            await store.publishNativeVoiceTranscript(sessionId, threadId, {
              id: `voice:${call.callId}:error`, role: 'assistant', realtimeSessionId: call.callId, source: 'native_voice_error',
              text: codexVoiceFailureMessage(message),
            });
          } finally {
            for (const listener of voiceFailureListeners) {
              try { listener({ callId: call.callId, message: codexVoiceFailureMessage(message) }); } catch {}
            }
            await voiceGateway.stop(call.callId);
          }
        };
        call.unsubscribe = mobileCodexVoiceRpc.subscribe(message => {
          if (voiceCall !== call) return;
          if (message.method === 'bridge/failed') { void failVoice().catch(() => {}); return; }
          if (message.params?.threadId !== threadId) return;
          // Development receipts contain stages only, never speech, SDP or IDs.
          if (['thread/realtime/started', 'thread/realtime/sdp', 'thread/realtime/transcript/done',
            'thread/realtime/item/completed', 'thread/realtime/error', 'thread/realtime/closed',
            'turn/started', 'item/tool/call'].includes(message.method ?? '')) mark(message.method!);
          void transcribe(message)?.catch(() => failVoice()).catch(() => {});
          if (message.method === 'turn/started' && typeof message.params.turn?.id === 'string')
            void store.observeNativeVoiceTurn(sessionId, threadId, message.params.turn.id).catch(() => {
              report?.({ operationId: 'nativeVoiceTurn', status: 503, error: 'The native voice turn could not be completed.' });
              void failVoice().catch(() => {});
            });
          if (message.method === 'thread/realtime/error') {
            reportMobileDevVoice('native-error', { message: String(message.params.message || 'Native realtime error') });
            if (__DEV__) console.warn('[NativeVoiceError]', String(message.params.message || 'Native realtime error')
              .replace(/https?:\/\/\S+/gi, '[URL]')
              .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
              .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
              .replace(/[A-Za-z0-9_+\/=-]{24,}/g, '[redacted]')
              .slice(0, 1000));
            void failVoice(String(message.params.message || '')).catch(() => {});
          } else if (call.negotiated && message.method === 'thread/realtime/closed')
            void failVoice().catch(() => {});
        });
        const answer = await call.owner.gateway.answerOffer({ callId: input.callId, sdp: input.sdp, voice: input.voice });
        call.negotiated = true;
        mark('negotiated');
        return answer;
      } catch (error) {
        mark('failed');
        call.unsubscribe?.();
        // A cancelled start may finish after a newer call acquired this chat.
        // Only the current call may release the store's native voice owner.
        if (voiceCall === call) store.releaseNativeVoiceThread(sessionId);
        call.owner?.close();
        if (voiceCall === call) voiceCall = undefined;
        throw error;
      }
    },
    async stop(callId) {
      const call = voiceCall;
      if (!call || call.callId !== callId) return;
      voiceCall = undefined;
      call.unsubscribe?.(); store.releaseNativeVoiceThread(call.sessionId);
      if (call.preparing) store.stop(call.sessionId);
      const stopping = voiceStop.then(async () => {
        try { await call.owner?.gateway.stop(callId); }
        finally { call.owner?.close(); }
      });
      voiceStop = stopping.catch(() => {});
      await stopping;
      if (voiceCall === call) voiceCall = undefined;
    },
  };
  const voice = { gateway: voiceGateway, close() { if (voiceCall) void voiceGateway.stop(voiceCall.callId); } };
  let pendingProjectTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingProjectActive = false, pendingProjectClosed = false;
  let pendingProjectOperation: AbortController | undefined;
  const wakeProjectSync = () => { for (const listener of projectSyncListeners) listener(); };
  const schedulePendingProjects = (delay = 30000) => {
    if (pendingProjectClosed) return;
    clearTimeout(pendingProjectTimer);
    pendingProjectTimer = setTimeout(() => { void registerPendingProjects(); }, delay);
  };
  const registerPendingProjects = async () => {
    if (pendingProjectClosed || pendingProjectActive || !alive || AppState.currentState !== 'active') return;
    pendingProjectActive = true;
    const controller = new AbortController(); pendingProjectOperation = controller;
    try {
      if (!computerRef || computerRef.accountNamespace === DEVICE_LOCAL_NAMESPACE) return;
      const tool = employeeTools.get(key), sync = tool?.projectSync;
      if (!sync) return;
      const assertOwner = await sync.acquireOwner(computerRef.accountNamespace);
      const current = () => {
        assertOwner(); computerStorageBinding(computerRef);
        if (!alive || pendingProjectClosed || controller.signal.aborted || AppState.currentState !== 'active' || employeeTools.get(key)?.projectSync !== sync)
          throw Error('Project synchronization scope changed');
      };
      current(); const pending = await runtime.pendingProjects(); current();
      for (const project of pending.slice(0, 8)) {
        current();
        // Let a complete copy/terminal action settle before moving its staging directory.
        if (runtime.projectFilesBusy() || localActionControllers.size || localApproval) break;
        const folder = await sync.initialize(project.name, {riskScore:20,toolReason:'Register a folder copied to the project drive'}, controller.signal);
        current();
        await followNativeProject(runtime, folder, wakeProjectSync, current);
        current();
        if (runtime.projectFilesBusy() || localActionControllers.size || localApproval) break;
        await runtime.promotePendingProject(project.path, folder.account_group_id!, current); current();
        wakeProjectSync();
      }
    } catch { /* Offline or ambiguous sources retain the original staged folder for the next foreground wake. */ }
    finally {
      if (pendingProjectOperation === controller) pendingProjectOperation = undefined;
      pendingProjectActive = false; schedulePendingProjects();
    }
  };
  const releaseProjectWorkspace = runtime.subscribeWorkspace(() => schedulePendingProjects(750));
  const projectForeground = AppState.addEventListener('change', state => {
    if (state === 'active') schedulePendingProjects(500);
    else pendingProjectOperation?.abort();
  });
  const closePendingProjects = () => {
    pendingProjectClosed = true; clearTimeout(pendingProjectTimer); pendingProjectOperation?.abort();
    releaseProjectWorkspace(); projectForeground.remove();
  };
  schedulePendingProjects(1000);
  const admissionReady = () => alive && !localApproval && localActionControllers.size === 0 && !voiceCall;
  async function readChatAttachment(input: Parameters<typeof base.request>[0]): Promise<{ status: number; body: unknown; bodyBase64?: string; headers?: Record<string, string> } | null> {
    if (!chatAttachments || input.operationId !== 'readSessionAsset' || !input.body || typeof input.body !== 'object' ||
        !('reference' in input.body) || typeof input.body.reference !== 'string' || !input.body.reference.includes('/chat-attachments/')) return null;
    try {
      if (input.version !== 1 || Object.keys(input.pathParams).length || Object.keys(input.query).some(key => key !== 'deviceId') ||
          (input.query.deviceId !== undefined && input.query.deviceId !== store.deviceId)) throw new Error('Invalid attachment request');
      validateNativeInput({ ...RUNTIME_API_ROUTE_DEFS.readSessionAsset.requestBodySchema!, additionalProperties: false }, input.body);
      const parsed = parseSessionAssetReference(input.body.reference);
      const routing = new URLSearchParams(parsed.reference.split('?')[1] ?? '');
      let invalidRouting = false;
      routing.forEach((_value, key) => {
        if (!['employeeId', 'deviceId', 't'].includes(key) || routing.getAll(key).length !== 1) invalidRouting = true;
      });
      if (!parsed.reference.startsWith('/session-assets/sessions/') || routing.get('employeeId') !== store.employeeId ||
          routing.get('deviceId') !== store.deviceId || invalidRouting ||
          (routing.has('t') && !/^\d{1,16}$/.test(routing.get('t')!)) ||
          ('employeeId' in input.body && input.body.employeeId !== store.employeeId) ||
          ('sessionId' in input.body && input.body.sessionId !== parsed.sessionId)) throw new Error('Foreign attachment scope');
      routing.delete('t');
      const reference = `${parsed.reference.split('?')[0]}?${routing}`;
      const found = store.conversation(parsed.sessionId).messages.some(message => message.attachments?.some(item => item.sessionAssetUri === reference));
      if (!found) return { status: 404, body: { error: 'Chat attachment unavailable' } };
      const image = await chatAttachments.read(parsed.sessionId, reference);
      if (!alive) throw new Error('Computer closed');
      return { status: 200, body: null, bodyBase64: image.bodyBase64, headers: { 'content-type': image.mimeType, 'cache-control': 'private, no-store' } };
    } catch { return { status: 400, body: { error: 'Invalid or unavailable chat attachment' } }; }
  }
  const bridge = { ...base, voice: voice.gateway,
    async openStream(input: Parameters<typeof base.openStream>[0], listener: Parameters<typeof base.openStream>[1]) {
      if (alive && runtime.state().configured && input.operationId === 'getRemoteDesktopWebRtcEvents') {
        return streams.openSignaling(input, event => {
          if (event.type === 'open') recordNativeComputerOperation({ operationId: input.operationId, status: event.status });
          listener(event);
        });
      }

      try { return await base.openStream(input, listener); }
      catch (error) { report?.({ operationId: input.operationId, status: 400, error: error instanceof Error ? error.message : 'Native stream failed' }); throw error; }
    },
    async request(input: Parameters<typeof base.request>[0]) {
      if (alive && runtime.state().configured && streams.handles(input.operationId)) {
        const reply = await readChatAttachment(input) ?? activity.readAsset(input) ?? await streams.request(input);
        if (reply.status === 200) {
          if (['getSessionLiveStreams', 'getLiveStreamState', 'startDesktopLiveStream'].includes(input.operationId)) initialPreview(input.pathParams.sessionId);
          if (input.operationId === 'getSessionLiveStreams' && input.query.includeSnapshots !== 'false') {
            const body = reply.body as { snapshots?: Record<string, unknown> };
            reply.body = { ...body, snapshots: { ...body.snapshots, ...activity.snapshots(input.pathParams.sessionId) } };
          } else if (input.operationId === 'getLiveStreamState') {
            reply.body = { ...(reply.body as Record<string, unknown>), ...activity.snapshots(input.pathParams.sessionId) };
          } else if (input.operationId === 'readSessionAsset' && input.body && typeof input.body === 'object' &&
              'reference' in input.body && typeof input.body.reference === 'string') {
            const asset = parseSessionAssetReference(input.body.reference);
            if (asset.assetPath.join('/') === 'live-streams/state.json') {
              reply.body = { ...(reply.body as Record<string, unknown>), ...activity.snapshots(asset.sessionId) };
            }
          }
        }
        report?.({ operationId: input.operationId, status: reply.status, ...(reply.status >= 400 ? { error: (reply.body as { error?: string }).error } : {}) });
        return { status: reply.status, headers: reply.headers ?? { 'content-type': 'application/json' }, bodyBase64: reply.bodyBase64 ?? nativeRuntimeBase64(JSON.stringify(reply.body)) };
      }
      const result = await base.request(input);
      if (input.operationId === 'stopChat' && voiceCall?.sessionId === input.pathParams.sessionId)
        await voiceGateway.stop(voiceCall.callId);
      if (alive && runtime.state().configured && result.status === 200 && input.operationId === 'getChat') initialPreview(input.pathParams.sessionId);
      const body = input.body as { params?: { name?: unknown; arguments?: { action?: unknown } } } | undefined;
      const tool = body?.params?.name, action = body?.params?.arguments?.action;
      report?.({ operationId: input.operationId, status: result.status,
        ...(typeof tool === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(tool) ? { tool } : {}),
        ...(typeof action === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(action) ? { action } : {}) });
      return result;
    },
    invalidate() { if (!alive) return; alive = false; releaseProjectShare(); if (projectToolRunners.get(key) === runProjectTool) projectToolRunners.delete(key); closePendingProjects(); if (admissionChecks.get(key) === admissionReady) admissionChecks.delete(key); projectSyncListeners.clear(); unbindLocalToolRunner(); for (const controller of localActionControllers) controller.abort(); notifyLocalApproval(null); localApprovalListeners.clear(); voice.close(); clearPreviewRetry(); void tasks.close(); if (taskStores.get(key) === openingTasks) { taskStores.delete(key); taskTools.delete(key); employeeTools.delete(key); } delegationDelivery.close(); taskForeground.remove(); previewRevision++; queuedPreview = null; pendingPreview = null; unsubscribeBrowserStreams(); unsubscribeActivity(); activity.invalidate(); base.invalidate(); void streams.invalidate().catch(() => {}); surface = null; windowSurface = null; },
  };
  hostRevokers.set(key, () => bridge.invalidate());
  admissionChecks.set(key, admissionReady);
  return { computer: runtime, bridge,
    subscribeProjectSync(listener: () => void) { projectSyncListeners.add(listener); return () => { projectSyncListeners.delete(listener); }; },
    subscribeLocalToolApproval(listener: (value: LocalApproval | null) => void) {
      localApprovalListeners.add(listener); listener(localApproval);
      return () => { localApprovalListeners.delete(listener); };
    },
    dismissLocalToolApproval(id: string) {
      if (localApproval?.id !== id) return;
      store.decideToolApproval(localApproval.sessionId, id, false);
      notifyLocalApproval(null);
    },
    releaseViewers: () => streams.releaseViewers(),
    get storageRecoveryNotice() {
      const kinds = missingSnapshots.get(key);
      const labels = [...(kinds ?? [])].filter(kind => kind !== 'task-owner')
        .map(kind => ({ workspace: 'files', sessions: 'chats', tasks: 'tasks' })[kind]);
      const missing = labels.length ? `Saved ${labels.join(', ')} weren’t found on this device. Your settings have been kept.` : '';
      const unavailable = kinds?.has('task-owner') ? 'Some saved tasks are unavailable to this agent. The original records are still on this device.' : '';
      return [missing, unavailable].filter(Boolean).join(' ');
    },
    dismissStorageRecoveryNotice() { missingSnapshots.delete(key); },
    setWindowSurface(value: WindowSurface | null) {
      if (!alive || value && windowSurface?.tag === value.tag && windowSurface.app === value.app && windowSurface.width === value.width && windowSurface.height === value.height) return;
      windowSurface = value;
      if (value?.app === 'browser') queuePreview();
    },
    setDesktopSurface(value: DesktopSurface) {
      if (!alive) return;
      if (surface?.tag === value.tag && surface.width === value.width && surface.height === value.height) { surface.input = value.input; return; }
      clearPreviewRetry();
      surface = value; previewRevision++; queuedPreview = null;
      if (pendingPreview) { pendingPreview = { ...pendingPreview, revision: previewRevision, desktopCaptured: false }; queuePreview(); }
    },
  };
}
