import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import path from 'node:path';
import type { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import type { RemoteSessionSummary } from '@aglit-ai/types';

type Challenge = RemoteSessionSummary['challenges'][number];
type ApprovalWindow = { window: BrowserWindow; challenge: Challenge; documentUrl: string; approvedChallengeId?: string };

/** Each requesting identity owns its window. Codes remain on the original native IPC boundary. */
let initialized = false;
export function initializeRemoteSecurityWindow(sessions: RemoteSessionService) {
  if (initialized) return;
  initialized = true;
  const windows = new Map<string, ApprovalWindow>();
  const hidden = new Set<string>();
  const key = (challenge: Challenge) => JSON.stringify([challenge.userEmail.trim().toLowerCase(), challenge.deviceFingerprint]);
  const valid = (challenge: Challenge) => challenge.status === 'pending' && Boolean(challenge.code) && Date.parse(challenge.expiresAt) > Date.now();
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
      if (entry.challenge.challengeId !== challenge.challengeId) entry.approvedChallengeId = undefined;
      entry.challenge = challenge;
    }
    for (const [identity, challenge] of pending) {
      if (windows.has(identity) || hidden.has(challenge.challengeId)) continue;
      const development = process.env.AGLIT_RUNTIME_MODE === 'development' || process.env.NODE_ENV === 'development';
      const devRenderer = development ? process.env.VITE_DEV_SERVER_URL : undefined;
      const target = new URL(devRenderer || `http://127.0.0.1:${process.env.SERVER_PORT || '49117'}`);
      if (!['localhost', '127.0.0.1'].includes(target.hostname)) continue;
      target.pathname = devRenderer ? `${target.pathname.replace(/\/+$/, '')}/` : '/';
      target.search = '?aglitSecurityCodeWindow=1';
      target.searchParams.set('runtimeName', app.getName());
      target.hash = '';
      const documentUrl = target.href;
      const created = new BrowserWindow({ width: 480, height: 520, frame: false, resizable: false, minimizable: false, maximizable: false,
        title: `${app.getName()} — Approve remote device`, show: false, autoHideMenuBar: true, backgroundColor: '#ffffff',
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      const entry: ApprovalWindow = { window: created, challenge, documentUrl };
      windows.set(identity, entry);
      if (process.platform === 'darwin') created.setWindowButtonVisibility(false);
      // Separate requests must be visible without silently retargeting a dialog or stealing focus.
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
        if (windows.get(identity) === entry && valid(entry.challenge) && !created.isDestroyed()) created.showInactive();
      }).catch(error => {
        console.error('[RemoteSecurityWindow] Failed to load local approval window', { code: typeof error?.code === 'string' ? error.code : 'unknown' });
        close(identity, entry);
      });
    }
  });
  sessions.publishSummaryUpdate();
  const expiry = setInterval(() => { for (const [identity, entry] of windows) if (!valid(entry.challenge)) close(identity, entry); }, 1000);
  app.once('before-quit', () => {
    unsubscribe(); clearInterval(expiry);
    for (const [identity, entry] of windows) close(identity, entry);
    ipcMain.removeHandler('remote-security-window');
  });
}
