import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import { RUNTIME_API_ROUTE_DEFS, RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import type { ChatHistoryService } from '../api/src/services/chat/chat-history-service';
import type { TaskService } from '../api/src/services/task/task-service';
import {
  CustomerHostSessionService,
  type CustomerHostPrincipal,
} from '../api/src/services/user/customer-host-session-service';
import { readCustomerHostOwner } from '../api/src/services/user/customer-host-owner';
import { readNativePhysicalHost, readNativePhysicalHostBinding } from '../api/src/services/user/local-host-hardware';
import { LocalHostTargetError } from '../api/src/standalone/local-host-shell-target';
import { createLocalHostWindowControl } from '../api/src/standalone/local-host-shell-window-control';
import {
  onSessionTerminalState,
  readSessionTerminalReason,
} from '../api/src/services/chat/session-lifecycle-state-service';
import { wasSessionUserCancelled } from '../api/src/services/chat/chat-orchestrator-service';
import { createCustomerHostSessionRouter } from '../api/src/routers/customer-host-session-router';
import type { LocalModelAccountView } from '../api/src/routers/local-model-accounts-router';
import {
  CUSTOMER_HOST_PROFILE_NAME,
  assertFreshCustomerProfileEnvironment,
  hasManagedCustomerEnvironment,
  isCustomerHostPackage,
  isPrivateCustomerProfile,
} from './customer-host-package';

// Electron's patched fs treats app.asar as a directory; hash the real archive bytes.
const nativeFs = require('original-fs') as typeof import('node:fs');
export function isCustomerHostRuntime(): boolean {
  try {
    assertFreshCustomerProfileEnvironment();
  } catch {
    return false;
  }
  if (
    !isCustomerHostPackage({
      packaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    }) ||
    hasManagedCustomerEnvironment()
  )
    return false;
  const profile = path.join(app.getPath('appData'), CUSTOMER_HOST_PROFILE_NAME);
  return (
    isPrivateCustomerProfile(profile) &&
    app.getPath('userData') === profile &&
    process.env.AGLIT_USER_DATA_PATH === profile &&
    process.env.AGLIT_ELECTRON_USER_DATA_PATH === profile
  );
}
function assertCustomerRuntime() {
  if (!isCustomerHostRuntime())
    throw new LocalHostTargetError(503, 'packaged_customer_host_required');
}

/** Real installed main-process composition; never starts a child process, guest or managed runtime. */
export function mountCustomerHostSession(deps: {
  storage: FileStorageManager;
  chats: ChatHistoryService;
  tasks: TaskService;
  origin: string;
  accounts?: (ownerId: string) => LocalModelAccountView[];
}) {
  assertCustomerRuntime();
  const originUrl = new URL(deps.origin);
  if (
    originUrl.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(originUrl.hostname) ||
    originUrl.username ||
    originUrl.password ||
    originUrl.search ||
    originUrl.hash ||
    originUrl.pathname !== '/'
  )
    throw new Error('Fixed local customer API origin required');
  const origin = originUrl.origin;
  const entry = origin + '/setup/local-employee';
  const configSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        entryRoute: '/setup/local-employee',
        actions: ['open', 'view', 'click', 'close'],
        ttlMs: 300000,
        guestActivation: false,
        inference: false,
        publishing: false,
      })
    )
    .digest('hex');
  let archive: { signature: string; hash: Promise<string> } | undefined;
  let physicalHost: ReturnType<typeof readNativePhysicalHost> | undefined;
  let physicalBinding: ReturnType<typeof readNativePhysicalHostBinding> | undefined;
  const readHost = () => (physicalHost ??= readNativePhysicalHost());
  const windows = new Map<
    number,
    { window: BrowserWindow; principal: CustomerHostPrincipal; authorize: () => Promise<void> }
  >();
  const metadataRoute =
    RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.GET_LOCAL_HOST_SHELL_METADATA].openApiPath;
  const accountsRoute = RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.LIST_LOCAL_MODEL_ACCOUNTS].openApiPath;
  ipcMain.handle('customer-local-host-api', async (event, request: unknown) => {
    const owned = windows.get(event.sender.id);
    if (
      !owned ||
      event.sender !== owned.window.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== entry ||
      !request ||
      typeof request !== 'object' ||
      Array.isArray(request)
    )
      throw new Error('Untrusted customer host sender');
    const fields = request as Record<string, unknown>;
    if (
      Object.keys(fields).sort().join(',') !== 'method,path' ||
      fields.method !== 'GET' ||
      ![metadataRoute, '/oauth/user', ...(deps.accounts ? [accountsRoute] : [])].includes(fields.path as string)
    )
      throw new Error('Read-only customer setup request required');
    await owned.authorize();
    const owner = await readCustomerHostOwner(deps.storage, owned.principal);
    if (fields.path === accountsRoute && deps.accounts) {
      const accounts = deps.accounts(owner.user.id);
      await owned.authorize();
      return { owner: { id: owner.user.id, email: owner.user.email.toLowerCase() }, accounts };
    }
    const metadata: RuntimeApi.LocalHostShellMetadata = {
      surface: 'isolated-local-host',
      host: await readHost(),
      owner: { id: owner.user.id, email: owner.user.email },
      capabilities: {
        configuration: false,
        onDevice: false,
        guestActivation: false,
        inference: false,
        publishing: false,
      },
    };
    await owned.authorize();
    return fields.path === '/oauth/user' ? { user: metadata.owner } : metadata;
  });
  const service = new CustomerHostSessionService({
    binding: async () => {
      assertCustomerRuntime();
      await readHost();
      const archivePath = path.join(process.resourcesPath, 'app.asar');
      const stat = await nativeFs.promises.stat(archivePath);
      const signature = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
      if (archive && archive.signature !== signature)
        throw new LocalHostTargetError(403, 'installed_archive_changed_restart_required');
      if (!archive) {
        archive = {
          signature,
          hash: new Promise<string>((resolve, reject) => {
            const hash = createHash('sha256');
            const stream = nativeFs.createReadStream(archivePath);
            stream.on('data', chunk => hash.update(chunk));
            stream.on('error', reject);
            stream.on('end', () => resolve(hash.digest('hex')));
          }),
        };
      }
      const buildSha256 = await archive.hash;
      // Detect archive replacement during the initial read as well.
      const after = await nativeFs.promises.stat(archivePath);
      if ([after.dev, after.ino, after.size, after.mtimeMs, after.ctimeMs].join(':') !== signature)
        throw new LocalHostTargetError(403, 'installed_archive_changed_restart_required');
      return {
        hostBinding: await (physicalBinding ??= readNativePhysicalHostBinding(app.getPath('userData'))),
        buildSha256,
        configSha256,
      };
    },
    liveOwner: async principal => {
      assertCustomerRuntime();
      await readCustomerHostOwner(deps.storage, principal);
    },
    session: async (agentId, sessionId) => {
      const conversation = await deps.chats.getConversationById(sessionId, agentId, {
        includeMessages: false,
        includeToolExecutions: false,
        includeFullToolData: false,
      });
      if (!conversation || conversation.agentId !== agentId)
        throw new LocalHostTargetError(403, 'canonical_customer_session_required');
      const taskId =
        conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
      const task = taskId ? await deps.tasks.getTask(taskId) : null;
      if (!task || task.id !== taskId)
        throw new LocalHostTargetError(403, 'canonical_customer_task_required');
      return {
        taskId: task.id,
        requesterEmail: task.requestedByEmail ?? '',
        held:
          task.status !== 'active' ||
          wasSessionUserCancelled(sessionId) ||
          readSessionTerminalReason(sessionId, agentId) !== null,
      };
    },
    confirm: async (scope, agentId) => {
      assertCustomerRuntime();
      const result = await dialog.showMessageBox({
        type: 'question',
        title: 'Allow local setup control?',
        buttons: ['Deny', 'Allow for five minutes'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        message: 'Allow this task to open and inspect its local setup window?',
        detail:
          'Account: ' +
          scope.owner_email +
          '\nTask: ' +
          scope.task_id +
          '\nSession: ' +
          scope.session_id +
          '\nAgent: ' +
          agentId +
          '\nInstalled build SHA-256: ' +
          scope.approved_build_sha256 +
          '\nSetup scope SHA-256: ' +
          scope.approved_config_sha256 +
          '\nOnly this setup window can receive clicks or captures. Guest activation, inference and publishing require their separate controls.',
      });
      if (result.response !== 1) return false;
      await deps.chats.logUserMessage(scope.session_id, agentId, {
        content: 'Allowed local setup window control for five minutes.',
        timestamp: new Date(),
        metadata: { source: 'customer_native_host_confirmation', hostScope: { ...scope } },
      });
      return true;
    },
    createTarget: async (principal, authorize) => {
      await authorize();
      const window = new BrowserWindow({
        show: false,
        width: 1200,
        height: 850,
        webPreferences: {
          preload: path.join(__dirname, 'customer-host-session-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          partition: 'customer-host-' + randomUUID(),
        },
      });
      const owned = { window, principal, authorize };
      const windowId = window.webContents.id;
      windows.set(windowId, owned);
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event, url) => {
        if (url !== entry) event.preventDefault();
      });
      window.webContents.session.webRequest.onBeforeSendHeaders(
        { urls: ['*://*/*'] },
        (details, callback) => {
          const url = new URL(details.url);
          const staticPath =
            url.pathname === '/setup/local-employee' ||
            url.pathname === '/favicon.ico' ||
            /^\/(assets|fonts|icons|branding)\//.test(url.pathname);
          if (
            details.webContentsId !== window.webContents.id ||
            url.origin !== origin ||
            details.method !== 'GET' ||
            !staticPath
          ) {
            callback({ cancel: true });
            return;
          }
          // Static renderer bytes never receive the owner's OAuth or private SDK headers.
          // Authenticated reads use the exact main-frame IPC allowlist above.
          void authorize()
            .then(() => callback({ requestHeaders: details.requestHeaders }))
            .catch(() => callback({ cancel: true }));
        }
      );
      const dispose = async () => {
        windows.delete(windowId);
        if (!window.isDestroyed()) {
          if (!window.webContents.isDestroyed())
            window.webContents.session.webRequest.onBeforeSendHeaders(null);
          window.destroy();
        }
      };
      try {
        await window.loadURL(entry);
        await authorize();
        return { ...createLocalHostWindowControl(window, entry, authorize), dispose };
      } catch (error) {
        await dispose();
        throw error;
      }
    },
  });
  const removeTerminalListener = onSessionTerminalState((sessionId, agentId) =>
    service.revokeSession(sessionId, agentId)
  );
  return {
    service,
    router: createCustomerHostSessionRouter(deps.storage, service),
    dispose: async () => {
      removeTerminalListener();
      ipcMain.removeHandler('customer-local-host-api');
      await service.dispose();
    },
  };
}
