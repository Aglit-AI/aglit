import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import path from 'node:path';
import type { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import type { RemoteSessionSummary } from '@aglit-ai/types';

type Challenge = RemoteSessionSummary['challenges'][number] & { clientInstanceId?: string };
type ApprovalWindow = { window: BrowserWindow; challenge: Challenge; documentUrl: string; loaded?: boolean; approvedChallengeId?: string };

/** Each requesting identity owns its window. Codes remain on the original native IPC boundary. */
let initialized = false;
export function initializeRemoteSecurityWindow(sessions: RemoteSessionService) {
  if (initialized) return;
  initialized = true;
  const windows = new Map<string, ApprovalWindow>();
  const opening = new Set<string>();
  const hidden = new Set<string>();
  const key = (challenge: Challenge) => JSON.stringify([
    challenge.userEmail.trim().toLowerCase(),
    challenge.clientInstanceId || challenge.deviceFingerprint,
  ]);
  const valid = (challenge: Challenge) => challenge.status === 'pending' && Boolean(challenge.code) && Date.parse(challenge.expiresAt) > Date.now();
  const showApproval = (entry: ApprovalWindow) => {
    const window = entry.window;
    if (!entry.loaded || window.isDestroyed() || !valid(entry.challenge)) return;
    if (window.isMinimized()) window.restore();
    if (process.platform === 'darwin') app.focus({ steal: true });
    // Windows can leave an unfocused popup behind another app. Raise it once,
    // then restore its normal z-order so approvals do not remain always on top.
    const wasOnTop = window.isAlwaysOnTop();
    try {
      if (process.platform === 'win32' && !wasOnTop) window.setAlwaysOnTop(true);
      window.show();
      window.moveTop();
      window.focus();
    } finally {
      if (process.platform === 'win32' && !wasOnTop && !window.isDestroyed()) window.setAlwaysOnTop(false);
    }
  };
  const close = (identity: string, entry: ApprovalWindow) => {
    if (windows.get(identity) !== entry) return;
    windows.delete(identity);
    if (!entry.window.isDestroyed()) entry.window.close();
  };
  ipcMain.handle('remote-security-window', async (event, action: unknown, selectedId: unknown) => {
    const found = [...windows.entries()].find(([, entry]) => !entry.window.isDestroyed() &&
      event.sender === entry.window.webContents && event.senderFrame === entry.window.webContents.mainFrame &&
      event.senderFrame?.url === entry.documentUrl && event.sender.getURL() === entry.documentUrl);
    if (!found) throw Error('Original security window required');
    const [identity, entry] = found;
    const challenge = entry.challenge;
    if (action === 'get') return valid(challenge) ? { ...challenge, code: entry.approvedChallengeId === challenge.challengeId ? challenge.code : undefined } : null;
    if (!valid(challenge) || selectedId !== challenge.challengeId) throw Error('Sign-in request expired or changed');
    if (action === 'approve') { entry.approvedChallengeId = challenge.challengeId; return challenge; }
    if (action === 'copy' && entry.approvedChallengeId === challenge.challengeId) { clipboard.writeText(challenge.code || ''); return; }
    if (action === 'cancel') { await sessions.cancelChallenge(challenge.userEmail, challenge.challengeId); return; }
    if (action === 'hide') { hidden.add(challenge.challengeId); close(identity, entry); return; }
    throw Error('Invalid security window action');
  });
  const unsubscribe = sessions.subscribe(summary => {
    const pending = new Map<string, Challenge>();
    for (const challenge of summary.challenges) {
      if (!valid(challenge)) continue;
      const identity = key(challenge);
      const previous = pending.get(identity);
      if (!previous || Date.parse(challenge.createdAt) > Date.parse(previous.createdAt)) pending.set(identity, challenge);
    }
    for (const [identity, entry] of windows) {
      const challenge = pending.get(identity);
      if (!challenge || hidden.has(challenge.challengeId)) { close(identity, entry); continue; }
      const replaced = entry.challenge.challengeId !== challenge.challengeId;
      if (replaced) entry.approvedChallengeId = undefined;
      entry.challenge = challenge;
      if (replaced) showApproval(entry);
    }
    for (const [identity, challenge] of pending) {
      if (windows.has(identity) || opening.has(identity) || hidden.has(challenge.challengeId)) continue;
      const development = process.env.AGLIT_RUNTIME_MODE === 'development' || process.env.NODE_ENV === 'development';
      const devRenderer = development ? process.env.VITE_DEV_SERVER_URL : undefined;
      const target = new URL(devRenderer || `http://127.0.0.1:${process.env.SERVER_PORT || '49117'}`);
      if (!['localhost', '127.0.0.1'].includes(target.hostname)) continue;
      target.pathname = devRenderer ? `${target.pathname.replace(/\/+$/, '')}/` : '/';
      target.search = '?aglitSecurityCodeWindow=1';
      target.searchParams.set('runtimeName', app.getName());
      target.hash = '';
      const documentUrl = target.href;
      // Reserve the identity before Electron emits browser-window-created.
      // Reentrant summary publication must reuse this pending owner.
      opening.add(identity);
      let created: BrowserWindow;
      try {
        created = new BrowserWindow({ width: 480, height: 520, frame: false, resizable: false, minimizable: false, maximizable: false,
          title: `${app.getName()} — Approve remote device`, show: false, autoHideMenuBar: true, backgroundColor: '#ffffff',
          webPreferences: { preload: path.join(path.dirname(path.resolve(app.getAppPath(), require(path.join(app.getAppPath(), 'package.json')).main)), 'remote-security-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      } finally {
        opening.delete(identity);
      }
      const entry: ApprovalWindow = { window: created, challenge, documentUrl };
      windows.set(identity, entry);
      if (process.platform === 'darwin') created.setWindowButtonVisibility(false);
      // Separate requesting identities retain separate, explicitly bound dialogs.
      const [x, y] = created.getPosition();
      const offset = (windows.size - 1) % 8 * 28;
      created.setPosition(x + offset, y + offset);
      created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      created.webContents.on('will-navigate', (event, url) => { if (url !== documentUrl) event.preventDefault(); });
      created.on('close', () => {
        if (windows.get(identity) === entry && valid(entry.challenge)) void sessions.cancelChallenge(entry.challenge.userEmail, entry.challenge.challengeId);
      });
      created.on('closed', () => {
        if (windows.get(identity) === entry) { hidden.add(entry.challenge.challengeId); windows.delete(identity); }
      });
      void created.loadURL(documentUrl).then(() => {
        if (windows.get(identity) !== entry) return;
        entry.loaded = true;
        showApproval(entry);
      }).catch(error => {
        console.error('[RemoteSecurityWindow] Failed to load local approval window', { code: typeof error?.code === 'string' ? error.code : 'unknown' });
        close(identity, entry);
      });
    }
  });
  sessions.publishSummaryUpdate();
  let refreshing = false;
  let disposed = false;
  const expiry = setInterval(() => {
    for (const [identity, entry] of windows) if (!valid(entry.challenge)) close(identity, entry);
    if (refreshing || windows.size === 0) return;
    // Pairing may finish in an API child/generation, whose in-memory summary
    // listeners are separate from Electron's. Reconcile only existing dialogs
    // against committed state, without exposing codes or cancelling requests.
    const candidates = [...windows.entries()].map(([identity, entry]) => ({
      identity, entry, challengeId: entry.challenge.challengeId,
    }));
    refreshing = true;
    void sessions.getSummary({ refreshFromStorage: true }).then(summary => {
      if (disposed) return;
      const pendingIds = new Set(summary.challenges.map(challenge => challenge.challengeId));
      for (const { identity, entry, challengeId } of candidates) {
        // A successful committed-state read is authoritative for pending UI.
        // Cancelled/revoked requests need closing too, even without a replacement
        // active session. close() removes the window owner before closing, so it
        // does not cancel another request or grant authentication.
        if (entry.challenge.challengeId === challengeId && !pendingIds.has(challengeId)) close(identity, entry);
      }
    }).catch(() => {
      // A failed read is not evidence that a pending approval was completed.
    }).finally(() => { refreshing = false; });
  }, 1000);
  app.once('before-quit', () => {
    disposed = true;
    unsubscribe(); clearInterval(expiry);
    for (const [identity, entry] of windows) close(identity, entry);
    ipcMain.removeHandler('remote-security-window');
  });
}
