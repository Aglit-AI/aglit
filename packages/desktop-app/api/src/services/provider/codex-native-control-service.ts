import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import sharp from 'sharp';
import { observeCustomerGuestNativeReadiness } from '../user/customer-guest-native-readiness-authority';
import { COMPUTER_APP_ICONS, COMPUTER_TOOL_ICONS, getDefaultAppName, parseNativeWindowId, type NativeWindowId, type LiveStream } from '@aglit-ai/types';
import {
  CodexBrowserExtensionService, nativeRecord, nativeString,
  type CodexNativeObservation, type CodexNativeTarget, type NativeAppTarget,
  type NativeBrowserTarget, type ObservedNativeTarget, type NativeRecord,
} from '../core/browser/codex-browser-extension-service';
import { CodexCuaService } from '../core/desktop/codex-cua-service';
import { resolveCanonicalToolAppIcon } from '../tool/tool-presentation-icon';

/** The same backend-authored icon accompanies the tool result and its stream. */
const nativeControlPresentationIcon = (browser: boolean): string =>
  browser ? COMPUTER_APP_ICONS.chrome : process.platform === 'darwin' ? COMPUTER_APP_ICONS.apple
    : process.platform === 'win32' ? COMPUTER_APP_ICONS.windows : COMPUTER_TOOL_ICONS.desktop;

export interface NativeControlContext {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  /** Provider turn identity: Codex CLI item IDs are reused across invocations. */
  invocationId?: string;
  /** Registry-owned continuous native frames do not require an OS capture window. */
  nativeFrameStream?: boolean;
  /** Identity read by the registry's bounded capture code from the native Tab object. */
  capturedTabId?: string;
  capturedWindowName?: string;
  nativeCaptureTransport?: boolean;
}
export interface NativeControlProjection {
  executionId: string;
  toolName: 'codex_native_browser' | 'codex_native_cua' | 'p1_browser_use' | 'p1_computer_use';
  arguments: NativeRecord;
  result: NativeRecord;
  metadata: NativeRecord;
}
type NativeBrowserFocusResult = { success: boolean; error?: string; targetUnavailable?: boolean; timingMs?: Record<string, number> };

export interface NativeControlPorts {
  publish(context: NativeControlContext, snapshot: LiveStream): Promise<void>;
  record(context: NativeControlContext, projection: NativeControlProjection): Promise<void>;
  focusChromeTab(tabId: number, assertCurrent?: () => Promise<void>): Promise<NativeBrowserFocusResult>;
  focusAppWindow?(windowId: number, appId: string, assertCurrent?: () => Promise<void>): Promise<void>;
  /** Bring the exact browser app forward before the extension verifies window focus.
   *  macOS refuses self-activation by a background browser, so a remote thumbnail tap
   *  would otherwise leave the window unfocused. */
  activateApp?(appId: string): Promise<void>;
  /** Resolve only a unique OS window for the native app selector; never choose frontmost. */
  resolveAppCaptureWindow?(appId: string, capturedWindowName?: string): Promise<{ windowId: NativeWindowId; windowName: string } | null>;
  resolveAppIcon?(appId: string): Promise<string | null>;
  onError(error: unknown): void;
}
type SessionState = {
  targets: Map<string, CodexNativeTarget>;
  queue: Promise<void>;
  pending: number;
  completed: Set<string>;
};
const MAX_FRAME_BYTES = 10 * 1024 * 1024;

/** Event consumer, not an alternative browser executor. Native actions retain Codex's
 * approvals. Aglit receives the original result asynchronously, without a recapture. */
export class CodexNativeControlService {
  private readonly browser = new CodexBrowserExtensionService();
  private readonly cua = new CodexCuaService();
  private readonly sessions = new Map<string, SessionState>();
  private readonly ports: NativeControlPorts;
  constructor(ports: NativeControlPorts) { this.ports = ports; }

  private state(context: NativeControlContext): SessionState {
    // Context comes from the authenticated provider invocation, never MCP arguments.
    for (const id of [context.employeeId, context.sessionId]) {
      if (!id || id === '.' || id === '..' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
        throw new Error('Invalid native-control invocation scope.');
      }
    }
    if (!path.isAbsolute(context.sessionPath)) throw new Error('Missing native session path.');
    const key = `${context.employeeId}/${context.sessionId}`;
    let state = this.sessions.get(key);
    if (!state) {
      state = { targets: new Map(), queue: Promise.resolve(), pending: 0, completed: new Set() };
      // These are routing receipts, not ownership grants. Focus still requires current
      // registry authorization and a live exact target in the native transport.
      const bindingsPath = path.join(context.sessionPath, 'native-control', 'targets.json');
      if (fs.existsSync(bindingsPath)) {
        try {
          if (fs.statSync(bindingsPath).size > 128 * 1024) throw new Error('Oversized native bindings.');
          const bindings = JSON.parse(fs.readFileSync(bindingsPath, 'utf8'));
          if (Array.isArray(bindings)) for (const target of bindings.slice(0, 128)) {
            const receipt = nativeRecord(target);
            if (typeof receipt.key !== 'string' || typeof receipt.streamId !== 'string' ||
                typeof receipt.appId !== 'string' || typeof receipt.appName !== 'string' ||
                typeof receipt.windowName !== 'string' || typeof receipt.canFocus !== 'boolean' ||
                (process.platform === 'win32'
                  ? !receipt.appId.trim() || receipt.appId.length > 1024 || /[\x00-\x1f\x7f]/.test(receipt.appId)
                  : !/^[a-zA-Z0-9_.-]{1,180}$/.test(receipt.appId))) continue;
            const metadata = { ...receipt, key: receipt.key, streamId: receipt.streamId,
              appId: receipt.appId, appName: receipt.appName, windowName: receipt.windowName,
              canFocus: receipt.canFocus };
            const windowId = typeof receipt.windowId === 'string' ? parseNativeWindowId(receipt.windowId) : undefined;
            if (receipt.streamType === 'app' && receipt.tabId === undefined && windowId) {
              state.targets.set(receipt.key, { ...metadata, streamType: 'app', windowId, nativeWindowIdentity: true });
            } else if (receipt.streamType === 'browser' && typeof receipt.windowId === 'string' &&
                typeof receipt.tabId === 'string' && receipt.tabId && receipt.nativeWindowIdentity === undefined) {
              state.targets.set(receipt.key, { ...metadata, streamType: 'browser',
                windowId: receipt.windowId, tabId: receipt.tabId });
            }
          }
        } catch { /* A fresh native capture repairs missing or invalid routing receipts. */ }
      }
      this.sessions.set(key, state);
    }
    return state;
  }

  enqueue(context: NativeControlContext, item: NativeRecord): boolean {
    if (item.type !== 'mcp_tool_call' || item.server !== 'cua_repl' || item.tool !== 'js' ||
        (item.status !== 'completed' && item.status !== 'failed')) return false;
    const result = nativeRecord(item.result);
    const kind = nativeRecord(nativeRecord(result._meta)['codex/toolSurface']).kind;
    if (kind !== 'browserUse' && kind !== 'computerUse' && !nativeRecord(result._meta)['aglit/windowsNativeCapture'] &&
        !nativeRecord(result._meta)['aglit/openAutomationCapture']) return false;
    const id = nativeString(item.id);
    if (!id) return false;
    if (!context.invocationId || !/^[a-zA-Z0-9_-]+$/.test(context.invocationId)) {
      throw new Error('Native evidence requires a trusted provider turn identity.');
    }
    const executionId = `${context.invocationId}:${id}`;
    const state = this.state(context);
    if (state.completed.has(executionId)) return true;
    // Bound retention of image-heavy results. Overload is visible, never an execution retry.
    if (state.pending >= 32) {
      this.ports.onError(new Error('Native-control evidence queue is full.'));
      return true;
    }
    state.completed.add(executionId); state.pending++;
    if (state.completed.size > 2048) state.completed.delete(state.completed.values().next().value!);
    const capturedAt = Date.now();
    const invocationContext = { ...context };
    state.queue = state.queue.then(async () => { await this.project(invocationContext, state, item, capturedAt); })
      .catch(error => this.ports.onError(error)).finally(() => { state.pending--; });
    return true;
  }


  /** Attach an action preview only to a previously verified target in this chat.
   * This reuses its stream; it does not claim a fresh screenshot or infer a window. */
  describeRegistryTarget(context: NativeControlContext, target?: {
    appId: string; windowId?: string; tabId?: string;
  }): NativeRecord {
    if (!target || (!target.tabId && !parseNativeWindowId(target.windowId))) return {};
    const matches = [...this.state(context).targets.values()].filter(value =>
      value.key.startsWith('open-automation:') && value.appId === target.appId &&
      (target.tabId === undefined ? !value.tabId : value.tabId === target.tabId) &&
      (target.tabId ? value.streamType === 'browser' : value.windowId === target.windowId));
    if (matches.length !== 1) return {};
    const value = matches[0];
    return { streamId: value.streamId, appId: value.appId, windowId: value.windowId,
      tabId: value.tabId, previewKind: 'live_stream', focusSupported: value.canFocus,
      evidenceMode: 'previous-native-observation' };
  }

  async flush(context: NativeControlContext): Promise<void> {
    const state = this.sessions.get(`${context.employeeId}/${context.sessionId}`);
    if (!state) return;
    await state.queue;
    // Closed-tab/app-only invocations have no native focus bindings to retain.
    if (!state.pending && ![...state.targets.values()].some(target => target.tabId)) {
      this.sessions.delete(`${context.employeeId}/${context.sessionId}`);
    }
  }

  /** Registry executions already have an audit receipt; reuse projection without a second one. */
  async projectRegistryResult(
    context: NativeControlContext,
    item: NativeRecord,
    registeredTarget?: CodexNativeTarget
  ): Promise<NativeRecord> {
    const state = this.state(context);
    const capturedAt = Date.now();
    const operation = state.queue.then(() =>
      this.project({ ...context, nativeCaptureTransport: true }, state, item, capturedAt, false, registeredTarget));
    state.queue = operation.then(() => {}, () => {});
    const projection = await operation;
    return projection?.metadata ?? {};
  }

  async endRegistryStream(context: NativeControlContext, streamId: string): Promise<void> {
    const state = this.state(context);
    const target = [...state.targets.values()].find(target => target.streamId === streamId);
    if (target) await this.ports.publish(context, this.snapshot({ ...context, nativeCaptureTransport: true }, target, Date.now(), undefined, true, false));
  }

  /** A confirmed native close retires focus while retaining the stream's last frame. */
  async closeRegistryTarget(context: NativeControlContext, streamId: string): Promise<void> {
    const state = this.state(context);
    const operation = state.queue.then(async () => {
      const target = [...state.targets.values()].find(value => value.streamId === streamId);
      if (!target) return;
      await this.ports.publish(context, this.snapshot({ ...context, nativeCaptureTransport: true }, target, Date.now(), undefined, true));
      state.targets.delete(target.key);
      this.persistTargets(context, state);
    });
    state.queue = operation.then(() => {}, () => {});
    await operation;
  }

  private persistTargets(context: NativeControlContext, state: SessionState): void {
    const directory = path.join(context.sessionPath, 'native-control');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const bindingsPath = path.join(directory, 'targets.json');
    // Icons belong in snapshots, not the bounded routing receipt.
    const bindings = JSON.stringify([...state.targets.values()].slice(-128).map(({ appIcon, faviconUrl, ...target }) => target));
    if (!fs.existsSync(bindingsPath) || fs.readFileSync(bindingsPath, 'utf8') !== bindings) {
      fs.writeFileSync(`${bindingsPath}.tmp`, bindings, { mode: 0o600 });
      fs.renameSync(`${bindingsPath}.tmp`, bindingsPath);
    }
  }

  /** Routing bindings come from native observations, not caller ownership claims.
   * Callers must pass through registry authorization before reading them. */
  async listBrowserTargets(context: NativeControlContext): Promise<CodexNativeTarget[]> {
    const state = this.state(context);
    await state.queue;
    return [...state.targets.values()].filter(target => Boolean(target.tabId)).map(target => ({ ...target }));
  }

  /** Read-only routing check after the caller has authenticated its original chat. */
  async assertFocusStream(context: NativeControlContext, streamId: string, browserOnly = false): Promise<void> {
    const target=await this.focusTarget(context,streamId,browserOnly);
    const directory=path.join(context.sessionPath,'native-control'),file=path.join(directory,'targets.json');
    const parent=fs.lstatSync(directory);
    if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid?.()||
       (parent.mode&0o077)!==0||fs.realpathSync(directory)!==directory)throw Error('Protected native focus receipt required.');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    let bytes:Buffer;
    try{
      const before=fs.fstatSync(fd);
      if(!before.isFile()||before.uid!==parent.uid||before.nlink!==1||(before.mode&0o077)!==0||
         before.size<2||before.size>128*1024)throw Error('Protected native focus receipt required.');
      bytes=Buffer.alloc(before.size);
      for(let offset=0;offset<bytes.length;){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
        if(!count)throw Error('Native focus receipt changed.');offset+=count;}
      const after=fs.fstatSync(fd),current=fs.lstatSync(file);
      if(['dev','ino','size','mtimeMs','ctimeMs','mode','uid','nlink'].some(key=>
         before[key as keyof fs.Stats]!==after[key as keyof fs.Stats])||current.isSymbolicLink()||
         current.dev!==before.dev||current.ino!==before.ino)throw Error('Native focus receipt changed.');
    }finally{fs.closeSync(fd);}
    const targets:unknown=JSON.parse(bytes.toString('utf8'));
    if(!Array.isArray(targets)||targets.length>128)throw Error('Bounded native focus receipt required.');
    const matches=targets.filter(value=>value&&typeof value==='object'&&value.streamId===streamId);
    const routing=(value:CodexNativeTarget)=>JSON.stringify(Object.entries(value)
      .filter(([key,value])=>value!==undefined&&!['appIcon','faviconUrl'].includes(key)).sort(([a],[b])=>a.localeCompare(b)));
    if(matches.length!==1||matches[0].canFocus!==true||routing(matches[0])!==routing(target))
      throw Error('Original saved native focus target required.');
  }

  private async focusTarget(context: NativeControlContext, streamId: string, browserOnly: boolean): Promise<CodexNativeTarget> {
    const state = this.state(context);
    await state.queue;
    const matches = [...state.targets.values()].filter(target => target.streamId === streamId);
    if (matches.length !== 1) throw new Error('Native stream target is missing or ambiguous; capture it again.');
    const target = matches[0];
    if (!target.canFocus) throw new Error('Native stream has no verified focus adapter.');
    if (browserOnly && !target.tabId) throw new Error('Browser focus cannot target an app.');
    return target;
  }

  /** Saved bindings locate an exact live target; they never grant caller authority. */
  async focusStream(context: NativeControlContext, streamId: string,
    requested: { kind: 'browser' } | { kind: 'app'; windowId: NativeWindowId },
    focusTab?:(target:Readonly<NativeBrowserTarget>)=>Promise<NativeBrowserFocusResult>,
    assertCurrent?:()=>Promise<void>,
    focusApp?:(target:Readonly<NativeAppTarget>)=>Promise<void>): Promise<NativeRecord> {
    const startedAt = performance.now();
    let browserFocusTimingMs: Record<string, number> | undefined;
    const browserOnly = requested.kind === 'browser';
    const target=await this.focusTarget(context,streamId,browserOnly);
    if (requested.kind === 'app' &&
        (target.streamType !== 'app' || target.windowId !== requested.windowId)) {
      throw new Error('The saved stream does not match the requested native window ID.');
    }
    // Native focus emits audited observations that replace the presentation record.
    // Keep the original routing identity fixed without treating that refresh as a new target.
    const identity=(value:CodexNativeTarget)=>JSON.stringify(
      Object.fromEntries(Object.entries(value).filter(([key])=>
        !['appName','windowName','url','appIcon','faviconUrl'].includes(key))),
      (_key,item)=>item && typeof item==='object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([left],[right])=>left.localeCompare(right))) : item,
    );
    const originalIdentity=identity(target);
    const assertTargetCurrent=async()=>{
      await assertCurrent?.();
      if(identity(await this.focusTarget(context,streamId,browserOnly))!==originalIdentity)
        throw Error('Original native focus target changed.');
    };
    await assertTargetCurrent();
    if (target.streamType === 'browser') {
      if (target.key.startsWith('open-automation:') && !focusTab) throw new Error('Scoped open browser focus adapter required.');
      const activationStartedAt = performance.now();
      if (target.appId && this.ports.activateApp) await this.ports.activateApp(target.appId);
      const activationFinishedAt = performance.now();
      const result = focusTab?await focusTab(target):await this.ports.focusChromeTab(Number(target.tabId),assertTargetCurrent);
      const browserFinishedAt = performance.now();
      await assertTargetCurrent();
      if (!result.success) {
        if (result.targetUnavailable) await this.ports.publish(context, this.snapshot({ ...context, nativeCaptureTransport: true }, target, Date.now(), undefined, true));
        throw new Error(result.error ?? 'Native browser focus failed.');
      }
      browserFocusTimingMs = {
        ...result.timingMs,
        targetChecks: Math.round(activationStartedAt - startedAt + performance.now() - browserFinishedAt),
        activation: Math.round(activationFinishedAt - activationStartedAt),
        browser: Math.round(browserFinishedAt - activationFinishedAt),
      };
    } else if (focusApp || this.ports.focusAppWindow) {
      try {
        await assertTargetCurrent();
        if (focusApp) await focusApp(target);
        else await this.ports.focusAppWindow!(Number(target.windowId), target.appId, assertTargetCurrent);
        await assertTargetCurrent();
      }
      catch (error) {
        if ((error as { code?: string }).code === 'native_target_unavailable') {
          await this.ports.publish(context, this.snapshot({ ...context, nativeCaptureTransport: true }, target, Date.now(), undefined, true));
        }
        throw error;
      }
    } else throw new Error('Native stream has no exact supported focus target.');
    const publishStartedAt = performance.now();
    await this.ports.publish(context, this.snapshot({ ...context, nativeCaptureTransport: true }, target, Date.now()));
    const finishedAt = performance.now();
    return { success: true, streamId, appId: target.appId, windowId: target.windowId,
      appIcon: target.appIcon ?? nativeControlPresentationIcon(target.streamType === 'browser'), focusSupported:true,
      ...(browserFocusTimingMs && { browserFocusTimingMs: { ...browserFocusTimingMs,
        publish: Math.round(finishedAt - publishStartedAt), total: Math.round(finishedAt - startedAt) } }),
      ...(target.tabId ? { tabId: Number(target.tabId) } : {}) };
  }

  async saveDesktopScreenshot(context: NativeControlContext, bytes: Buffer) {
    const { width, height } = await sharp(bytes).metadata();
    if (!width || !height) throw new Error('Desktop screenshot dimensions missing');
    const data = bytes.toString('base64');
    const imageAssetUri = await this.saveImage(context, crypto.randomUUID(),
      { streamType: 'desktop', key: 'primary', streamId: 'primary' }, data, 'image/png');
    return { width, height, data, imageAssetUri };
  }

  private async saveImage(context: NativeControlContext, itemId: string,
    target: ObservedNativeTarget | { streamType: 'desktop'; key: 'primary'; streamId: 'primary' },
    data: string, mimeType: string): Promise<string> {
    if (!['image/png', 'image/jpeg'].includes(mimeType) || data.length > MAX_FRAME_BYTES * 1.4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
      throw new Error('Invalid or oversized native proof image.');
    }
    const bytes = Buffer.from(data, 'base64');
    const valid = mimeType === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
        bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217;
    if (!valid || bytes.length > MAX_FRAME_BYTES) throw new Error('Invalid native proof encoding.');
    // The managed native helper can return a valid JPEG containing only white
    // pixels while AX state succeeds. Encoding validity does not prove capture.
    // Keep the original result for diagnosis, but never publish it as app proof.
    if (target.streamType !== 'browser') {
      const stats = await sharp(bytes).stats();
      const channels = stats.channels.slice(0, 3);
      const white = channels.length === 3 && channels.every(channel => channel.min >= 254 && channel.stdev <= 0.25);
      const black = channels.length === 3 && channels.every(channel => channel.max <= 1 && channel.stdev <= 0.25);
      if (white || black) {
        throw new Error(`Native ${target.streamType} capture returned an entirely ${white ? 'white' : 'black'} image; no verified frame was published.`);
      }
    }
    const name = crypto.createHash('sha256').update(`${itemId}:${target.key}`).digest('hex');
    const relative = ['native-control', target.streamType, target.streamId,
      `${name}.${mimeType === 'image/png' ? 'png' : 'jpg'}`];
    const destination = path.join(context.sessionPath, ...relative);
    await fs.promises.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      await fs.promises.rename(temporary, destination);
    } finally { await fs.promises.rm(temporary, { force: true }); }
    return `/session-assets/${encodeURIComponent(context.employeeId)}/${encodeURIComponent(context.sessionId)}/` +
      relative.map(encodeURIComponent).join('/');
  }

  private snapshot(context: NativeControlContext, target: CodexNativeTarget,
    timestamp: number, proof?: string, ended = false, targetUnavailable = ended): LiveStream {
    return {
      employeeId: context.employeeId, sessionId: context.sessionId,
      streamId: target.streamId, appId: target.appId, appName: target.appName,
      appIcon: target.appIcon ?? nativeControlPresentationIcon(target.streamType === 'browser'),
      ...(context.nativeCaptureTransport ? { captureTransport: 'native-screenshot-frames' as const } : {}),
      windowId: target.windowId, windowName: target.windowName,
      type: target.streamType, tabId: target.tabId, tabName: target.tabId ? target.windowName : undefined,
      url: target.url, tabUrl: target.url, timestamp, updatedAt: timestamp,
      status: ended ? 'ended' : 'running',
      targetAvailability: targetUnavailable ? 'unavailable' : 'available',
      ...(proof ? { frames: [{ type: 'visual', path: proof, timestamp }] } : {}),
    };
  }

  private async project(context: NativeControlContext, state: SessionState,
    item: NativeRecord, timestamp: number, record = true,
    registeredTarget?: CodexNativeTarget): Promise<NativeControlProjection | undefined> {
    const started = performance.now();
    const result = nativeRecord(item.result); const meta = nativeRecord(result._meta);
    const windowsCapture = meta['aglit/windowsNativeCapture'] != null;
    const captured = windowsCapture ? this.cua.observe(result) :
      this.browser.observe(result, [...state.targets.values()], context.capturedTabId) ?? this.cua.observe(result);
    const firstTarget = registeredTarget && !state.targets.has(registeredTarget.key)
      ? registeredTarget
      : undefined;
    const observation: CodexNativeObservation | undefined =
      captured ?? (firstTarget ? { targets: [firstTarget] } : undefined);
    if (!observation) return;
    const executionId = `${context.invocationId}:${String(item.id)}`;
    const diagnostics = observation.diagnostic ? [observation.diagnostic] : [];
    const isError = item.status === 'failed' || Boolean(item.error || result.isError);
    let proof: string | undefined;
    const accepted = new Map<string, CodexNativeTarget>();
    const frameTarget = observation.frameTarget;
    if (!isError) {
      for (const observed of observation.targets) {
        let target: CodexNativeTarget;
        if (observed.streamType === 'browser' || observed.nativeWindowIdentity) {
          target = { ...observed };
        } else {
          // Open Computer Use supplies its own verified binding or a proof image only.
          // Only the original CUA adapter may resolve its unbound app selector here.
          const binding = !meta['aglit/openAutomationCapture']
            ? await this.ports.resolveAppCaptureWindow?.(observed.appId, context.capturedWindowName).catch(() => null)
            : null;
          if (!binding) {
            diagnostics.push('Native app proof has no unique OS window ID.');
            continue;
          }
          target = { ...observed, ...binding, nativeWindowIdentity: true,
            key: `cua:${observed.appId}:${binding.windowId}`,
            streamId: `codex-window-${binding.windowId}` };
        }
        const canonical = resolveCanonicalToolAppIcon(target.appId, null);
        target.appIcon = canonical ?? await this.ports.resolveAppIcon?.(target.appId).catch(() => null) ?? undefined;
        if (target.streamType === 'app') target.canFocus = Boolean(this.ports.focusAppWindow);
        state.targets.set(target.key, target);
        accepted.set(observed.key, target);
      }
      if (observation.image && frameTarget) {
        try { proof = await this.saveImage(context, executionId, accepted.get(frameTarget.key) ?? frameTarget,
          observation.image.data, observation.image.mimeType); }
        catch (error) { diagnostics.push(error instanceof Error ? error.message : 'Native proof write failed.'); }
      }
      for (const [observedKey, target] of accepted) {
        await this.ports.publish(context, this.snapshot(context, target, timestamp,
          observedKey === frameTarget?.key ? proof : undefined));
      }
      if (observation.openTargetKeys && observation.inventoryScope) {
        for (const target of [...state.targets.values()]) {
          if (!target.key.startsWith(`${observation.inventoryScope}:`) ||
              observation.openTargetKeys.includes(target.key)) continue;
          await this.ports.publish(context, this.snapshot(context, target, timestamp, undefined, true));
          state.targets.delete(target.key);
        }
      }
      this.persistTargets(context, state);
    }
    const openBackend = nativeRecord(meta['aglit/openAutomationCapture']).backend;
    const browser = openBackend === 'open-browser-use' || !windowsCapture && nativeRecord(meta['codex/toolSurface']).kind === 'browserUse';
    const target = frameTarget ? accepted.get(frameTarget.key) : accepted.values().next().value;
    const presentation = target ?? frameTarget;
    const title = nativeString(nativeRecord(item.arguments).title) ?? 'Native control action';
    const metadata = {
      provider: openBackend ?? 'codex', source: openBackend ? 'open_automation' : 'codex_native_control', previewKind: target ? 'live_stream' : 'screenshot',
      displayName: presentation?.appName && presentation.appName !== presentation.appId
        ? presentation.appName : presentation?.appId ? getDefaultAppName(presentation.appId) : browser ? 'Browser' : 'Desktop',
      actionLabel: title, toolReason: title,
      streamId: target?.streamId, appId: presentation?.appId, windowId: target?.windowId,
      windowName: presentation?.windowName,
      appIcon: target?.appIcon ?? nativeControlPresentationIcon(target ? target.streamType === 'browser' : browser),
      tabId: target?.tabId, url: target?.url, imageAssetUri: proof, screenshotPath: proof,
      nativeDurationMs: meta['codex/nodeReplExecutionDurationMs'],
      projectionDurationMs: Math.round(performance.now() - started),
      evidenceMode: context.nativeFrameStream ? 'native-continuous-frames' : 'native-result-snapshot',
      focusSupported: target?.canFocus ?? false,
      continuousNativeFramesSupported: Boolean(target),
      continuousVideoSupported: Boolean(!context.nativeCaptureTransport && target?.streamType === 'app'),
      ...(diagnostics.length ? { evidenceDiagnostics: diagnostics } : {}),
    };
    // Do not persist base64 images, native documentation, or executable JS in the preview.
    const projection: NativeControlProjection = {
      executionId, toolName: openBackend ? (browser ? 'p1_browser_use' : 'p1_computer_use') : (browser ? 'codex_native_browser' : 'codex_native_cua'),
      arguments: { action: 'execute', title, native_server: item.server, native_tool: item.tool,
        native_item_id: item.id,
        code_sha256: crypto.createHash('sha256').update(String(nativeRecord(item.arguments).code ?? '')).digest('hex') }, metadata,
      result: {
        content: [{ type: 'text', text: isError ? 'Native control action failed.' : title }],
        isError, _meta: metadata,
        structuredContent: { success: !isError, streamId: target?.streamId,
          imageAssetUri: proof, evidenceMode: metadata.evidenceMode,
          ...(diagnostics.length ? { evidenceDiagnostics: diagnostics } : {}) },
      },
    };
    if (record) await this.ports.record(context, projection);
    // Both live Codex MCP and approved Claude registry calls reach this point
    // only after original target/frame projection. No endpoint accepts receipts.
    await observeCustomerGuestNativeReadiness(context, projection, observation.image, Boolean(meta.nativeApprovalDenied)).catch(() => {});
    return projection;
  }
}
