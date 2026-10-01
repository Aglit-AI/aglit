import 'reflect-metadata';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS, type RuntimeApi } from '@aglit-ai/types';
import { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import {
  OAuthStorageHelper,
  type UnifiedOAuthStorage,
} from '../api/src/services/core/oauth-storage-schema';
import { getLocalSdkAuthorizationHeaders } from '../api/src/services/sdk/local-sdk-authorization';
import {
  assertIsolatedHostProfile,
  startIsolatedLocalHostShell,
} from '../api/src/standalone/local-host-shell';
import {
  assertUnmanagedHostShellEnvironment,
  createFreshHostShellProfile,
  startIsolatedHostOwnerSignIn,
} from '../api/src/standalone/local-host-shell-oauth';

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
  const runtimeHome = process.env.AGLIT_USER_DATA_PATH;
  if (!runtimeHome || !path.isAbsolute(runtimeHome))
    throw new Error('Dedicated host profile is required');
  app.setPath('userData', runtimeHome);
  await app.whenReady();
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
      return {
        ...getLocalSdkAuthorizationHeaders(),
        authorization: `Bearer ${live[0].tokens.accessToken}`,
      };
    };
    // Deny before creating a listener or window if real isolated authentication is absent.
    await resolveHeaders();
    const { server, origin } = await startIsolatedLocalHostShell({
      runtimeHome,
      rendererDirectory,
      storageManager,
    });
    const entry = origin + '/setup/local-employee';
    let window: BrowserWindow | undefined;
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
      // Caller can register this exact hidden target with canonical audited tools.
      // Never activate/focus it automatically.
      const dispose = async () => {
        ipcMain.removeHandler('isolated-local-host-api');
        ownedWindow.webContents.session.webRequest.onBeforeSendHeaders(null);
        if (!ownedWindow.isDestroyed()) ownedWindow.destroy();
        await new Promise<void>((resolve, reject) =>
          server.close(e => (e ? reject(e) : resolve()))
        );
        await storageManager.dispose();
      };
      return { window: ownedWindow, origin, dispose };
    } catch (error) {
      ipcMain.removeHandler('isolated-local-host-api');
      if (window && !window.isDestroyed()) window.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      throw error;
    }
  } catch (error) {
    await storageManager.dispose();
    throw error;
  }
}

if (require.main === module) {
  const rendererDirectory = process.env.AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY;
  if (!rendererDirectory || !path.isAbsolute(rendererDirectory)) {
    throw new Error('An explicit shipped renderer artifact directory is required');
  }
  createFreshHostShellProfile();
  void launchIsolatedLocalHostShell(rendererDirectory, authUrl => {
    // Only the consent URL is emitted, never returned tokens or owner storage.
    // The controlling task opens it through an owned canonical background tab.
    console.log('ISOLATED_HOST_SIGN_IN_URL=' + authUrl);
  }).catch(() => {
    // Do not log owner credentials or storage contents on startup failure.
    console.error('Isolated local host shell startup denied');
    app.exit(1);
  });
}
