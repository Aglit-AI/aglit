import { hostname } from 'node:os';
import appearancePalette from '../../types/src/appearance-palette.json';
import { app, BrowserWindow, clipboard, ipcMain, nativeTheme } from 'electron';
import type { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import type { RemoteSessionSummary } from '@aglit-ai/types';

type Challenge = RemoteSessionSummary['challenges'][number] & { clientInstanceId?: string };
type ApprovalWindow = { window: BrowserWindow; challenge: Challenge; documentUrl: string; teamLabel?: string; loaded?: boolean; approvedChallengeId?: string };

/** Each requesting identity owns its window. Codes remain on the original native IPC boundary. */
let initialized = false;
export function initializeRemoteSecurityWindow(sessions: RemoteSessionService, preload: string, readTeamLabel?: () => Promise<string | undefined>) {
  if (initialized) return;
  initialized = true;
  const windows = new Map<string, ApprovalWindow>();
  const opening = new Set<string>();
  const hidden = new Set<string>();
  let teamLookup: Promise<string | undefined> | undefined;
  const refreshTeamLabel = (entry: ApprovalWindow) => {
    if (!readTeamLabel) return;
    const challengeId = entry.challenge.challengeId;
    entry.teamLabel = undefined;
    teamLookup ??= readTeamLabel().catch(() => undefined).finally(() => { teamLookup = undefined; });
    void teamLookup.then(label => {
      if (!entry.window.isDestroyed() && entry.challenge.challengeId === challengeId) {
        entry.teamLabel = label;
        notify(entry);
      }
    });
  };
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
  // The approval window re-reads its state through the protected 'get' action on this notice.
  const notify = (entry: ApprovalWindow) => {
    if (entry.loaded && !entry.window.isDestroyed()) entry.window.webContents.send('remote-security-window:changed');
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
    if (action === 'get') return valid(challenge) ? { ...challenge, teamLabel: entry.teamLabel, code: entry.approvedChallengeId === challenge.challengeId ? challenge.code : undefined } : null;
    if (!valid(challenge) || selectedId !== challenge.challengeId) throw Error('Sign-in request expired or changed');
    if (action === 'approve') { entry.approvedChallengeId = challenge.challengeId; return { ...challenge, teamLabel: entry.teamLabel }; }
    if (action === 'copy' && entry.approvedChallengeId === challenge.challengeId) { clipboard.writeText(challenge.code || ''); return; }
    if (action === 'cancel') { await sessions.cancelChallenge(challenge.userEmail, challenge.challengeId); return; }
    if (action === 'hide') { hidden.add(challenge.challengeId); close(identity, entry); return; }
    throw Error('Invalid security window action');
  });
  const updateWindows = (challenges: Challenge[], createOnly = false) => {
    const pending = new Map<string, Challenge>();
    for (const challenge of challenges) {
      if (!valid(challenge)) continue;
      const identity = key(challenge);
      const previous = pending.get(identity);
      if (!previous || Date.parse(challenge.createdAt) > Date.parse(previous.createdAt)) pending.set(identity, challenge);
    }
    if (!createOnly) {
      for (const [identity, entry] of windows) {
        const challenge = pending.get(identity);
        if (!challenge || hidden.has(challenge.challengeId)) { close(identity, entry); continue; }
        const replaced = entry.challenge.challengeId !== challenge.challengeId;
        if (replaced) entry.approvedChallengeId = undefined;
        entry.challenge = challenge;
        if (replaced) {
          refreshTeamLabel(entry);
          showApproval(entry);
        }
        notify(entry);
      }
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
      target.searchParams.set('computerName', hostname());
      target.hash = '';
      const documentUrl = target.href;
      // Reserve the identity before Electron emits browser-window-created.
      // Reentrant summary publication must reuse this pending owner.
      opening.add(identity);
      let created: BrowserWindow;
      try {
        created = new BrowserWindow({ width: 480, height: 600, frame: false, resizable: false, minimizable: false, maximizable: false,
          title: `${app.getName()} — Approve remote device`, show: false, autoHideMenuBar: true,
          backgroundColor: nativeTheme.shouldUseDarkColors ? appearancePalette.dark.canvas : appearancePalette.light.canvas,
          webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      } finally {
        opening.delete(identity);
      }
      const entry: ApprovalWindow = { window: created, challenge, documentUrl };
      windows.set(identity, entry);
      refreshTeamLabel(entry);
      if (process.platform === 'darwin') created.setWindowButtonVisibility(false);
      // Separate requesting identities retain separate, explicitly bound dialogs.
      const [x, y] = created.getPosition();
      const offset = (windows.size - 1) % 8 * 28;
      created.setPosition(x + offset, y + offset);
      // The generated first-paint bootstrap and theme store publish the selected
      // canvas here, including explicit Light/Dark overrides of the device mode.
      created.webContents.on('did-change-theme-color', (_event, color) => {
        if (created.isDestroyed() || created.webContents.getURL() !== documentUrl) return;
        const canvas = color?.toLowerCase();
        if (canvas === appearancePalette.light.canvas || canvas === appearancePalette.dark.canvas)
          created.setBackgroundColor(canvas);
      });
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
        notify(entry);
      }).catch(error => {
        console.error('[RemoteSecurityWindow] Failed to load local approval window', { code: typeof error?.code === 'string' ? error.code : 'unknown' });
        close(identity, entry);
      });
    }
  };
  const unsubscribe = sessions.subscribe(summary => updateWindows(summary.challenges));
  sessions.publishSummaryUpdate();
  let refreshing = false;
  let refreshAgain = false;
  let disposed = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  // Close each window exactly when its challenge expires instead of checking every second.
  const armExpiry = () => {
    clearTimeout(expiry);
    expiry = undefined;
    let next = Infinity;
    for (const [identity, entry] of windows) {
      if (!valid(entry.challenge)) close(identity, entry);
      else next = Math.min(next, Date.parse(entry.challenge.expiresAt));
    }
    if (Number.isFinite(next) && !disposed) expiry = setTimeout(armExpiry, Math.max(250, next - Date.now() + 50));
  };
  // A separate API process can start or finish pairing without notifying Electron's
  // in-memory listeners. Reconcile against committed state when that state changes.
  const reconcile = () => {
    if (disposed) return;
    if (refreshing) { refreshAgain = true; return; }
    const candidates = [...windows.entries()].map(([identity, entry]) => ({
      identity, entry, challengeId: entry.challenge.challengeId,
    }));
    refreshing = true;
    void sessions.readApprovalChallenges().then(challenges => {
      if (disposed) return;
      const pendingIds = new Set(challenges.filter(valid).map(challenge => challenge.challengeId));
      for (const { identity, entry, challengeId } of candidates) {
        // A successful committed-state read is authoritative for pending UI.
        // Cancelled/revoked requests need closing too, even without a replacement
        // active session. close() removes the window owner before closing, so it
        // does not cancel another request or grant authentication.
        if (entry.challenge.challengeId === challengeId && !pendingIds.has(challengeId)) close(identity, entry);
      }
      updateWindows(challenges, true);
      armExpiry();
    }).catch(() => {
      // A failed read is not evidence that a pending approval was completed.
    }).finally(() => {
      refreshing = false;
      if (refreshAgain) { refreshAgain = false; reconcile(); }
    });
  };
  const unsubscribeExpiry = sessions.subscribe(() => armExpiry());
  let releaseCommitted: (() => void) | undefined;
  void sessions.subscribeCommittedChanges(reconcile).then(release => {
    if (disposed) release(); else releaseCommitted = release;
  }).catch(error => console.warn('[RemoteSecurityWindow] Committed approval changes unavailable', error));
  reconcile();
  app.once('before-quit', () => {
    disposed = true;
    unsubscribe(); unsubscribeExpiry(); releaseCommitted?.(); clearTimeout(expiry);
    for (const [identity, entry] of windows) close(identity, entry);
    ipcMain.removeHandler('remote-security-window');
  });
}
