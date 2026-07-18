import 'reflect-metadata';

import { app, BrowserWindow, desktopCapturer, ipcMain, screen, session } from 'electron';

import {
  RuntimeGenerationSupervisor,
  RuntimeSupervisorAlreadyRunningError,
  startRuntimeGenerationSupervisor,
} from '../api/src/services/deploy/runtime-generation-supervisor';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';
import { createElectronPersistentDesktopPublisherLifecycle } from './persistent-desktop-publisher-process';

type CaptureTarget = PersistentDesktopPublisherOrchestration & { requestedAt: number };

const pendingCaptureTargets = new Map<number, CaptureTarget>();
const CAPTURE_TARGET_TTL_MS = 30_000;

const cleanCaptureTargets = (): void => {
  const cutoff = Date.now() - CAPTURE_TARGET_TTL_MS;
  for (const [webContentsId, target] of pendingCaptureTargets) {
    if (target.requestedAt < cutoff) {
      pendingCaptureTargets.delete(webContentsId);
    }
  }
};

const requestWebContentsId = (request: any): number | null => {
  const id = Number(
    (
      request as {
        frame?: { webContents?: { id?: number }; webContentsId?: number };
        webContents?: { id?: number };
      }
    ).frame?.webContents?.id ??
      (request as any).frame?.webContentsId ??
      (request as any).webContents?.id
  );
  return Number.isFinite(id) && id > 0 ? id : null;
};

const findCaptureTarget = (webContentsId: number | null): CaptureTarget | null => {
  cleanCaptureTargets();
  if (webContentsId !== null) {
    const exact = pendingCaptureTargets.get(webContentsId);
    if (exact) {
      return exact;
    }
  }
  return (
    [...pendingCaptureTargets.values()].sort(
      (left, right) => right.requestedAt - left.requestedAt
    )[0] ?? null
  );
};

const normalize = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

const enumerateCaptureSources = async (
  types: Array<'screen' | 'window'>,
  timeoutMs = 30_000
): Promise<Electron.DesktopCapturerSource[]> => {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      desktopCapturer.getSources({
        types,
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`desktopCapturer.getSources timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

const syntheticDesktopSource = (target: CaptureTarget | null): Electron.DesktopCapturerSource => {
  const displays = screen
    .getAllDisplays()
    .slice()
    .sort((left, right) => left.id - right.id);
  const displayId =
    typeof target?.displayId === 'number' && Number.isFinite(target.displayId)
      ? String(target.displayId)
      : normalize(target?.streamId).startsWith('display-')
        ? normalize(target?.streamId).slice('display-'.length)
        : '';
  const displayIndex = /^\d+$/.test(displayId)
    ? Math.max(0, Number.parseInt(displayId, 10) - 1)
    : 0;
  const display =
    displays.find(candidate => String(candidate.id) === displayId) ??
    displays[displayIndex] ??
    displays[0];
  const resolvedIndex = display
    ? Math.max(
        0,
        displays.findIndex(candidate => candidate.id === display.id)
      )
    : displayIndex;
  return {
    id: `screen:${resolvedIndex}:0`,
    name: `Screen ${resolvedIndex + 1}`,
    display_id: display ? String(display.id) : displayId,
    thumbnail: null as any,
    appIcon: null as any,
  };
};

const selectCaptureSource = async (
  target: CaptureTarget | null
): Promise<Electron.DesktopCapturerSource | null> => {
  const wantsDesktop = !target || target.streamType === 'desktop';
  // Electron accepts the stable `screen:<index>:0` descriptor returned below. Calling
  // desktopCapturer.getSources() before every getDisplayMedia request adds no information for a
  // display target and can hang for 30 seconds under macOS capture pressure. That delay outlives
  // the viewer startup timeout, causing the browser to close before the fallback is granted and
  // multiplying retries/logs. Reserve enumeration for window/app capture where source matching is
  // actually required.
  if (wantsDesktop) {
    return syntheticDesktopSource(target);
  }
  let sources: Electron.DesktopCapturerSource[] = [];
  try {
    sources = await enumerateCaptureSources(['window']);
  } catch (error) {
    console.warn('[DeploySupervisor] Capture source enumeration did not complete:', error);
    throw error;
  }
  if (sources.length === 0) {
    return null;
  }
  if (!target) {
    return sources[0] ?? null;
  }

  const ids = [target.windowId, target.appId, target.streamId].map(normalize).filter(Boolean);
  const names = [target.windowTitle, target.appName].map(normalize).filter(Boolean);
  return (
    sources.find(source => ids.some(id => normalize(source.id) === id)) ??
    sources.find(source => ids.some(id => normalize(source.id).includes(id))) ??
    sources.find(source => names.some(name => normalize(source.name).includes(name))) ??
    sources[0] ??
    null
  );
};

const configureDisplayMedia = (): void => {
  const setHandler = session.defaultSession.setDisplayMediaRequestHandler as any;
  setHandler.call(
    session.defaultSession,
    async (request: any, callback: (selection: any) => void) => {
      const webContentsId = requestWebContentsId(request);
      const target = findCaptureTarget(webContentsId);
      try {
        const source = await selectCaptureSource(target);
        if (!source) {
          callback({ video: false, audio: false });
          return;
        }
        console.info('[DeploySupervisor] Granting persistent desktop capture', {
          sourceId: source.id,
          sourceName: source.name,
          streamId: target?.streamId ?? null,
          streamType: target?.streamType ?? null,
          webContentsId,
        });
        callback({ video: source, audio: false });
      } catch (error) {
        console.error('[DeploySupervisor] Failed to select desktop capture source:', error);
        callback({ video: false, audio: false });
      } finally {
        if (webContentsId !== null) {
          pendingCaptureTargets.delete(webContentsId);
        }
      }
    },
    { useSystemPicker: false }
  );
};

const configureUserDataPath = (): void => {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
  if (userDataPath) {
    app.setPath('userData', userDataPath);
  }
};

configureUserDataPath();

app
  .whenReady()
  .then(async () => {
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }

    const managedDeviceId = (
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID ||
      process.env.AGLIT_MANAGED_DEVICE_ID ||
      ''
    ).trim();
    let supervisor: RuntimeGenerationSupervisor | null = null;
    const persistentPublisherLifecycle = managedDeviceId
      ? (() => {
          configureDisplayMedia();
          return createElectronPersistentDesktopPublisherLifecycle({
            BrowserWindow,
            ipcMain,
            userDataPath: app.getPath('userData'),
            deviceId: managedDeviceId,
            publicApiBaseUrl:
              process.env.AGLIT_PUBLIC_API_BASE_URL?.trim() || 'https://app.aglit.ai',
            prepareCapture(webContentsId, request) {
              pendingCaptureTargets.set(webContentsId, {
                ...request,
                requestedAt: Date.now(),
              });
            },
            async dispatchInput(request, packet) {
              if (!supervisor) {
                throw new Error('Runtime supervisor is not ready for desktop input');
              }
              await supervisor.dispatchPersistentPublisherInput(request, packet);
            },
          });
        })()
      : undefined;

    supervisor = await startRuntimeGenerationSupervisor({
      ...(persistentPublisherLifecycle ? { persistentPublisherLifecycle } : {}),
    });
    app.on('activate', () => {
      void supervisor.focusActiveGeneration();
    });
  })
  .catch((error: unknown) => {
    if (error instanceof RuntimeSupervisorAlreadyRunningError) {
      console.warn(`[DeploySupervisor] ${error.message}; exiting duplicate startup.`);
      app.exit(0);
      return;
    }
    console.error('[DeploySupervisor] Failed to start runtime supervisor:', error);
    app.exit(1);
  });
