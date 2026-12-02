import { app, BrowserWindow, ipcMain, session, type IpcMainInvokeEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { parseVendorConsoleInput, vendorConsoleChannels } from './customer-mac-vendor-console-contract';
import { VendorConsoleRfb, type VmConsoleEndpoint } from './customer-mac-vendor-console-rfb';

export interface CustomerVendorConsoleOptions {
  parent?: BrowserWindow;
  preload?: string;
  title?: string;
  waitForFirstFrame?: boolean;
  signal: AbortSignal;
  /** Re-admit the held, original Tart process and the current VM ownership. */
  assertLive(): Promise<void>;
  /** The returned password Buffer is transferred to this console and erased after authentication. */
  endpoint(): Promise<VmConsoleEndpoint>;
  /** Prove that this exact connected loopback socket belongs to that held hypervisor process. */
  assertConnected(localPort: number, remotePort: number): Promise<void>;
}
export interface CustomerVendorConsoleHandle { focus(): void; close(): Promise<void>; readonly closed: Promise<void> }
const unavailable = () => new Error('The mini computer console is unavailable');
let active = false;

// This document contains no endpoint, credential, native path, process identifier or external resource.
const renderer = String.raw`
'use strict';
const bridge=window.aglitVendorConsole,canvas=document.getElementById('screen'),status=document.getElementById('status');
const context=canvas.getContext('2d',{alpha:false}),held=new Map();let width=0,height=0,mouse={x:0,y:0,mask:0},moving=false,available=false;
const send=value=>bridge.input(value).catch(()=>{available=false;status.parentElement.hidden=false;status.textContent='Console disconnected. Close this window and open the mini computer again.';});
bridge.onStatus(value=>{available=value==='connected';status.parentElement.hidden=available;status.textContent=available?'':'Console disconnected. Close this window and open the mini computer again.';});
bridge.onFrame(frame=>{
 try{
  if(canvas.width!==frame.width||canvas.height!==frame.height){canvas.width=frame.width;canvas.height=frame.height;}
  width=frame.width;height=frame.height;
  context.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba.buffer,frame.rgba.byteOffset,frame.rgba.byteLength),width,height),0,0);
  void send({kind:'ack',sequence:frame.sequence});
 }finally{frame.rgba.fill(0);}
});
const point=event=>{const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(width-1,Math.floor((event.clientX-r.left)*width/r.width))),y:Math.max(0,Math.min(height-1,Math.floor((event.clientY-r.top)*height/r.height)))};};
const buttons=value=>(value&1)|((value&2)?4:0)|((value&4)?2:0);
canvas.addEventListener('pointerdown',event=>{event.preventDefault();if(!available||!width)return;canvas.focus();canvas.setPointerCapture(event.pointerId);mouse={...point(event),mask:buttons(event.buttons)};void send({kind:'pointer',...mouse});});
canvas.addEventListener('pointermove',event=>{if(!available||!width)return;mouse={...point(event),mask:buttons(event.buttons)};if(moving)return;moving=true;setTimeout(async()=>{try{if(available)await send({kind:'pointer',...mouse});}finally{moving=false;}},35);});
canvas.addEventListener('pointerup',event=>{event.preventDefault();if(!available||!width)return;mouse={...point(event),mask:buttons(event.buttons)};void send({kind:'pointer',...mouse});});
canvas.addEventListener('pointercancel',()=>{mouse.mask=0;held.clear();void send({kind:'release'});});
canvas.addEventListener('wheel',event=>{event.preventDefault();if(!available||!width)return;const mask=Math.abs(event.deltaY)>=Math.abs(event.deltaX)?(event.deltaY<0?8:16):(event.deltaX<0?32:64);mouse={...point(event),mask:mouse.mask};void send({kind:'pointer',...mouse,mask:mouse.mask|mask});void send({kind:'pointer',...mouse});},{passive:false});
const named={Backspace:0xff08,Tab:0xff09,Enter:0xff0d,Escape:0xff1b,Delete:0xffff,Insert:0xff63,Home:0xff50,End:0xff57,PageUp:0xff55,PageDown:0xff56,ArrowLeft:0xff51,ArrowUp:0xff52,ArrowRight:0xff53,ArrowDown:0xff54,Shift:0xffe1,Control:0xffe3,Alt:0xffe9,Meta:0xffeb,CapsLock:0xffe5};
function keysym(event){if(named[event.key])return named[event.key]+(['Shift','Control','Alt','Meta'].includes(event.key)&&event.location===2?1:0);if(/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(event.key))return 0xffbd+Number(event.key.slice(1));const chars=Array.from(event.key);if(chars.length!==1)return 0;const value=chars[0].codePointAt(0);return value<=255?value:0x01000000|value;}
canvas.addEventListener('keydown',event=>{event.preventDefault();if(!available)return;const value=held.get(event.code)||keysym(event);if(!value)return;held.set(event.code,value);void send({kind:'key',keysym:value,down:true});});
canvas.addEventListener('keyup',event=>{event.preventDefault();const value=held.get(event.code);held.delete(event.code);if(available&&value)void send({kind:'key',keysym:value,down:false});});
window.addEventListener('blur',()=>{held.clear();mouse.mask=0;void send({kind:'release'});});
for(const name of ['contextmenu','paste','copy','cut','drop','dragover'])document.addEventListener(name,event=>event.preventDefault());
document.getElementById('secure-attention')?.addEventListener('click',async()=>{
 if(!available)return;
 canvas.focus();
 const keys=[0xffe3,0xffe9,0xffff];
 for(const keysym of keys){if(!available)return;await send({kind:'key',keysym,down:true});}
 for(const keysym of keys.reverse()){if(!available)return;await send({kind:'key',keysym,down:false});}
});
void send({kind:'ready'});
`;

function documentBytes(nonce: string, showWindowsKeys: boolean): string {
  const windowsKeys = showWindowsKeys ? '<button id="secure-attention" type="button">Send Ctrl+Alt+Delete</button>' : '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your mini computer</title><style nonce="'+nonce+'">'+
    'html,body{margin:0;height:100%;background:#17191d;color:#f3f4f6;font:14px system-ui}body{display:flex;flex-direction:column}header{padding:12px 16px;background:#24272d}#status{margin:0}main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto}canvas{display:block;max-width:100%;max-height:100%;object-fit:contain;outline:none;touch-action:none}canvas:focus-visible{outline:2px solid #91baff;outline-offset:-2px}'+
    '</style></head><body><header><p id="status" role="status">Connecting to your mini computer…</p></header><main><canvas id="screen" width="1" height="1" tabindex="0" aria-label="Mini computer screen"></canvas></main>'+windowsKeys+'<script nonce="'+nonce+'">'+renderer+'</script></body></html>';
}

/** Only the held VM's console is closed here. The VM and its launch job are never stopped. */
export async function openCustomerVendorConsole(options: CustomerVendorConsoleOptions): Promise<CustomerVendorConsoleHandle> {
  if (active || options.signal.aborted || options.parent?.isDestroyed()) throw unavailable();
  active = true;
  const abort = new AbortController(), signal = abort.signal;
  let window: BrowserWindow | undefined, rfb: VendorConsoleRfb | undefined, cleaned = false, ready = false, pendingInputs = 0;
  let ack: { sequence: number; resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> } | undefined;
  let inputTail = Promise.resolve(), sequence = 0, rateAt = Date.now(), rate = 0;
  let phase = 'authority';
  const trace = (value: string) => {
    phase = value;
    if (!app.isPackaged && process.env.NODE_ENV === 'development')
      console.info(JSON.stringify({kind:'aglit-development-console-progress-v1',phase:value}));
  };
  const diagnostic = (event: 'window-created' | 'document-loaded' | 'window-shown' | 'window-focused' | 'failed' | 'open-failed',
    subphase?: 'rfb' | 'owner' | 'ack' | 'input' | 'renderer') => {
    if (!app.isPackaged && process.env.NODE_ENV === 'development')
      console.info(JSON.stringify({kind:'aglit-development-console-state-v1',event,...(subphase?{subphase}:{}),
        destroyed:!window||window.isDestroyed(),visible:Boolean(window&&!window.isDestroyed()&&window.isVisible()),
        focused:Boolean(window&&!window.isDestroyed()&&window.isFocused())}));
  };
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
  let firstFrameDisplayed!: () => void;
  const firstFrame = new Promise<void>(resolve => { firstFrameDisplayed = resolve; });
  const partition = 'customer-vendor-console-'+randomBytes(16).toString('hex');
  let privateSession: ReturnType<typeof session.fromPartition>;
  try { privateSession = session.fromPartition(partition, { cache: false }); }
  catch { active = false; throw unavailable(); }
  const url = 'https://console-'+randomBytes(16).toString('hex')+'.aglit.invalid/';
  const nonce = randomBytes(24).toString('base64'), html = documentBytes(nonce, options.waitForFirstFrame === true);
  const bounded = <T>(work: Promise<T>, milliseconds = 10000): Promise<T> => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(unavailable()); return; }
    const ended = () => { cleanup(); reject(unavailable()); };
    const timer = setTimeout(ended, milliseconds);
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', ended); };
    signal.addEventListener('abort', ended, { once: true });
    work.then(value => { cleanup(); signal.aborted ? reject(unavailable()) : resolve(value); }, () => { cleanup(); reject(unavailable()); });
  });
  const assertLive = async () => { await bounded(options.assertLive()); if (cleaned || options.signal.aborted) throw unavailable(); };
  const status = (value: 'connected' | 'unavailable' | 'closed') => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(vendorConsoleChannels.status, value);
  };
  let ownsHandler = false;
  const cleanup = () => {
    if (cleaned) return; cleaned = true; abort.abort(); rfb?.close();
    if (ack) { clearTimeout(ack.timer); ack.reject(unavailable()); ack = undefined; }
    if (ownsHandler) ipcMain.removeHandler(vendorConsoleChannels.input);
    options.signal.removeEventListener('abort', stop);
    privateSession.webRequest.onBeforeRequest(null); privateSession.protocol.unhandle('https');
    // The partition is ephemeral and accepts neither storage nor downloads.
    void privateSession.clearStorageData().catch(() => {});
    active = false; resolveClosed();
  };
  const stop = () => { status('closed'); if (window && !window.isDestroyed()) window.destroy(); cleanup(); };
  const fail = (subphase: 'rfb' | 'owner' | 'ack' | 'input' | 'renderer') => { diagnostic('failed',subphase); trace('failed-'+phase); status('unavailable'); if (window && !window.isDestroyed()) window.destroy(); cleanup(); };
  const owned = (event: IpcMainInvokeEvent) => {
    if (cleaned || !window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== url) throw unavailable();
  };
  const pump = async () => {
    let operation: 'rfb' | 'owner' | 'ack' = 'rfb';
    try {
      let incomplete = 0, checkingOwner = false;
      while (!cleaned && rfb) {
        // Keep native ownership live even when the guest has no screen update.
        const ownerTimer = setInterval(() => {
          if (checkingOwner || cleaned) return;
          checkingOwner = true;
          void assertLive().catch(() => { if (!cleaned) fail('owner'); }).finally(() => { checkingOwner = false; });
        }, 1000);
        operation = 'rfb';
        let pixels: Buffer | undefined;
        try { pixels = await rfb.frame(); } finally { clearInterval(ownerTimer); }
        if (!pixels) {
          if (++incomplete > 4) throw unavailable();
          await bounded(new Promise<void>(resolve => setTimeout(resolve, 400)), 1000); continue;
        }
        incomplete = 0;
        operation = 'owner';
        await assertLive(); if (!window || window.isDestroyed() || ++sequence > 2147483647) throw unavailable();
        const acknowledged = new Promise<void>((resolve, reject) => {
          ack = { sequence, resolve, reject, timer: setTimeout(() => { ack = undefined; reject(unavailable()); }, 10000) };
        });
        window.webContents.send(vendorConsoleChannels.frame, { width: rfb.width, height: rfb.height, sequence, rgba: new Uint8Array(pixels) });
        operation = 'ack';
        await acknowledged;
        if (sequence === 1) { firstFrameDisplayed(); trace('first-frame'); }
        await bounded(new Promise<void>(resolve => setTimeout(resolve, 400)), 1000);
      }
    } catch { if (!cleaned) fail(operation); }
  };
  options.signal.addEventListener('abort', stop, { once: true });
  try {
    await assertLive();
    privateSession.setPermissionCheckHandler(() => false);
    privateSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    privateSession.on('will-download', event => event.preventDefault());
    privateSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== url || details.method !== 'GET' }));
    privateSession.protocol.handle('https', request => request.url === url && request.method === 'GET' ? new Response(html, { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    } }) : new Response('', { status: 403 }));
    window = new BrowserWindow({ title: options.title ?? 'Your mini computer', width: 1100, height: 800, minWidth: 640, minHeight: 480, show: false,
      ...(options.parent ? { parent: options.parent } : {}), autoHideMenuBar: true,
      webPreferences: { session: privateSession, preload: options.preload ?? path.join(__dirname, 'setup-preload.cjs'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, devTools: false, webSecurity: true, spellcheck: false, navigateOnDragDrop: false } });
    diagnostic('window-created');
    window.setMenu(null); window.webContents.setIgnoreMenuShortcuts(true);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-redirect', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('render-process-gone', () => fail('renderer'));
    let closing = false;
    window.on('close', event => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      void bounded(inputTail.then(async () => { await assertLive(); await rfb?.release(); }), 1500).catch(() => {}).finally(stop);
    });
    window.on('closed', cleanup);
    ipcMain.handle(vendorConsoleChannels.input, async (event, value: unknown) => {
      try {
        owned(event); const input = parseVendorConsoleInput(value);
        const now = Date.now(); if (now - rateAt >= 1000) { rateAt = now; rate = 0; }
        if (++rate > 180) throw unavailable();
        if (input.kind === 'ack') {
          if (!ack || input.sequence !== ack.sequence) throw unavailable();
          clearTimeout(ack.timer); const done = ack.resolve; ack = undefined; done(); return;
        }
        if (input.kind === 'ready') {
          if (ready || !rfb) throw unavailable(); ready = true; trace('frames'); status('connected'); void pump(); return;
        }
        if (!ready || !rfb || pendingInputs >= 64) throw unavailable();
        pendingInputs++;
        const queued = inputTail.then(async () => { owned(event); await assertLive(); if (!rfb) throw unavailable();
          if (input.kind === 'release') await rfb.release(); else await rfb.input(input);
        });
        inputTail = queued.catch(() => {}).finally(() => { pendingInputs--; });
        await queued;
      } catch { if (!cleaned && window && !window.isDestroyed() && event.sender === window.webContents) fail('input'); throw unavailable(); }
    });
    ownsHandler = true;
    trace('endpoint');
    const endpointPromise = options.endpoint();
    // Erase a late result too when closing cancels endpoint resolution.
    void endpointPromise.then(endpoint => { if (signal.aborted) endpoint.password?.fill(0); }, () => {});
    const endpoint = await bounded(endpointPromise);
    trace('authentication');
    rfb = await VendorConsoleRfb.connect(endpoint, { signal, assertLive,
      assertConnected: (localPort, remotePort) => bounded(options.assertConnected(localPort, remotePort)) });
    await assertLive();
    trace('document');
    await bounded(window.loadURL(url), 15000); if (cleaned || window.isDestroyed()) throw unavailable();
    diagnostic('document-loaded');
    window.show(); diagnostic('window-shown'); window.focus(); diagnostic('window-focused');
    if (options.waitForFirstFrame) await bounded(firstFrame, 20000);
    return { closed, async close() { if (window && !window.isDestroyed()) window.close(); else stop(); await closed; }, focus() { if (!cleaned && window && !window.isDestroyed()) { window.show(); window.focus(); } } };
  } catch { diagnostic('open-failed'); trace('failed-'+phase); stop(); throw unavailable(); }
}
