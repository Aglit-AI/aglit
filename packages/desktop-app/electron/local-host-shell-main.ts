import 'reflect-metadata';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS, type RuntimeApi } from '@aglit-ai/types';
import {
  OAuthStorageHelper,
  type UnifiedOAuthStorage,
} from '../api/src/services/core/oauth-storage-schema';
import { getLocalSdkAuthorizationHeaders } from '../api/src/services/sdk/local-sdk-authorization';
import {
  LocalHostShellTargetReceiver,
  parseLocalHostTargetRequest,
} from '../api/src/standalone/local-host-shell-target';
import { readNativePhysicalHost } from '../api/src/services/user/local-host-hardware';
import { createLocalHostWindowControl } from '../api/src/standalone/local-host-shell-window-control';
import {
  assertUnmanagedHostShellEnvironment,
  createFreshPhysicalHostShellProfile,
} from '../api/src/standalone/local-host-shell-profile';

const metadataRoute =
  RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.GET_LOCAL_HOST_SHELL_METADATA].openApiPath;

/** Standalone entry only. Never imported by managed main.ts or a running generation. */
export async function launchIsolatedLocalHostShell(
  rendererDirectory: string,
  onSignInRequired?: (authUrl: string) => void | Promise<void>
) {
  assertUnmanagedHostShellEnvironment();
  if (app.isReady() || !process.argv.includes('--aglit-isolated-local-host-shell')) {
    throw new Error('An explicit fresh isolated Electron process is required');
  }
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  // The fresh-process check above precedes the async native probe. Do not repeat
  // it after that probe: Electron may become ready while sysctl is in flight.
  const runtimeHome = onSignInRequired
    ? await createFreshPhysicalHostShellProfile()
    : process.env.AGLIT_USER_DATA_PATH;
  if (!runtimeHome || !path.isAbsolute(runtimeHome))
    throw new Error('Dedicated host profile is required');
  // Direct native callers must also deny guests before initializing Electron storage.
  if (!onSignInRequired) await readNativePhysicalHost();
  app.setPath('userData', runtimeHome);
  await app.whenReady();
  // Shared storage/router imports can initialize PathManager. Load them only
  // after private profile custody is established, never against an installed root.
  const { FileStorageManager } = await import('../api/src/services/core/file-storage-manager');
  const { assertIsolatedHostProfile, startIsolatedLocalHostShell } =
    await import('../api/src/standalone/local-host-shell');
  const { startIsolatedHostOwnerSignIn } =
    await import('../api/src/standalone/local-host-shell-oauth');
  const storageManager = new FileStorageManager();
  try {
    assertIsolatedHostProfile({ runtimeHome, rendererDirectory, storageManager });
    if (onSignInRequired) {
      const signIn = await startIsolatedHostOwnerSignIn({
        runtimeHome,
        rendererDirectory,
        storageManager,
      });
      try {
        await onSignInRequired(signIn.authUrl);
        await signIn.completion;
      } finally {
        await signIn.dispose();
      }
    }
    let boundOwner: string | undefined;
    const resolveHeaders = async () => {
      const store = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      const now = Date.now();
      const live = Object.values(store?.userSessions || {}).filter(
        s =>
          s.session.isActive &&
          Boolean(s.user.id && s.user.email && s.tokens.accessToken) &&
          Number.isFinite(Date.parse(s.tokens.expiresAt)) &&
          Date.parse(s.tokens.expiresAt) > now &&
          Number.isFinite(Date.parse(s.session.expiresAt)) &&
          Date.parse(s.session.expiresAt) > now
      );
      if (live.length !== 1)
        throw new Error('Exactly one live OAuth owner in the isolated host profile is required');
      if (boundOwner && live[0].user.id !== boundOwner)
        throw new Error('Isolated host owner changed');
      boundOwner = live[0].user.id;
      return {
        ...getLocalSdkAuthorizationHeaders(),
        authorization: `Bearer ${live[0].tokens.accessToken}`,
      };
    };
    // Deny before creating a listener or window if real isolated authentication is absent.
    await resolveHeaders();
    let window: BrowserWindow | undefined;
    const receiver = new LocalHostShellTargetReceiver(async () => {
      await resolveHeaders();
      const entry = origin + '/setup/local-employee';
      try {
        window = new BrowserWindow({
          show: false,
          width: 1200,
          height: 850,
          webPreferences: {
            preload: path.join(__dirname, 'local-host-shell-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition: 'aglit-isolated-local-host-shell',
          },
        });
        const ownedWindow = window;
        ownedWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        ownedWindow.webContents.on('will-navigate', (event, url) => {
          if (url !== entry) event.preventDefault();
        });
        ownedWindow.webContents.session.webRequest.onBeforeSendHeaders(
          { urls: [origin + '/*'] },
          (details, callback) => {
            if (
              details.webContentsId !== ownedWindow.webContents.id ||
              !details.url.startsWith(origin + '/')
            ) {
              callback({ cancel: true });
              return;
            }
            void resolveHeaders()
              .then(headers =>
                callback({ requestHeaders: { ...details.requestHeaders, ...headers } })
              )
              .catch(() => callback({ cancel: true }));
          }
        );
        ipcMain.handle('isolated-local-host-api', async (event, request: unknown) => {
          if (
            event.sender !== ownedWindow.webContents ||
            event.senderFrame !== ownedWindow.webContents.mainFrame ||
            event.senderFrame.url !== entry ||
            !request ||
            typeof request !== 'object' ||
            Array.isArray(request)
          ) {
            throw new Error('Untrusted isolated host sender');
          }
          const fields = request as Record<string, unknown>;
          if (
            Object.keys(fields).sort().join(',') !== 'method,path' ||
            fields.method !== 'GET' ||
            (fields.path !== metadataRoute && fields.path !== '/oauth/user')
          ) {
            throw new Error('Read-only isolated host request required');
          }
          const response = await fetch(origin + metadataRoute, {
            headers: await resolveHeaders(),
            redirect: 'error',
          });
          if (!response.ok) throw new Error('Live isolated host authorization unavailable');
          const metadata = (await response.json()) as RuntimeApi.LocalHostShellMetadata;
          // The standard shipped useAuth reads /oauth/user through actual native IPC.
          return fields.path === '/oauth/user' ? { user: metadata.owner } : metadata;
        });
        await ownedWindow.loadURL(entry);
        return {
          ...createLocalHostWindowControl(ownedWindow, entry, resolveHeaders),
          dispose: async () => {
            ipcMain.removeHandler('isolated-local-host-api');
            ownedWindow.webContents.session.webRequest.onBeforeSendHeaders(null);
            if (!ownedWindow.isDestroyed()) ownedWindow.destroy();
            window = undefined;
          },
        };
      } catch (error) {
        ipcMain.removeHandler('isolated-local-host-api');
        if (window && !window.isDestroyed()) {
          window.webContents.session.webRequest.onBeforeSendHeaders(null);
          window.destroy();
        }
        window = undefined;
        throw error;
      }
    });
    const started = await startIsolatedLocalHostShell({
      runtimeHome,
      rendererDirectory,
      storageManager,
      targetReceiver: receiver,
    });
    const origin = started.origin;
    // No UI exists until an authenticated receiver request explicitly opens it.
    // No shell command, focus, managed runtime or arbitrary renderer is accepted.
    return {
      origin,
      // Host-controller custody only. No credentials or native OS ids leave this process.
      readMetadata: async (): Promise<RuntimeApi.LocalHostShellMetadata> => {
        const response = await fetch(origin + metadataRoute, {
          headers: await resolveHeaders(),
          redirect: 'error',
        });
        if (!response.ok) throw new Error('Live isolated host authorization unavailable');
        return response.json() as Promise<RuntimeApi.LocalHostShellMetadata>;
      },
      executeTarget: async (request: RuntimeApi.LocalHostShellTargetRequest) =>
        receiver.execute(boundOwner!, parseLocalHostTargetRequest(request), async () => {
          assertUnmanagedHostShellEnvironment();
          await resolveHeaders();
        }),
      dispose: async () => {
        await receiver.dispose();
        await new Promise<void>((resolve, reject) =>
          started.server.close(e => (e ? reject(e) : resolve()))
        );
        await storageManager.dispose();
      },
    };
  } catch (error) {
    await storageManager.dispose();
    throw error;
  }
}

export function startIsolatedLocalHostShellEntry(rendererDirectory: string) {
  if (!rendererDirectory || !path.isAbsolute(rendererDirectory)) {
    throw new Error('An explicit shipped renderer artifact directory is required');
  }
  return launchIsolatedLocalHostShell(rendererDirectory, authUrl => {
    // Only the consent URL is emitted, never returned tokens or owner storage.
    // The controlling task opens it through an owned canonical background tab.
    console.log('ISOLATED_HOST_SIGN_IN_URL=' + authUrl);
  })
    .then(shell => {
      // Discovery only; no SDK credential or OAuth token leaves the private profile.
      console.log('ISOLATED_HOST_RECEIVER_ORIGIN=' + shell.origin);
      return shell;
    })
    .catch(() => {
      // Do not log owner credentials or storage contents on startup failure.
      console.error('Isolated local host shell startup denied');
      app.exit(1);
    });
}

/** Private OS-owned child pipe; never mounted in managed main or a public tool. */
export async function startIsolatedHostControllerChild(rendererDirectory: string) {
  if (
    !process.send ||
    !process.connected ||
    !process.argv.includes('--aglit-host-controller-child')
  ) {
    throw new Error('Private host-controller child channel required');
  }
  const send = (message: unknown): void => {
    process.send!(message as object);
  };
  const parentLostDuringSignIn = () => app.exit(1);
  process.once('disconnect', parentLostDuringSignIn);
  const shell = await launchIsolatedLocalHostShell(rendererDirectory, consentUrl =>
    send({ event: 'consent', consent_url: consentUrl })
  );
  process.removeListener('disconnect', parentLostDuringSignIn);
  if (!process.connected) {
    await shell.dispose();
    app.exit(1);
    return shell;
  }
  let disposing = false;
  const dispose = async () => {
    if (disposing) return;
    disposing = true;
    await shell.dispose();
    app.exit(0);
  };
  process.once('disconnect', () => {
    void dispose();
  });
  process.once('SIGTERM', () => {
    void dispose();
  });
  let queue: Promise<unknown> = Promise.resolve();
  process.on('message', input => {
    const run = queue.then(async () => {
      if (disposing || !input || typeof input !== 'object' || Array.isArray(input)) return;
      const fields = input as Record<string, unknown>;
      if (
        Object.keys(fields).sort().join(',') !== 'action,request,request_id' ||
        fields.action !== 'target' ||
        typeof fields.request_id !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(fields.request_id)
      )
        return;
      try {
        const request = parseLocalHostTargetRequest(fields.request);
        const result = await shell.executeTarget(request);
        send({ event: 'target_result', request_id: fields.request_id, result });
      } catch {
        send({ event: 'target_error', request_id: fields.request_id });
      }
    });
    queue = run.catch(() => undefined);
  });
  send({ event: 'ready', metadata: await shell.readMetadata() });
  return shell;
}

if (require.main === module) {
  const renderer = process.env.AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY || '';
  if (process.argv.includes('--aglit-host-controller-child')) {
    void startIsolatedHostControllerChild(renderer).catch(() => {
      console.error('Isolated host-controller child denied');
      app.exit(1);
    });
  } else {
    void startIsolatedLocalHostShellEntry(renderer);
  }
}
