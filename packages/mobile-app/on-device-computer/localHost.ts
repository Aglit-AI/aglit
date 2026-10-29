import { requireMobileComputerTerms } from './mobileComputerTerms';
import { createNativeActivityStreams } from './nativeActivityStreams';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';
import * as Crypto from 'expo-crypto';
import { OnDeviceComputer } from './runtime';
import { openComputerPersistence, openNativeSessionPersistence } from './persistence';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';
import { NativeSessionStore, normalizeNativeHarnessEvents } from './sessionStore';
import { createMobileNativeRuntime, nativeRuntimeBase64 } from './nativeRuntime';
import { bindNativeCodexAccount, mobileComputerInstructions } from './provider';
import { validateNativeInput } from './schemaValidation';
import { createMobileNativeStreamRuntime } from './nativeStreamRuntime';
import { createMobileForegroundPublisher, type MobileStreamInput } from './mobileLiveStream';
import { snapshotMobileDesktopView } from './mobileCapture';

export type WindowSurface = { app: 'browser' | 'terminal' | 'files'; tag: number; width: number; height: number };
export type DesktopSurface = { tag: number; width: number; height: number; input(input: MobileStreamInput, signal: AbortSignal): Promise<boolean> };

const computers = new Map<string, Promise<OnDeviceComputer>>();
const sessionStores = new Map<string, Promise<NativeSessionStore>>();
const browserActions = new Set(['browser_navigate', 'browser_inspect', 'browser_click', 'browser_type', 'browser_back', 'browser_tab_open', 'browser_tab_close', 'browser_tab_select']);
const cacheKey = (computer?: LocalComputerRef) => computer ? computerStorageBinding(computer).cacheKey : 'legacy-compatibility';
/** No-argument access preserves the old native QA/setup entrypoint. Product callers
 * must pass a ref issued by the authenticated native account registry. */
export function getLocalComputer(computerRef?: LocalComputerRef) {
  const key = cacheKey(computerRef); // Validates the opaque ref before changing provider scope.
  bindNativeCodexAccount(computerRef?.accountNamespace);
  let opening = computers.get(key);
  if (!opening) {
    opening = openComputerPersistence(computerRef).then(OnDeviceComputer.open).catch(error => { computers.delete(key); throw error; });
    computers.set(key, opening);
  }
  return opening;
}
export type NativeRuntimeDiagnostic = { operationId: string; status: number; error?: string; tool?: string; action?: string };
export async function openLocalHost(report?: (event: NativeRuntimeDiagnostic) => void, computerRef?: LocalComputerRef) {
  await requireMobileComputerTerms();
  const key = cacheKey(computerRef);
  const runtime = await getLocalComputer(computerRef);
  let sessions = sessionStores.get(key);
  if (!sessions) { sessions = (async () => {
    const persistence = await openNativeSessionPersistence(computerRef);
    return NativeSessionStore.open({
      agentId: persistence.agentId, deviceId: runtime.state().device_id,
      state: () => runtime.state(), persistence, uuid: Crypto.randomUUID,
      runner: ({ threadId, timing }, publish) => runtime.createSessionRunner({
        threadId, timing, instructions: mobileComputerInstructions(runtime.state().assistant_name, runtime.state().system_prompt),
        publish: normalizeNativeHarnessEvents(publish),
      }),
    });
  })().catch(error => { sessionStores.delete(key); throw error; });
  sessionStores.set(key, sessions); }
  const store = await sessions;
  let surface: DesktopSurface | null = null;
  let windowSurface: WindowSurface | null = null;
  const ownedStreamBindings = new Set(['stream-only-device', `stream-only-device-${store.agentId}`]);
  const streams = createMobileNativeStreamRuntime({
    agentId: store.agentId, deviceId: store.deviceId, uuid: Crypto.randomUUID, validate: validateNativeInput,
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
  const activity = createNativeActivityStreams({
    agentId: store.agentId, deviceId: store.deviceId, uuid: Crypto.randomUUID, encode: nativeRuntimeBase64,
    assertSession: id => { store.conversation(id); }, getFile: path => { const value = runtime.cachedFile(path); if (value === undefined) throw new Error('File preview unavailable'); return value; },
    validate: validateNativeInput, publish: (id, stream) => store.publishLiveStream(id, stream),
  });
  const unsubscribeActivity = store.subscribe(event => {
    try { activity.receive(event); }
    catch (error) { report?.({ operationId: 'nativeActivity', status: 503, error: error instanceof Error ? error.message : 'Native activity unavailable' }); }
  });
  let alive = true, previewRevision = 0, previewInFlight = false;
  let pendingPreview: { sessionId: string; revision: number; expiresAt: number } | null = null;
  let queuedPreview: { sessionId: string; surface: DesktopSurface; revision: number } | null = null;
  function finishPreview(revision: number) {
    if (pendingPreview?.revision === revision) pendingPreview = null;
    if (queuedPreview?.revision === revision) queuedPreview = null;
  }
  function queuePreview() {
    if (!alive || !pendingPreview || pendingPreview.expiresAt < Date.now()) { pendingPreview = null; return; }
    if (!surface) return;
    queuedPreview = { sessionId: pendingPreview.sessionId, surface, revision: pendingPreview.revision };
    void capturePreview();
  }
  async function capturePreview() {
    if (!alive || previewInFlight || !queuedPreview) return;
    const request = queuedPreview; queuedPreview = null; previewInFlight = true;
    try {
      const image = await snapshotMobileDesktopView(request.surface.tag);
      if (!alive || previewRevision !== request.revision || surface !== request.surface) return;
      store.conversation(request.sessionId);
      streams.publishDesktopFrame(request.sessionId, image);
      // Browser activation registers its surface in a React effect. Resolve it
      // after desktop capture, and retain one short-lived receipt if not ready.
      const browserWindow = windowSurface;
      if (browserWindow?.app === 'browser') {
        const browserImage = await snapshotMobileDesktopView(browserWindow.tag);
        if (!alive || previewRevision !== request.revision || surface !== request.surface || windowSurface !== browserWindow) return;
        store.conversation(request.sessionId);
        streams.publishBrowserFrame(request.sessionId, browserImage, { width: browserWindow.width, height: browserWindow.height });
        finishPreview(request.revision);
      }
    } catch (error) {
      if (alive && previewRevision === request.revision && surface === request.surface) {
        report?.({ operationId: 'desktopPreviewFrame', status: 503, error: error instanceof Error ? error.message : 'Unable to capture the mini desktop' });
      }
    } finally {
      previewInFlight = false;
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
    if (typeof action !== 'string' || !browserActions.has(action)) return;
    // A newer browser action supersedes any pending older pixels. Keep at most
    // one native snapshot in flight and one latest completion waiting behind it.
    const revision = ++previewRevision; queuedPreview = null; pendingPreview = null;
    try {
      store.conversation(event.sessionId); // A real chat, never a stream-only alias or webpage selector.
      streams.ensureDesktop(event.sessionId);
      if (event.type === 'tool_complete') {
        pendingPreview = { sessionId: event.sessionId, revision, expiresAt: Date.now() + 10000 };
        queuePreview();
      }
    } catch (error) {
      report?.({ operationId: 'ensureDesktopLiveStream', status: 503, error: error instanceof Error ? error.message : 'Unable to announce the mini desktop' });
    }
  });
  const base = createMobileNativeRuntime({ computer: runtime, sessions: store, state: () => runtime.state(), validate: validateNativeInput, report });
  const bridge = { ...base,
    async openStream(input: Parameters<typeof base.openStream>[0], listener: Parameters<typeof base.openStream>[1]) {
      try { return await base.openStream(input, listener); }
      catch (error) { report?.({ operationId: input.operationId, status: 400, error: error instanceof Error ? error.message : 'Native stream failed' }); throw error; }
    },
    async request(input: Parameters<typeof base.request>[0]) {
      if (alive && runtime.state().configured && streams.handles(input.operationId)) {
        const reply = activity.readAsset(input) ?? await streams.request(input);
        if (reply.status === 200) {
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
        if (reply.status >= 400) console.warn('[mobile-stream]', input.operationId, (reply.body as {error?:string}).error);
        return { status: reply.status, headers: reply.headers ?? { 'content-type': 'application/json' }, bodyBase64: reply.bodyBase64 ?? nativeRuntimeBase64(JSON.stringify(reply.body)) };
      }
      const result = await base.request(input);
      const body = input.body as { params?: { name?: unknown; arguments?: { action?: unknown } } } | undefined;
      const tool = body?.params?.name, action = body?.params?.arguments?.action;
      report?.({ operationId: input.operationId, status: result.status,
        ...(typeof tool === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(tool) ? { tool } : {}),
        ...(typeof action === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(action) ? { action } : {}) });
      return result;
    },
    invalidate() { if (!alive) return; alive = false; previewRevision++; queuedPreview = null; pendingPreview = null; unsubscribeBrowserStreams(); unsubscribeActivity(); activity.invalidate(); base.invalidate(); void streams.invalidate().catch(() => {}); surface = null; windowSurface = null; },
  };
  return { computer: runtime, bridge, releaseViewers: () => streams.releaseViewers(),
    setWindowSurface(value: WindowSurface | null) {
      if (!alive || value && windowSurface?.tag === value.tag && windowSurface.app === value.app && windowSurface.width === value.width && windowSurface.height === value.height) return;
      windowSurface = value;
      if (value?.app === 'browser') queuePreview();
    },
    setDesktopSurface(value: DesktopSurface) {
      if (!alive) return;
      if (surface?.tag === value.tag && surface.width === value.width && surface.height === value.height) { surface.input = value.input; return; }
      surface = value; previewRevision++; queuedPreview = null;
      if (pendingPreview) { pendingPreview = { ...pendingPreview, revision: previewRevision }; queuePreview(); }
    },
  };
}
