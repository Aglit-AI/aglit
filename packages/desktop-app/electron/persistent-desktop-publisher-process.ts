import { requireProviderMediaFanout } from '../shared/remote-media/remote-media-transport-policy';
import * as path from 'path';
import * as fs from 'fs';
import type { BrowserWindow as ElectronBrowserWindow, IpcMain } from 'electron';

import {
  PersistentDesktopPublisherLifecycle,
  type PersistentDesktopPublisherOrchestration,
  type PersistentDesktopPublisherProcess,
  type PersistentDesktopPublisherRelease,
} from './persistent-desktop-publisher-lifecycle';
import {
  PERSISTENT_DESKTOP_PUBLISHER_CHANNELS as channels,
  type PersistentDesktopPublisherStatus,
} from './persistent-desktop-publisher-contract';

export const isPersistentDesktopPublisherReadyStatus = (
  status: PersistentDesktopPublisherStatus
): boolean =>
  status.state === 'ready' &&
  typeof status.publisherSessionId === 'string' &&
  status.publisherSessionId.trim().length > 0;

export const isPersistentDesktopPublisherPeerCapacityFailure = (
  status: PersistentDesktopPublisherStatus
): boolean =>
  status.state === 'failed' &&
  /cannot create so many peerconnections/i.test(status.message?.trim() ?? '');

export const canReusePersistentDesktopPublisher = (
  current: PersistentDesktopPublisherOrchestration | null,
  next: PersistentDesktopPublisherOrchestration
): boolean =>
  Boolean(
    current &&
    current.deviceId === next.deviceId &&
    current.streamId === next.streamId &&
    current.streamType === next.streamType &&
    current.displayId === next.displayId &&
    current.appId === next.appId &&
    current.windowId === next.windowId &&
    (current.publicApiBaseUrl || '') === (next.publicApiBaseUrl || '')
  );

export const isSamePersistentDesktopPublisherOrchestration = (
  current: PersistentDesktopPublisherOrchestration | undefined,
  next: PersistentDesktopPublisherOrchestration
): boolean =>
  Boolean(
    current &&
    current.employeeId === next.employeeId &&
    current.deviceId === next.deviceId &&
    current.displayId === next.displayId &&
    current.streamId === next.streamId &&
    current.streamType === next.streamType &&
    current.sessionId === next.sessionId &&
    current.appId === next.appId &&
    current.appName === next.appName &&
    current.windowId === next.windowId &&
    current.windowTitle === next.windowTitle &&
    current.viewerSessionId === next.viewerSessionId &&
    current.forceRestart === next.forceRestart &&
    (current.publicApiBaseUrl || '') === (next.publicApiBaseUrl || '')
  );
import { resolvePersistentPublisherPublicApiBaseUrl } from './persistent-desktop-publisher-public-api';
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from './persistent-desktop-publisher-signing';

type BrowserWindowConstructor = new (
  options: Electron.BrowserWindowConstructorOptions
) => ElectronBrowserWindow;

const PACKAGED_ELECTRON_ARTIFACT_SEGMENTS = ['dist-electron', 'desktop-app', 'electron'] as const;

const resolvePackagedResourcesRoot = (appPath: string): string | null => {
  if (appPath.endsWith('.app')) {
    return path.join(appPath, 'Contents', 'Resources');
  }
  if (path.extname(appPath).toLowerCase() === '.exe') {
    return path.join(path.dirname(appPath), 'resources');
  }
  const marker = `${path.sep}app.asar${path.sep}`;
  const asarIndex = appPath.toLowerCase().lastIndexOf(marker.toLowerCase());
  if (asarIndex >= 0) {
    return appPath.slice(0, asarIndex);
  }
  const unpackedMarker = `${path.sep}app.asar.unpacked${path.sep}`;
  const unpackedIndex = appPath.toLowerCase().lastIndexOf(unpackedMarker.toLowerCase());
  if (unpackedIndex >= 0) {
    return appPath.slice(0, unpackedIndex);
  }
  return null;
};

const packagedPublisherArtifactCandidates = (resourcesRoot: string, filename: string): string[] => {
  const archivedArtifact = path.join(
    resourcesRoot,
    'app.asar',
    ...PACKAGED_ELECTRON_ARTIFACT_SEGMENTS,
    filename
  );
  const runtimeDeltaArtifact = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    ...PACKAGED_ELECTRON_ARTIFACT_SEGMENTS,
    filename
  );
  // Hardened packaged builds validate preload code against the signed ASAR. Loading a
  // runtime-delta preload leaves the bridge undefined even though renderer assets may be
  // loaded from app.asar.unpacked. Keep the stable preload inside the signed archive while
  // allowing the HTML/renderer implementation to follow the current runtime delta.
  return filename === 'persistent-desktop-publisher-preload.js'
    ? [archivedArtifact, runtimeDeltaArtifact]
    : [runtimeDeltaArtifact, archivedArtifact];
};

export const resolvePersistentDesktopPublisherArtifact = (
  release: PersistentDesktopPublisherRelease,
  filename: string
): string => {
  const resourcesRoot = resolvePackagedResourcesRoot(release.appPath);
  const candidates = [
    ...(resourcesRoot ? packagedPublisherArtifactCandidates(resourcesRoot, filename) : []),
    path.join(path.dirname(release.appPath), filename),
    path.join(__dirname, filename),
  ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? path.join(__dirname, filename);
};

class ElectronPublisherProcess implements PersistentDesktopPublisherProcess {
  private booted = false;
  private peerConnectionCapacityExhausted = false;
  private published = false;
  private desired: PersistentDesktopPublisherOrchestration | null = null;
  private readonly requests = new Map<string, PersistentDesktopPublisherOrchestration>();
  private readonly readyRequests = new Set<string>();
  private readonly waiters = new Map<
    string,
    Set<{ resolve: () => void; reject: (error: Error) => void }>
  >();

  constructor(readonly window: ElectronBrowserWindow) {}
  get pid() {
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) return undefined;
    const pid = this.window.webContents.getOSProcessId();
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  }
  isAlive() {
    return (
      !this.window.isDestroyed() &&
      !this.window.webContents.isDestroyed() &&
      this.window.webContents.isCrashed?.() !== true &&
      this.pid !== undefined
    );
  }
  isPeerConnectionCapacityExhausted() {
    return this.peerConnectionCapacityExhausted;
  }
  isReady() {
    return this.published;
  }
  get desiredPublicApiBaseUrl() {
    return this.desired?.publicApiBaseUrl;
  }
  updateRelease() {}
  private requestKey(request: PersistentDesktopPublisherOrchestration): string {
    return request.viewerSessionId
      ? `viewer:${request.viewerSessionId}`
      : `scope:${[
          request.deviceId,
          request.sessionId,
          request.employeeId,
          request.streamId,
        ].join('\u001f')}`;
  }
  private settleRequest(key: string, error?: Error) {
    const waiters = this.waiters.get(key);
    if (!waiters) return;
    for (const waiter of waiters) error ? waiter.reject(error) : waiter.resolve();
    this.waiters.delete(key);
  }
  async orchestrate(request: PersistentDesktopPublisherOrchestration) {
    const reusesPublishedCapture =
      this.published && canReusePersistentDesktopPublisher(this.desired, request);
    this.desired = request;
    const requestKey = this.requestKey(request);
    // Every authorized wake must refresh the renderer's scope and acknowledge current
    // media readiness. Cached acknowledgements outlive idle teardown and registry resets.
    this.requests.set(requestKey, request);
    this.readyRequests.delete(requestKey);
    // Readiness is also the acknowledgement that the renderer accepted this
    // orchestration scope. Keeping the previous `published` value here made
    // waitUntilReady() resolve before the IPC message was handled whenever the
    // capture itself was reusable. A viewer could consequently receive a
    // successful orchestration response while its input channel was never added
    // to the renderer's discovery scopes.
    console.info('[PersistentDesktopPublisher] orchestrate-process', {
      pid: this.pid,
      employeeId: request.employeeId,
      deviceId: request.deviceId,
      sessionId: request.sessionId,
      streamId: request.streamId,
      streamType: request.streamType,
      reusesPublishedCapture,
      scopeKey: [request.deviceId, request.employeeId, request.streamId].join(
        '\u001f'
      ),
      timestamp: new Date().toISOString(),
    });
    if (this.booted && this.isAlive()) this.window.webContents.send(channels.orchestrate, request);
  }
  waitUntilReady(request?: PersistentDesktopPublisherOrchestration): Promise<void> {
    if (!request) {
      if (this.booted) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const waiters = this.waiters.get('boot') ?? new Set();
        waiters.add({ resolve, reject });
        this.waiters.set('boot', waiters);
      });
    }
    const key = this.requestKey(request);
    if (this.readyRequests.has(key)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiters = this.waiters.get(key) ?? new Set();
      waiters.add({ resolve, reject });
      this.waiters.set(key, waiters);
    });
  }
  handleStatus(status: PersistentDesktopPublisherStatus) {
    console.info('[PersistentDesktopPublisher] process-status', {
      pid: this.pid,
      state: status.state,
      sessionId: status.sessionId,
      publisherSessionId: status.publisherSessionId,
      viewerSessionId: status.viewerSessionId,
      message: status.message,
      disconnectDiagnostic: status.disconnectDiagnostic,
      timestamp: new Date().toISOString(),
    });
    if (status.state === 'booted') {
      this.booted = true;
      if (this.desired) this.window.webContents.send(channels.orchestrate, this.desired);
      this.settleRequest('boot');
    }
    if (isPersistentDesktopPublisherPeerCapacityFailure(status)) {
      // Viewer requests are supersedable, but capacity exhaustion is process-wide. Retain the
      // signal even if this viewer is already stale so the next orchestration replaces the
      // hidden renderer instead of retrying forever in the exhausted Chromium process.
      this.peerConnectionCapacityExhausted = true;
    }
    // Readiness is leased by the currently published Cloudflare session. A peer
    // reconnect invalidates the previous session immediately; retaining `true`
    // here made the supervisor reuse a session which Cloudflare had already
    // removed from viewer discovery.
    if (status.state === 'reconnecting' || status.state === 'closed') {
      this.published = false;
      this.readyRequests.clear();
    } else if (isPersistentDesktopPublisherReadyStatus(status)) {
      this.published = true;
    }
    const matchingKeys = [...this.requests]
      .filter(([, request]) =>
        status.viewerSessionId
          ? request.viewerSessionId === status.viewerSessionId
          : !request.viewerSessionId && request.sessionId === status.sessionId
      )
      .map(([key]) => key);
    if (status.state === 'failed') {
      const error = new Error(status.message || 'Persistent publisher failed');
      const keys = status.viewerSessionId ? matchingKeys : [...this.waiters.keys()];
      for (const key of keys) this.settleRequest(key, error);
      return;
    }
    if (isPersistentDesktopPublisherReadyStatus(status)) {
      for (const key of matchingKeys) {
        this.readyRequests.add(key);
        this.settleRequest(key);
      }
    }
  }
  async stop() {
    if (!this.window.isDestroyed()) this.window.destroy();
  }
  async suspend() {
    this.published = false;
    this.readyRequests.clear();
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(channels.suspend);
    }
  }
}

export const createElectronPersistentDesktopPublisherLifecycle = (options: {
  BrowserWindow: BrowserWindowConstructor;
  ipcMain: IpcMain;
  userDataPath: string;
  deviceId: string;
  publicApiBaseUrl?: string;
  prepareCapture(webContentsId: number, request: PersistentDesktopPublisherOrchestration): void;
  dispatchInput(
    request: PersistentDesktopPublisherOrchestration,
    packet: Record<string, unknown>
  ): Promise<void>;
}): PersistentDesktopPublisherLifecycle & {
  authorizeSourceScope(request: PersistentDesktopPublisherOrchestration): Promise<void>;
} => {
  requireProviderMediaFanout();
  const processes = new Map<number, ElectronPublisherProcess>();
  const identity = readManagedDeviceIdentity(options.userDataPath, options.deviceId);
  const fallbackPublicApiBaseUrl = options.publicApiBaseUrl || 'https://console.aglit.ai';
  const resolveSignedRequestBaseUrl = (requestOrigin?: string | null) =>
    resolvePersistentPublisherPublicApiBaseUrl(fallbackPublicApiBaseUrl, fetch, requestOrigin);
  const current = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
    const process = processes.get(event.sender.id);
    if (!process) throw new Error('Untrusted persistent publisher IPC sender');
    return process;
  };
  options.ipcMain.on(channels.status, (event, status: PersistentDesktopPublisherStatus) => {
    current(event).handleStatus(status);
  });
  options.ipcMain.handle(channels.prepareCapture, (event, request) => {
    current(event);
    options.prepareCapture(event.sender.id, request);
  });
  options.ipcMain.handle(channels.identity, event => {
    current(event);
    return { deviceId: identity.deviceId, keyFingerprint: identity.keyFingerprint };
  });
  options.ipcMain.handle(channels.invokeManagedDevice, async (event, request) => {
    const publisherProcess = current(event);
    if (
      request.deviceId !== identity.deviceId ||
      request.keyFingerprint !== identity.keyFingerprint
    ) {
      throw new Error('Managed-device publisher signature scope mismatch');
    }
    // Origin selection is centralized. A signed orchestration origin is honored only after
    // strict HTTPS origin validation; otherwise the runtime's configured control plane applies.
    const baseUrl = await resolveSignedRequestBaseUrl(publisherProcess.desiredPublicApiBaseUrl);
    console.info('[PersistentDesktopPublisher] invoke-managed-device', {
      deviceId: identity.deviceId,
      publicApiOrigin: baseUrl,
      path: request.path,
    });
    const payload = await signedManagedDeviceRequest({
      baseUrl,
      body: request.body,
      deviceId: identity.deviceId,
      method: request.method,
      path: request.path,
      privateKey: identity.privateKey,
    });
    return payload;
  });
  options.ipcMain.handle(channels.discoverOrchestration, async (event, request) => {
    const publisherProcess = current(event);
    const scopePath = `/remote-access/api/devices/${encodeURIComponent(request.deviceId)}/chats/${encodeURIComponent(request.sessionId)}/remote-desktop/realtime/agents/${encodeURIComponent(request.employeeId)}/orchestration?streamId=${encodeURIComponent(request.streamId)}`;
    return signedManagedDeviceRequest({
      baseUrl: await resolveSignedRequestBaseUrl(publisherProcess.desiredPublicApiBaseUrl),
      deviceId: identity.deviceId,
      method: 'GET',
      path: scopePath,
      privateKey: identity.privateKey,
    });
  });
  options.ipcMain.handle(channels.dispatchInput, async (event, payload) => {
    current(event);
    await options.dispatchInput(payload.request, payload.packet);
  });

  const lifecycle = new PersistentDesktopPublisherLifecycle(async release => {
    console.info('[PersistentDesktopPublisher] create-process', {
      fingerprint: release.fingerprint,
      appPath: release.appPath,
    });
    const window = new options.BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      title: 'Aglit Desktop Publisher',
      webPreferences: {
        preload: resolvePersistentDesktopPublisherArtifact(
          release,
          'persistent-desktop-publisher-preload.js'
        ),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webSecurity: true,
      },
    });
    window.webContents.setBackgroundThrottling?.(false);
    window.webContents.on('console-message', (_event, level, message) => {
      if (
        !message.includes('[PersistentDesktopPublisher]') &&
        !message.includes('[CloudflareRealtimePublisher]')
      ) {
        return;
      }
      const write = level >= 3 ? console.error : level === 2 ? console.warn : console.info;
      write('[PersistentDesktopPublisherRenderer]', message);
    });
    const process = new ElectronPublisherProcess(window);
    const webContentsId = window.webContents.id;
    processes.set(webContentsId, process);
    // BrowserWindow's `closed` event can precede final renderer IPC while Chromium drains the
    // renderer. Removing trust at that point turns an intentional publisher handoff into noisy
    // "Untrusted persistent publisher IPC sender" failures. Keep the exact WebContents identity
    // trusted until Electron confirms that the sender itself is destroyed.
    window.webContents.once('destroyed', () => processes.delete(webContentsId));
    window.webContents.on('render-process-gone', (_event, details) => {
      console.error('[PersistentDesktopPublisher] renderer-process-gone', {
        pid: process.pid,
        reason: details.reason,
        exitCode: details.exitCode,
        timestamp: new Date().toISOString(),
      });
      processes.delete(webContentsId);
      if (!window.isDestroyed()) window.destroy();
      void lifecycle.recoverExitedProcess(process).catch(error => {
        console.error('[PersistentDesktopPublisher] renderer recovery failed', error);
      });
    });
    await window.loadFile(
      resolvePersistentDesktopPublisherArtifact(release, 'persistent-desktop-publisher.html')
    );
    return process;
  });
  // A persisted scope is routing context, never an authorization grant. Reuse the
  // canonical signed-device read to revalidate current registration/key authority.
  const authorizeSourceScope = async (request: PersistentDesktopPublisherOrchestration) => {
    if (request.deviceId !== identity.deviceId) throw new Error('publisher_scope_required');
    const scopePath = `/remote-access/api/devices/${encodeURIComponent(request.deviceId)}/chats/${encodeURIComponent(request.sessionId)}/remote-desktop/realtime/agents/${encodeURIComponent(request.employeeId)}/orchestration?streamId=${encodeURIComponent(request.streamId)}`;
    const response = await signedManagedDeviceRequest({
      baseUrl: await resolveSignedRequestBaseUrl(request.publicApiBaseUrl),
      deviceId: identity.deviceId,
      method: 'GET',
      path: scopePath,
      privateKey: identity.privateKey,
    }) as { deviceId?: string; sessionId?: string; employeeId?: string };
    if (response.deviceId !== request.deviceId || response.sessionId !== request.sessionId ||
        response.employeeId !== request.employeeId) throw new Error('publisher_scope_required');
  };
  return Object.assign(lifecycle, { authorizeSourceScope });
};
