import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import path from 'node:path';
import type { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import type { RemoteSessionSummary } from '@aglit-ai/types';
import { selectRemoteSecurityChallenge } from './remote-security-challenge-selection';

/** A narrow native window hosts the same security-code component as Desktop.
 * Codes never enter a URL, command line or a general-purpose renderer API. */
let initialized = false;
export function initializeRemoteSecurityWindow(sessions: RemoteSessionService) {
  if(initialized)return;
  initialized=true;
  let window: BrowserWindow | undefined;
  let challenge: RemoteSessionSummary['challenges'][number] | undefined;
  let documentUrl = '';
  let loading = false;
  let approvedChallengeId: string | undefined;
  let pendingRequests: RemoteSessionSummary['challenges'] = [];
  const hidden = new Set<string>();
  const owns = (event: Electron.IpcMainInvokeEvent) => Boolean(window && !window.isDestroyed() &&
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame?.url === documentUrl && event.sender.getURL() === documentUrl);
  const valid = () => challenge?.status === 'pending' && Date.parse(challenge.expiresAt) > Date.now();
  ipcMain.handle('remote-security-window', async (event, action: unknown, selectedId: unknown) => {
    if (!owns(event)) throw Error('Original security window required');
    if (action === 'requests') return pendingRequests.filter(value => Date.parse(value.expiresAt) > Date.now()).map(value => ({
      challengeId: value.challengeId, deviceLabel: value.deviceLabel, createdAt: value.createdAt,
    }));
    if (action === 'select' && typeof selectedId === 'string') {
      const selected = pendingRequests.find(value => value.challengeId === selectedId && Date.parse(value.expiresAt) > Date.now());
      if (!selected) throw Error('Sign-in request expired');
      challenge = selected;
      approvedChallengeId = undefined;
      return { ...selected, code: undefined };
    }
    if (action === 'get') return valid() ? { ...challenge, code: approvedChallengeId === challenge!.challengeId ? challenge!.code : undefined } : null;
    if (['approve', 'copy', 'cancel'].includes(String(action)) && selectedId !== challenge?.challengeId) {
      throw Error('Sign-in request changed');
    }
    if (action === 'approve' && valid()) { approvedChallengeId = challenge!.challengeId; return challenge; }
    if (action === 'copy' && valid() && approvedChallengeId === challenge!.challengeId) { clipboard.writeText(challenge!.code || ''); return; }
    if (action === 'cancel' && valid()) { await sessions.cancelChallenge(challenge!.userEmail, challenge!.challengeId); return; }
    if (action === 'hide') { if(challenge)hidden.add(challenge.challengeId);window?.close();return; }
    throw Error('Invalid security window action');
  });
  const close = () => { const previous=window;window=undefined;previous?.close(); };
  const unsubscribe = sessions.subscribe(summary => {
    const pending = summary.challenges.filter(value => value.status === 'pending' && value.code && Date.parse(value.expiresAt)>Date.now());
    pendingRequests = pending;
    const next = selectRemoteSecurityChallenge(pending, challenge, hidden);
    if (challenge?.challengeId !== next?.challengeId) approvedChallengeId = undefined;
    challenge = next;
    if (!next) {close();return;}
    if(window && !window.isDestroyed())return;
    if(loading)return;
    loading=true;
    const development = process.env.AGLIT_RUNTIME_MODE === 'development' || process.env.NODE_ENV === 'development';
    const devRenderer = development ? process.env.VITE_DEV_SERVER_URL : undefined;
    const target = new URL(devRenderer || `http://127.0.0.1:${process.env.SERVER_PORT || '49117'}`);
    if(!['localhost','127.0.0.1'].includes(target.hostname)) {loading=false;return;}
    // Keep the configured renderer base: a Vite redirect would change the
    // document URL and correctly fail the exact IPC ownership check above.
    target.pathname=devRenderer ? `${target.pathname.replace(/\/+$/, '')}/` : '/';
    target.search='?aglitSecurityCodeWindow=1';
    target.searchParams.set('runtimeName', app.getName());
    target.hash='';documentUrl=target.href;
    const created = new BrowserWindow({width:480,height:520,frame:false,resizable:false,minimizable:false,maximizable:false,
      title:`${app.getName()} — Approve remote device`,show:false,autoHideMenuBar:true,backgroundColor:'#ffffff',
      webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    window=created;
    // Each runtime owns an ordinary window. A development pairing request must
    // never cover production approvals or steal focus from another application.
    if(process.platform==='darwin')created.setWindowButtonVisibility(false);
    created.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    created.webContents.on('will-navigate',(event,url)=>{if(url!==documentUrl)event.preventDefault();});
    created.on('close',()=>{if(window===created&&valid()&&challenge)void sessions.cancelChallenge(challenge.userEmail,challenge.challengeId);});
    created.on('closed',()=>{if(window===created){if(challenge)hidden.add(challenge.challengeId);window=undefined;}});
    void created.loadURL(documentUrl).then(()=>{if(window===created&&valid()){created.showInactive();}}).catch(error=>{
      console.error('[RemoteSecurityWindow] Failed to load local approval window', {
        code: typeof error?.code === 'string' ? error.code : 'unknown',
      });
      close();
    }).finally(()=>{loading=false;});
  });
  // Restore an already-pending challenge after Desktop restarts, even when
  // the remote browser reuses it without emitting another creation event.
  sessions.publishSummaryUpdate();
  const expiry=setInterval(()=>{if(challenge&&!valid()){challenge=undefined;close();}},1000);
  app.once('before-quit',()=>{unsubscribe();clearInterval(expiry);close();ipcMain.removeHandler('remote-security-window');});
}
