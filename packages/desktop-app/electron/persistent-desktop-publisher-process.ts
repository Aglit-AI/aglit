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
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from './persistent-desktop-publisher-signing';

type BrowserWindowConstructor = new (
  options: Electron.BrowserWindowConstructorOptions
) => ElectronBrowserWindow;

const publisherArtifact = (
  release: PersistentDesktopPublisherRelease,
  filename: string
): string => {
  const candidates = release.appPath.endsWith('.app')
    ? [
        path.join(
          release.appPath,
          'Contents',
          'Resources',
          'app.asar',
          'dist-electron',
          'desktop-app',
          'electron',
          filename
        ),
        path.join(
          release.appPath,
          'Contents',
          'Resources',
          'app.asar.unpacked',
          'dist-electron',
          'desktop-app',
          'electron',
          filename
        ),
      ]
    : [
        path.join(
          path.dirname(release.appPath),
          'dist-electron',
          'desktop-app',
          'electron',
          filename
        ),
      ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? path.join(__dirname, filename);
};

class ElectronPublisherProcess implements PersistentDesktopPublisherProcess {
  private booted = false;
  private published = false;
  private desired: PersistentDesktopPublisherOrchestration | null = null;
  private readonly waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  constructor(readonly window: ElectronBrowserWindow) {}
  get pid() {
    return this.window.webContents.getOSProcessId();
  }
  isAlive() {
    return !this.window.isDestroyed() && !this.window.webContents.isDestroyed();
  }
  updateRelease() {}
  async orchestrate(request: PersistentDesktopPublisherOrchestration) {
    this.desired = request;
    this.published = false;
    console.info('[PersistentDesktopPublisher] orchestrate-process', {
      pid: this.pid,
      agentId: request.agentId,
      deviceId: request.deviceId,
      sessionId: request.sessionId,
      streamId: request.streamId,
      streamType: request.streamType,
      workspaceId: request.workspaceId,
      scopeKey: [request.deviceId, request.workspaceId, request.agentId, request.streamId].join(
        '\u001f'
      ),
      timestamp: new Date().toISOString(),
    });
    if (this.booted && this.isAlive()) this.window.webContents.send(channels.orchestrate, request);
  }
  waitUntilReady(): Promise<void> {
    if (this.desired ? this.published : this.booted) return Promise.resolve();
    return new Promise((resolve, reject) => this.waiters.add({ resolve, reject }));
  }
  handleStatus(status: PersistentDesktopPublisherStatus) {
    console.info('[PersistentDesktopPublisher] process-status', {
      pid: this.pid,
      state: status.state,
      sessionId: status.sessionId,
      publisherSessionId: status.publisherSessionId,
      timestamp: new Date().toISOString(),
    });
    if (status.state === 'booted') {
      this.booted = true;
      if (this.desired) this.window.webContents.send(channels.orchestrate, this.desired);
    }
    if (status.state === 'ready') this.published = true;
    if (status.state === 'failed') {
      const error = new Error(status.message || 'Persistent publisher failed');
      for (const waiter of this.waiters) waiter.reject(error);
      this.waiters.clear();
      return;
    }
    if (this.desired ? this.published : this.booted) {
      for (const waiter of this.waiters) waiter.resolve();
      this.waiters.clear();
    }
  }
  async stop() {
    if (!this.window.isDestroyed()) this.window.destroy();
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
}): PersistentDesktopPublisherLifecycle => {
  const processes = new Map<number, ElectronPublisherProcess>();
  const identity = readManagedDeviceIdentity(options.userDataPath, options.deviceId);
  const baseUrl = options.publicApiBaseUrl || 'https://app.aglit.ai';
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
    current(event);
    if (
      request.deviceId !== identity.deviceId ||
      request.keyFingerprint !== identity.keyFingerprint
    ) {
      throw new Error('Managed-device publisher signature scope mismatch');
    }
    return signedManagedDeviceRequest({
      baseUrl,
      body: request.body,
      deviceId: identity.deviceId,
      method: request.method,
      path: request.path,
      privateKey: identity.privateKey,
    });
  });
  options.ipcMain.handle(channels.discoverOrchestration, async (event, request) => {
    current(event);
    const scopePath = `/remote-access/api/devices/${encodeURIComponent(request.deviceId)}/workspaces/${encodeURIComponent(request.workspaceId)}/chats/${encodeURIComponent(request.sessionId)}/remote-desktop/realtime/agents/${encodeURIComponent(request.agentId)}/orchestration`;
    return signedManagedDeviceRequest({
      baseUrl,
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

  return new PersistentDesktopPublisherLifecycle(async release => {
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
        preload: publisherArtifact(release, 'persistent-desktop-publisher-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webSecurity: true,
      },
    });
    window.webContents.setBackgroundThrottling?.(false);
    const process = new ElectronPublisherProcess(window);
    const webContentsId = window.webContents.id;
    processes.set(webContentsId, process);
    window.on('closed', () => processes.delete(webContentsId));
    await window.loadFile(publisherArtifact(release, 'persistent-desktop-publisher.html'));
    return process;
  });
};
