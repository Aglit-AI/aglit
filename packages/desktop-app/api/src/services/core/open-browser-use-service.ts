import { randomUUID, createHash } from 'crypto';
import { bindChatResourceCleanup, unbindChatResourceCleanup } from './chat-resource-cleanup';
import { trackChatResource } from './chat-resource-registry';
import { Worker } from 'worker_threads';
import { PathManager } from '../../utils/path-manager';
import type { OpenAutomationActionContext, OpenAutomationCapture, OpenAutomationNativeCall } from './open-automation-evidence';
import { OPEN_BROWSER_WORKER_SOURCE } from './open-browser-use-worker';
// The same packaged extension helper owns registration and exact profile binding.
// @ts-ignore CommonJS extension package has no TypeScript declarations.
import { browserExtensionRuntime } from '../../utils/browser-extension-runtime';

type RecordValue = Record<string, any>;
type Connection = { socketPath: string; token: string; extensionId: string;
  browser: { pid?: number; appId: string; appName: string } };
type Client = { request(method: string, params?: RecordValue): Promise<any>; close(): void };
type Invocation = {
  actionContext?: OpenAutomationActionContext;
  id: string; employeeId: string; sessionId: string; signal?: AbortSignal; captureOnly: boolean; toolReason: string;
  assertAdmitted: () => Promise<void>; captures: Map<string, OpenAutomationCapture | null>; previewTabs: Set<number>;
  previews: Map<number, RecordValue>; screenshotAttempts: number;
  transportFailure?: Error;
  resolve: (result: RecordValue) => void; reject: (error: Error) => void;
};
type Session = {
  id: string; worker?: Worker; client?: Client; connecting?: Promise<Client>; connection?: Connection; closed: boolean;
  queue: Promise<unknown>; nativeQueue: Promise<unknown>; queued: number;
  active?: Invocation; tabs: Map<number, RecordValue>; openedTabs: Set<number>; idle?: NodeJS.Timeout;
  tabCount?: { count: number; observedAt: number };
};
const record = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const tabId = (value: unknown): number => {
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(id) || Number(id) <= 0) throw new Error('An exact native browser tab ID is required.');
  return Number(id);
};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;
const readMethods = new Set(['getInfo', 'getTabs', 'getUserTabs']);
const BROWSER_WAKE_WAIT_MS = 15_000;
const BROWSER_WAKE_RETRY_AFTER_MS = 60_000;
let pendingBrowserWake: Promise<Connection> | undefined;
let browserWakeFailedAt = 0;

/** Chrome stops an idle extension worker, and its native host exits with it.
 * Nothing restarts either until Chrome sees a browser event, so an idle Chrome
 * stays disconnected. Start the registered extension and wait for its host
 * rather than fail the browser call. Calls share one attempt. */
export async function resolveBrowserConnection(): Promise<Connection> {
  const { host } = browserExtensionRuntime();
  const profile = PathManager.getUserDataPath();
  try { return await host.resolveConnection(profile); }
  catch (original) {
    const reason = original instanceof Error ? original.message : String(original);
    if (!/^Aglit browser (?:extension is not connected|registration is stale)/.test(reason) ||
        Date.now() - browserWakeFailedAt < BROWSER_WAKE_RETRY_AFTER_MS) throw original;
    return pendingBrowserWake ??= (async () => {
      const started = Date.now();
      try {
        if (!await host.wakeRegisteredExtension(profile)) throw original;
        console.warn('[OpenBrowserUse] Chrome extension not connected; opened its page to start it', { reason: reason.slice(0, 80) });
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 500));
          try {
            const connection = await host.resolveConnection(profile);
            console.warn('[OpenBrowserUse] Chrome extension connected after start', { waitedMs: Date.now() - started });
            return connection;
          } catch (error) {
            if (Date.now() - started < BROWSER_WAKE_WAIT_MS) continue;
            console.warn('[OpenBrowserUse] Chrome extension did not connect after start', { waitedMs: Date.now() - started,
              reason: (error instanceof Error ? error.message : String(error)).slice(0, 80) });
            throw original;
          }
        }
      } catch (error) {
        browserWakeFailedAt = Date.now();
        if (error !== original) console.warn('[OpenBrowserUse] Chrome extension start failed', {
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
        throw original;
      }
    })().finally(() => { pendingBrowserWake = undefined; });
  }
}
const MAX_SCREENSHOTS_PER_EXECUTION = 2;
const IDLE_RETIRE_MS = 15 * 60_000;
const FRESH_SESSION_HINT = 'This chat\'s browser session restarted (after 15 idle minutes or an app restart), ' +
  'so variables from earlier calls, such as tab handles, are gone. Get the tab again with ' +
  'await cua.getState() and cua.getTab(tabId), then retry. If it has closed, open a new one.';
const rpcMethods = new Set([
  'getInfo', 'getTabs', 'getUserTabs', 'createTab', 'claimUserTab', 'attach', 'detach', 'executeCdp',
  'moveMouse', 'waitForFileChooser', 'setFileChooserFiles',
  'getUserHistory', 'readClipboardText', 'writeClipboardText', 'readClipboard', 'writeClipboard',
  'nameSession', 'turnEnded', 'focusTab', 'markHandoff', 'navigateTab', 'reloadTab', 'closeTab',
]);

/** Open-source native browser executor. The canonical provider admits unrestricted
 * code execution; this worker is a lifecycle boundary, not a JavaScript sandbox.
 * Private bridge credentials and verified capture receipts never enter the worker. */
export class OpenBrowserUseService {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly options: {
    onNativeCall?: (call: OpenAutomationNativeCall) => Promise<void>;
    /** True while a call for this chat still awaits approval and needs this session's bindings. */
    holdIdle?: (employeeId: string, sessionId: string) => boolean;
  } = {}) {}

  /** Retire an idle session, unless a call that depends on its bindings is awaiting approval. */
  private armIdle(key: string, session: Session): void {
    if (session.closed) return;
    if (session.idle) clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      let held = false;
      try {
        const [employeeId, sessionId] = JSON.parse(key) as [string, string];
        held = this.options.holdIdle?.(employeeId, sessionId) === true;
      } catch { held = false; }
      if (held) this.armIdle(key, session);
      else void this.retire(key, session);
    }, IDLE_RETIRE_MS);
    session.idle.unref();
  }

  private key(employeeId: string, sessionId: string): string {
    if (!employeeId || !sessionId) throw new Error('Browser employee and session are required.');
    return JSON.stringify([employeeId, sessionId]);
  }

  recentTabCount(employeeId: string, sessionId: string): number | undefined {
    const inventory = this.sessions.get(this.key(employeeId, sessionId))?.tabCount;
    return inventory && Date.now() - inventory.observedAt < 30_000 ? inventory.count : undefined;
  }

  private create(key: string): Session {
    // Focus needs only a scoped native connection, not a JavaScript runtime.
    const session: Session = { id: randomUUID(), closed: false, queue: Promise.resolve(),
      nativeQueue: Promise.resolve(), queued: 0, tabs: new Map(), openedTabs: new Set() };
    this.sessions.set(key, session);
    const [employeeId, sessionId] = JSON.parse(key) as [string, string];
    trackChatResource('automation-session', `open-browser:${session.id}`, {employeeId, sessionId});
    bindChatResourceCleanup('automation-session', `open-browser:${session.id}`, {employeeId, sessionId}, async () => {
      if (this.sessions.get(key) !== session || session.closed || session.active || session.queued ||
          this.options.holdIdle?.(employeeId, sessionId)) return false;
      await this.retire(key, session);
      return true;
    });
    return session;
  }

  private worker(key: string, session: Session): Worker {
    if (session.worker) return session.worker;
    const worker = new Worker(OPEN_BROWSER_WORKER_SOURCE, { eval: true });
    session.worker = worker;
    const [employeeId, sessionId] = JSON.parse(key) as [string, string];
    trackChatResource('background-process', `open-browser:${session.id}:worker`, {employeeId, sessionId});
    worker.on('message', message => {
      const active = session.active;
      if (message?.type === 'result' && active && active.id === message.invocationId) {
        active.resolve(record(message.result));
      } else if (message?.type === 'native') {
        const dispatch = async () => {
          try {
            const active = session.active;
            if (!active || active.id !== message.invocationId) throw new Error('Original browser invocation is no longer active.');
            const result = await this.dispatch(session, active, message.method, record(message.params));
            if (!session.closed) worker.postMessage({type:'response', id:message.id, result});
          } catch (error) {
            if (!session.closed) worker.postMessage({type:'response', id:message.id,
              error:error instanceof Error ? error.message : String(error)});
          }
        };
        // Event observers must be armed while the gesture that triggers them
        // proceeds. Input and capture actions retain their ordered host queue.
        if (['waitForFileChooser','waitForDownload'].includes(message.method)) void dispatch();
        else session.nativeQueue = session.nativeQueue.catch(() => {}).then(dispatch);
      }
    });
    worker.on('error', error => { session.active?.reject(error); void this.retire(key, session); });
    worker.on('exit', () => {
      if (!session.closed) {
        session.active?.reject(new Error('Browser JavaScript worker exited.'));
        void this.retire(key, session);
      }
    });
    return worker;
  }

  private async admitted(session: Session, invocation: Invocation): Promise<void> {
    if (session.closed || session.active !== invocation || invocation.signal?.aborted)
      throw new Error('Browser execution cancelled or authorization changed.');
    await invocation.assertAdmitted();
    if (session.closed || session.active !== invocation || invocation.signal?.aborted)
      throw new Error('Browser execution cancelled or authorization changed.');
  }

  private async connect(session: Session, invocation: Invocation): Promise<Client> {
    if (session.client) return session.client;
    if (!session.connecting) {
      session.connecting = this.connectNew(session,invocation).finally(() => {session.connecting = undefined;});
    }
    return session.connecting;
  }

  private async connectNew(session: Session, invocation: Invocation): Promise<Client> {
    if (session.client) return session.client;
    await this.admitted(session, invocation);
    const connection: Connection = await resolveBrowserConnection();
    await this.admitted(session, invocation);
    const original = session.connection;
    if (original && (original.socketPath !== connection.socketPath || original.extensionId !== connection.extensionId ||
        original.browser.appId !== connection.browser.appId ||
        !Number.isSafeInteger(original.browser.pid) || original.browser.pid !== connection.browser.pid)) {
      const failure = new Error('Original browser process or profile changed; initialize a new browser session and select its current tabs.');
      await this.retire(this.key(invocation.employeeId, invocation.sessionId), session, failure);
      throw failure;
    }
    // Keep the import native in the source host: this SDK has no require export.
    // Desktop's bundled entry still inlines it, including from app.asar.unpacked.
    const { OpenBrowserUseClient } = await import('open-browser-use-sdk');
    await this.admitted(session, invocation);
    const client: Client = new OpenBrowserUseClient({ socketPath: connection.socketPath,
      sessionId: session.id, turnId: session.id, timeoutMs: 20_000 });
    try {
      await this.admitted(session, invocation);
      await client.request('aglit.authenticate', {token:connection.token});
      await this.admitted(session, invocation);
      const info = record(await client.request('getInfo'));
      if (record(info.metadata).extensionId !== connection.extensionId)
        throw new Error('Original Aglit browser extension identity changed.');
      await this.options.onNativeCall?.({backend:'open-browser-use',employeeId:invocation.employeeId,
        sessionId:invocation.sessionId,invocationId:invocation.id,toolReason:invocation.toolReason,actionContext:invocation.actionContext,callId:randomUUID(),tool:'getInfo',arguments:{},
        result:{content:[{type:'text',text:JSON.stringify(info)}],isError:false}});
      await this.admitted(session,invocation);
      if (!text(connection.browser.appId) || !text(connection.browser.appName))
        throw new Error('Verified native browser identity is unavailable.');
      session.connection = connection; session.client = client;
      return client;
    } catch (error) { client.close(); throw error; }
  }

  private target(session: Session, id?: number): OpenAutomationCapture['target'] | undefined {
    if (!id || !session.connection) return;
    const tab = session.tabs.get(id);
    if (!tab) return;
    return { appId:session.connection.browser.appId, appName:session.connection.browser.appName,
      windowName:(text(tab.title) ?? text(tab.url) ?? 'Browser tab').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,500), tabId:String(id) };
  }

  private inventory(session: Session, method: string, result: unknown): void {
    if (method === 'getTabs' || method === 'getUserTabs') {
      const tabs = Array.isArray(result) ? result : record(result).tabs;
      if (!Array.isArray(tabs)) throw new Error('Native browser returned an invalid tab inventory.');
      if (method === 'getTabs') session.tabCount = { count: tabs.length, observedAt: Date.now() };
      if (method === 'getUserTabs') session.tabs.clear();
      for (const value of tabs.slice(0,1024)) {
        const tab = record(value);
        try { session.tabs.set(tabId(tab.id), {...tab}); } catch { /* Ignore malformed native entries. */ }
      }
    } else if (method === 'createTab' || method === 'claimUserTab') {
      session.tabCount = undefined;
      const tab = record(result);
      if (tab.id !== undefined) session.tabs.set(tabId(tab.id), {...tab});
    }
  }

  private async native(session: Session, invocation: Invocation, method: string, params: RecordValue = {}): Promise<any> {
    if (invocation.transportFailure) throw invocation.transportFailure;
    if (!rpcMethods.has(method)) throw new Error('Unsupported Open Browser Use native method.');
    if (Object.keys(params).some(key => ['session_id','turn_id','token','socketPath'].includes(key)))
      throw new Error('Native browser transport and session identity are host-owned.');
    if (method === 'executeCdp') {
      const target=record(params.target);
      if (Object.keys(target).join(',')!=='tabId') throw new Error('CDP requires an exact session-owned native tab target.');
      tabId(target.tabId);
      if (typeof params.method!=='string' || /^(Browser|Target)\./.test(params.method))
        throw new Error('Browser-wide and cross-target CDP commands are not admitted by a tab session.');
    }
    if (invocation.captureOnly && !readMethods.has(method) && method !== 'attach' &&
        !(method === 'executeCdp' && params.method === 'Page.captureScreenshot'))
      throw new Error('Live capture admission permits screenshots only.');
    const client = await this.connect(session, invocation);
    await this.admitted(session, invocation);
    // Closing destroys the only original capture target. Persist its final frame
    // through the same audited screenshot path before sending the close command.
    if (method === 'closeTab' || method === 'executeCdp' && params.method === 'Page.close') {
      await this.capturePreview(session, invocation, tabId(params.tabId ?? record(params.target).tabId));
    }
    const callId = randomUUID();
    let result: any;
    if (method === 'executeCdp' && params.method === 'Page.captureScreenshot') {
      if ((invocation.screenshotAttempts ?? 0) >= MAX_SCREENSHOTS_PER_EXECUTION)
        throw new Error('Screenshot limit reached (2 per execution). Inspect the captured frames, then use a separate call for another screenshot.');
      // Count attempts, including failures, before dispatch so retries and direct
      // CDP calls cannot create an unbounded burst in the same invocation.
      invocation.screenshotAttempts = (invocation.screenshotAttempts ?? 0) + 1;
    }
    try { result = await client.request(method, params); }
    catch (error) {
      await this.options.onNativeCall?.({backend:'open-browser-use', employeeId:invocation.employeeId,
        sessionId:invocation.sessionId, invocationId:invocation.id,toolReason:invocation.toolReason,actionContext:invocation.actionContext, callId, tool:method, arguments:params,
        result:{isError:true,content:[{type:'text',text:error instanceof Error ? error.message : String(error)}]}});
      // The extension can return a completed RPC with a CDP command timeout.
      // That is not a broken transport: report the error without replaying the
      // command, and retain the worker so a later cell can inspect the same tab.
      const message = error instanceof Error ? error.message : text(record(error).message) ?? String(error);
      const commandTimedOut = method === 'executeCdp' &&
        /^Timed out after \d+ms waiting for CDP command\.$/i.test(message);
      // A transport timeout/disconnect still has unknown native completion.
      // End this invocation without replay. A later invocation can reconnect
      // while retaining its handles, only to the same verified browser process.
      if (!commandTimedOut && /timed out|socket closed|socket is not connected|ECONN|EPIPE/i.test(message)) {
        invocation.transportFailure = new Error(`Browser ${method}${method === 'executeCdp' ? ` (${params.method})` : ''} failed: ${message}. No action was replayed; the next invocation can reconnect.`);
        if (session.client === client) session.client = undefined;
        client.close();
      }
      throw error;
    }
    this.inventory(session, method, result);
    trackChatResource('automation-session', `open-browser:${session.id}`, invocation);
    const closedTab = method === 'closeTab' || method === 'executeCdp' && params.method === 'Page.close';
    let id: number | undefined;
    // createTab only gets its exact target ID after the native call succeeds.
    const suppliedId = method === 'createTab' ? record(result).id : params.tabId ?? record(params.target).tabId;
    if (suppliedId !== undefined) id = tabId(suppliedId);
    // Only createTab establishes ownership; claims and inventory include human tabs.
    if (id && method === 'createTab') session.openedTabs.add(id);
    if (id && session.openedTabs.has(id)) {
      trackChatResource('browser-tab', `open-browser:${session.id}:tab:${id}`, invocation, closedTab);
      if (closedTab) session.openedTabs.delete(id);
    }
    const target = this.target(session, id);
    if (target && id) {
      if (method === 'detach' || method === 'closeTab' || method === 'executeCdp' && ['Page.captureScreenshot', 'Page.close'].includes(params.method)) {
        invocation.previewTabs.delete(id);
      } else {
        invocation.previewTabs.add(id);
      }
    }
    let auditResult: RecordValue = { content:[{type:'text',text:JSON.stringify(result)}], isError:false };
    if (method === 'executeCdp' && params.method === 'Page.captureScreenshot' && target &&
        !session.closed && session.active === invocation && !invocation.signal?.aborted) {
      const data = record(result).data;
      if (typeof data !== 'string' || data.length > 14*1024*1024 || data.length % 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Invalid original native screenshot.');
      const bytes = Buffer.from(data,'base64');
      if (!bytes.length || bytes.length > 10*1024*1024 || bytes.toString('base64') !== data) throw new Error('Invalid original native screenshot.');
      const png = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
      const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      if (!png && !jpeg) throw new Error('Unsupported original native screenshot encoding.');
      const receipt: OpenAutomationCapture = {version:1,backend:'open-browser-use',target,
        mimeType:png ? 'image/png' : 'image/jpeg',sha256:createHash('sha256').update(bytes).digest('hex')};
      const previous = invocation.captures.get(receipt.sha256);
      invocation.captures.set(receipt.sha256, previous === null || previous &&
        JSON.stringify(previous.target) !== JSON.stringify(receipt.target) ? null : receipt);
      auditResult = {content:[{type:'image',data,mimeType:receipt.mimeType}],
        _meta:{'aglit/openAutomationCapture':receipt}, isError:false};
      invocation.previews.set(id!, auditResult);
    }
    if (session.closed || session.active !== invocation || invocation.signal?.aborted)
      auditResult = {content:[{type:'text',text:'Native action completed after cancellation; result withheld.'}],isError:false};
    try {
    await this.options.onNativeCall?.({backend:'open-browser-use',employeeId:invocation.employeeId,
      sessionId:invocation.sessionId,invocationId:invocation.id,toolReason:invocation.toolReason,actionContext:invocation.actionContext,callId,tool:method,arguments:params,
      result:auditResult,...(target ? {target} : {})});
    } catch (error) {
      // A failed audit cannot authorize the evaluated script to continue acting.
      await this.retire(this.key(invocation.employeeId,invocation.sessionId),session,
        new Error(`Browser ${method} audit failed: ${error instanceof Error ? error.message : String(error)}`));
      throw error;
    }
    if (closedTab && id) {
      session.tabCount = undefined;
      session.tabs.delete(id);
      invocation.previewTabs.delete(id);
      // The final frame is already audited. Returning it as a live outer preview
      // would resurrect the stream after the close receipt marks it ended.
      invocation.previews.delete(id);
    }
    await this.admitted(session, invocation);
    return result;
  }

  private async capturePreview(session: Session, invocation: Invocation, id: number): Promise<void> {
    if (!this.target(session, id)) return;
    if (invocation.screenshotAttempts >= MAX_SCREENSHOTS_PER_EXECUTION) return;
    try {
      await this.native(session, invocation, 'attach', {tabId:id});
      await this.native(session, invocation, 'executeCdp', {
        target: {tabId:id}, method:'Page.captureScreenshot', commandParams:{format:'png'},
      });
    } catch {
      // Unsupported/unavailable screenshots must not turn a successful action
      // into failure. Cancellation, revoked admission and retired transports
      // still stop execution, including a not-yet-sent close command.
      await this.admitted(session, invocation);
    }
  }

  private async dispatch(session: Session, invocation: Invocation, method: string, params: RecordValue): Promise<any> {
    if (method === 'capture') {
      const id = tabId(params.tabId);
      await this.native(session, invocation, 'getUserTabs');
      if (!this.target(session,id)) throw new Error('Original browser tab is unavailable.');
      await this.native(session, invocation, 'attach', {tabId:id});
      const image = await this.native(session, invocation, 'executeCdp',
        {target:{tabId:id}, method:'Page.captureScreenshot', commandParams:{format:'png'}});
      return {content:[{type:'image',data:record(image).data,mimeType:'image/png'}]};
    }
    if (['navigateTab', 'reloadTab', 'closeTab'].includes(method)) {
      const id = tabId(params.tabId);
      try {
        return await this.native(session, invocation, method, params);
      } catch (error) {
        // Only an old extension's explicit missing handler permits the legacy
        // path. A denied, failed or uncertain mutation must never be replayed.
        if ((error instanceof Error ? error.message : String(error)) !== `No handler registered for method: ${method}`) throw error;
        await this.native(session, invocation, 'attach', {tabId:id});
        return this.native(session, invocation, 'executeCdp', {target:{tabId:id},
          method:{navigateTab:'Page.navigate',reloadTab:'Page.reload',closeTab:'Page.close'}[method],
          commandParams:method === 'navigateTab' ? {url:params.url} : {}});
      }
    }
    return this.native(session, invocation, method, params);
  }

  async fillSavedPassword(employeeId: string, sessionId: string, exactTabId: string, expectedOrigin: string | undefined,
    selector: string, consume: () => Promise<{password: string} | null>, signal: AbortSignal | undefined,
    authorize: () => Promise<void>, siteHosts?: string[]): Promise<RecordValue> {
    const id = tabId(exactTabId);
    const { result } = await this.execute(employeeId, sessionId, '/* protected password fill */',
      'Fill saved password in the verified tab', signal, false, authorize, async (session, invocation) => {
        const result = (status: string) => ({ success: status === 'filled', status });
        const client = await this.connect(session, invocation);
        const cdp = async (method: string, commandParams: RecordValue = {}) => {
          await this.admitted(session, invocation);
          return record(await client.request('executeCdp', { target: {tabId:id}, method, commandParams }));
        };
        let objectId: string | undefined;
        let attempted = false;
        try {
          // Attach and CDP both verify ownership in the extension. No active-tab
          // fallback is permitted, and the original browser/profile is pinned.
          await this.admitted(session, invocation);
          await client.request('attach', {tabId:id});
          const tree = await cdp('Page.getFrameTree');
          const frame = record(record(tree.frameTree).frame);
          if (typeof frame.id !== 'string' || typeof frame.url !== 'string' || !URL.canParse(frame.url))
            return result('target_changed');
          const url = new URL(frame.url);
          if (url.protocol !== 'https:' ||
              (expectedOrigin !== undefined && url.origin !== expectedOrigin)) return result('target_changed');
          // A saved password is entered only on the site it was saved for, never on
          // whatever HTTPS page the tab happens to show. Checked before it is read.
          // Exact host: subdomains can belong to other parties.
          if (siteHosts && !siteHosts.includes(url.host))
            return result('site_mismatch');
          const origin = url.origin;
          const world = await cdp('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'aglit-saved-credential' });
          if (!Number.isSafeInteger(world.executionContextId)) return result('secure_field_unavailable');
          const expression = '(' + String(function (expectedOrigin: string, selector: string) {
            if (location.origin !== expectedOrigin || !isSecureContext || window.top !== window) return 'target_changed';
            const visible = (element: Element) => element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility === 'visible' &&
              (typeof element.checkVisibility !== 'function' || element.checkVisibility({ checkOpacity: true }));
            const fields = Array.from(document.querySelectorAll(selector)).filter(
              (field): field is HTMLInputElement => field instanceof HTMLInputElement && field.type === 'password' &&
                !field.matches(':disabled') && !field.readOnly && visible(field) &&
                (!field.form || new URL(field.form.action, document.URL).origin === expectedOrigin),
            );
            if (fields.length === 1) return fields[0];
            if (fields.length > 1) return 'multiple_visible_matches';
            for (const frame of Array.from(document.querySelectorAll('iframe, frame'))) {
              if (!(frame instanceof HTMLIFrameElement || frame instanceof HTMLFrameElement) || !visible(frame)) continue;
              const frameWindow = frame.contentWindow;
              if (!frameWindow) continue;
              try {
                void frameWindow.location.href;
              } catch (error) {
                if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
                return 'cross_origin_frame';
              }
            }
            return 'no_visible_match';
          }) + ')(' + JSON.stringify(origin) + ',' + JSON.stringify(selector) + ')';
          const observed = await cdp('Runtime.evaluate', { expression, contextId: world.executionContextId });
          if (observed.exceptionDetails) return result('secure_field_unavailable');
          const candidate = record(observed.result);
          if (candidate.value === 'target_changed' || candidate.value === 'no_visible_match' ||
              candidate.value === 'multiple_visible_matches' || candidate.value === 'cross_origin_frame') return result(candidate.value);
          objectId = text(candidate.objectId);
          if (!objectId) return result('secure_field_unavailable');
          const secret = await consume().catch(() => null);
          if (!secret?.password || secret.password.length > 8192) return result('credential_unavailable');
          await this.admitted(session, invocation);
          attempted = true;
          // The RemoteObject binds the original document and field instance. The
          // guarded write and checks run synchronously in an isolated world. Never
          // route its arguments or response through the worker or native audit.
          const filled = await cdp('Runtime.callFunctionOn', {
            objectId, returnByValue: true, silent: true,
            functionDeclaration: String(function (this: HTMLInputElement, expectedOrigin: string, password: string) {
              if (location.origin !== expectedOrigin || !isSecureContext || window.top !== window || this.ownerDocument !== document ||
                !this.isConnected || this.type !== 'password' || this.matches(':disabled') || this.readOnly ||
                !this.getClientRects().length || getComputedStyle(this).visibility !== 'visible' ||
                (typeof this.checkVisibility === 'function' && !this.checkVisibility({ checkOpacity: true })) ||
                (this.form && new URL(this.form.action, document.URL).origin !== expectedOrigin)) return false;
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
              if (!setter) return false;
              setter.call(this, password);
              this.dispatchEvent(new Event('input', {bubbles:true, composed:true}));
              this.dispatchEvent(new Event('change', {bubbles:true}));
              return this.isConnected && this.type === 'password' && this.value === password;
            }),
            arguments: [{value:origin}, {value:secret.password}],
          });
          await this.admitted(session, invocation);
          if (filled.exceptionDetails) return result('fill_unconfirmed');
          return result(record(filled.result).value === true ? 'filled' : 'fill_unconfirmed');
        } catch {
          return result(attempted ? 'fill_unconfirmed' : 'secure_field_unavailable');
        } finally {
          if (objectId) await cdp('Runtime.releaseObject', {objectId}).catch(() => {});
        }
      });
    return result;
  }

  async execute(employeeId: string, sessionId: string, code: string, toolReason: string,
    signal?: AbortSignal, captureOnly = false, assertAdmitted?: () => Promise<void>,
    protectedOperation?: (session: Session, invocation: Invocation) => Promise<RecordValue>
  ): Promise<{result: RecordValue; invocationId: string; preview?: RecordValue}> {
    if (!assertAdmitted) throw new Error('Canonical browser tool admission is required.');
    if (typeof code !== 'string' || !code.trim() || code.length > 256*1024)
      throw new Error('Browser JavaScript must be nonempty and bounded.');
    if (signal?.aborted) throw new Error('Browser execution cancelled.');
    const key = this.key(employeeId,sessionId), session = this.sessions.get(key) ?? this.create(key);
    if (session.queued >= 8) throw new Error('Browser execution queue is full.');
    if (session.idle) clearTimeout(session.idle);
    session.queued++;
    const execution = session.queue.catch(() => {}).then(async () => {
      if (session.closed || signal?.aborted) throw new Error('Browser execution cancelled.');
      if (session.idle) clearTimeout(session.idle);
      const invocationId = randomUUID();
      let invocation!: Invocation;
      const output = new Promise<RecordValue>((resolve,reject) => {
        invocation = {id:invocationId,employeeId,sessionId,signal,captureOnly,toolReason,assertAdmitted,
          captures:new Map(),previewTabs:new Set(),previews:new Map(),screenshotAttempts:0,resolve,reject};
      });
      void output.catch(() => {});
      session.active = invocation;
      const cancel = () => {
        invocation.reject(new Error('Browser execution cancelled; interrupted actions are never replayed.'));
        void this.retire(key,session);
      };
      const timer = setTimeout(cancel,120_000);
      signal?.addEventListener('abort',cancel,{once:true});
      try {
        await this.admitted(session,invocation);
        if (protectedOperation) {
          const result = await protectedOperation(session, invocation);
          await this.admitted(session, invocation);
          return { result, invocationId };
        }
        const freshSession = !session.worker;
        this.worker(key,session).postMessage({type:'run',invocationId,code});
        const raw = await output;
        await session.nativeQueue;
        if (invocation.transportFailure) throw invocation.transportFailure;
        await this.admitted(session,invocation);
        // One final original frame per exact tab touched by this cell, rather
        // than requiring agents to remember a separate screenshot call.
        for (const id of [...invocation.previewTabs]) {
          if (invocation.screenshotAttempts >= MAX_SCREENSHOTS_PER_EXECUTION) break;
          await this.capturePreview(session, invocation, id);
        }
        // Worker-authored metadata never becomes native capture evidence.
        const content = Array.isArray(raw.content) ? raw.content.map((value: unknown) => {
          const item = record(value);
          if (item.type === 'image') return {type:'image',data:item.data,mimeType:item.mimeType};
          return {type:'text',text:String(item.text ?? '')};
        }) : [];
        // A new worker holds none of the bindings an earlier worker for this chat had.
        if (freshSession && raw.isError === true && content.some((item: RecordValue) =>
          item.type === 'text' && / is not defined$/.test(String(item.text))))
          content.push({type:'text',text:FRESH_SESSION_HINT});
        const result: RecordValue = {content,isError:raw.isError === true};
        const images = content.filter((item: RecordValue) => item.type === 'image');
        if (images.length === 1 && typeof images[0].data === 'string') {
          const receipt = invocation.captures.get(createHash('sha256').update(Buffer.from(images[0].data,'base64')).digest('hex'));
          if (receipt && receipt.mimeType === images[0].mimeType)
            result._meta = {'aglit/openAutomationCapture':receipt};
        }
        // A single exact target can supply the outer tool's artifact without
        // duplicating screenshot bytes into the model's textual result.
        const preview = invocation.previews.size === 1 ? invocation.previews.values().next().value : undefined;
        return {result,invocationId,preview};
      } finally {
        clearTimeout(timer); signal?.removeEventListener('abort',cancel);
        if (session.active === invocation) session.active = undefined;
        this.armIdle(key,session);
      }
    });
    session.queue = execution;
    return execution.finally(async () => {
      session.queued--;
      if (!session.worker && session.queued === 0) await this.retire(key,session);
    });
  }

  async focusTab(employeeId: string, sessionId: string, exactTabId: string, signal?: AbortSignal,
    assertAdmitted?: () => Promise<void>, toolReason = 'Focus the browser tab', actionContext?: OpenAutomationActionContext): Promise<{success:boolean;error?:string;targetUnavailable?:boolean;timingMs?:Record<string, number>}> {
    try {
      if (!assertAdmitted) throw new Error('Canonical browser tool admission is required.');
      const id=tabId(exactTabId), key=this.key(employeeId,sessionId);
      if (signal?.aborted) throw new Error('Browser focus cancelled.');
      const session=this.sessions.get(key) ?? this.create(key);
      if (session.queued>=8) throw new Error('Browser execution queue is full.');
      if (session.idle) clearTimeout(session.idle);
      session.queued++;
      const queuedAt = performance.now();
      const focus=session.queue.catch(()=>{}).then(async()=>{
        const dequeuedAt = performance.now();
        if(session.closed || signal?.aborted)throw new Error('Browser focus cancelled.');
        if(session.idle)clearTimeout(session.idle);
        const invocation:Invocation={id:randomUUID(),employeeId,sessionId,signal,captureOnly:false,toolReason,actionContext,
          assertAdmitted,captures:new Map(),previewTabs:new Set(),previews:new Map(),screenshotAttempts:0,resolve:()=>{},reject:()=>{}};
        session.active=invocation;
        const cancel=()=>{void this.retire(key,session);};
        signal?.addEventListener('abort',cancel,{once:true});
        try{
          // Host-owned UI focus never trusts evaluated JavaScript as proof of
          // success. The actual extension must confirm this exact native tab.
          const claimStartedAt = performance.now();
          await this.native(session,invocation,'claimUserTab',{tabId:id,publishCursor:false});
          const claimFinishedAt = performance.now();
          const result=record(await this.native(session,invocation,'focusTab',{tabId:id}));
          const focusFinishedAt = performance.now();
          if(result.success!==true || tabId(result.tabId)!==id)
            throw new Error('Original native browser tab focus could not be verified.');
          return {success:true,timingMs:{
            queue: Math.round(dequeuedAt - queuedAt),
            claimRpc: Math.round(claimFinishedAt - claimStartedAt),
            focusRpc: Math.round(focusFinishedAt - claimFinishedAt),
          }};
        }finally{
          signal?.removeEventListener('abort',cancel);
          if(session.active===invocation)session.active=undefined;
          this.armIdle(key,session);
        }
      });
      session.queue=focus;
      return await focus.finally(async()=>{
        session.queued--;
        // Do not retain a worker slot or socket for a thumbnail-only operation.
        // A queued execute shares this session and promotes it to a worker.
        if (!session.worker && session.queued===0) await this.retire(key,session);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message,
        targetUnavailable: /^(?:No tab with id: \d+\.?|No tab with given id found\.?)$/.test(message) || undefined };
    }
  }

  async close(employeeId: string, sessionId: string): Promise<void> {
    const key=this.key(employeeId,sessionId), session=this.sessions.get(key);
    if (session) await this.retire(key,session);
  }
  async revoke(employeeId: string, sessionId: string): Promise<void> {await this.close(employeeId,sessionId);}
  private async retire(key: string, session: Session, failure = new Error('Browser session closed.')): Promise<void> {
    if (session.closed) return;
    session.closed=true;
    if (session.idle) clearTimeout(session.idle);
    session.active?.reject(failure);
    session.client?.close();
    if (this.sessions.get(key) === session) this.sessions.delete(key);
    await session.worker?.terminate();
    const [employeeId, sessionId] = JSON.parse(key) as [string, string];
    unbindChatResourceCleanup('automation-session', `open-browser:${session.id}`, {employeeId, sessionId});
    trackChatResource('automation-session', `open-browser:${session.id}`, {employeeId, sessionId}, true);
    trackChatResource('background-process', `open-browser:${session.id}:worker`, {employeeId, sessionId}, true);
    // Tab records remain until confirmed closed: disconnect is not a close receipt.
    // Closing the client releases the session. The extension then closes unclaimed
    // agent-opened tabs after a grace period, including when this process crashes.
  }
}
