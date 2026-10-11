import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { LiveStream } from '@aglit-ai/types';
import {
  CodexBrowserExtensionService, nativeRecord, nativeString,
  type CodexNativeTarget, type NativeRecord,
} from '../core/browser/codex-browser-extension-service';
import { CodexCuaService } from '../core/desktop/codex-cua-service';

export interface NativeControlContext {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  /** Provider turn identity: Codex CLI item IDs are reused across invocations. */
  invocationId?: string;
  /** Registry-owned continuous native frames do not require an OS capture window. */
  nativeFrameStream?: boolean;
}
export interface NativeControlProjection {
  executionId: string;
  toolName: 'codex_native_browser' | 'codex_native_cua';
  arguments: NativeRecord;
  result: NativeRecord;
  metadata: NativeRecord;
}
export interface NativeControlPorts {
  publish(context: NativeControlContext, snapshot: LiveStream): Promise<void>;
  record(context: NativeControlContext, projection: NativeControlProjection): Promise<void>;
  focusChromeTab(tabId: number): Promise<{ success: boolean; error?: string }>;
  /** Resolve only a unique OS window for the native app selector; never choose frontmost. */
  resolveAppCaptureWindow?(appId: string): Promise<{ windowId: string; windowName: string } | null>;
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
  private readonly owners = new Map<string, string>();
  private readonly ports: NativeControlPorts;
  constructor(ports: NativeControlPorts) { this.ports = ports; }

  private state(context: NativeControlContext): SessionState {
    // Context comes from the authenticated provider invocation, never MCP arguments.
    for (const id of [context.agentId, context.sessionId]) {
      if (!id || id === '.' || id === '..' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
        throw new Error('Invalid native-control invocation scope.');
      }
    }
    if (!path.isAbsolute(context.sessionPath)) throw new Error('Missing native session path.');
    const key = `${context.agentId}/${context.sessionId}`;
    let state = this.sessions.get(key);
    if (!state) {
      state = { targets: new Map(), queue: Promise.resolve(), pending: 0, completed: new Set() };
      this.sessions.set(key, state);
    }
    return state;
  }

  enqueue(context: NativeControlContext, item: NativeRecord): boolean {
    if (item.type !== 'mcp_tool_call' || item.server !== 'cua_repl' || item.tool !== 'js' ||
        (item.status !== 'completed' && item.status !== 'failed')) return false;
    const result = nativeRecord(item.result);
    const kind = nativeRecord(nativeRecord(result._meta)['codex/toolSurface']).kind;
    if (kind !== 'browserUse' && kind !== 'computerUse') return false;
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

  async flush(context: NativeControlContext): Promise<void> {
    const state = this.sessions.get(`${context.agentId}/${context.sessionId}`);
    if (!state) return;
    await state.queue;
    // Closed-tab/app-only invocations have no native focus bindings to retain.
    if (!state.pending && ![...state.targets.values()].some(target => target.tabId)) {
      this.sessions.delete(`${context.agentId}/${context.sessionId}`);
    }
  }

  /** Registry executions already have an audit receipt; reuse projection without a second one. */
  async projectRegistryResult(context: NativeControlContext, item: NativeRecord): Promise<NativeRecord> {
    const state = this.state(context);
    await state.queue;
    const projection = await this.project(context, state, item, Date.now(), false);
    return projection?.metadata ?? {};
  }

  async endRegistryStream(context: NativeControlContext, streamId: string): Promise<void> {
    const state = this.state(context);
    const target = [...state.targets.values()].find(target => target.streamId === streamId);
    if (target) await this.ports.publish(context, this.snapshot(context, target, Date.now(), undefined, true));
  }

  /** Aglit's existing authenticated browser tool calls this only for an exact observed tab. */
  async focusOwnedTab(context: NativeControlContext, tabId: string): Promise<NativeRecord | null> {
    const state = this.sessions.get(`${context.agentId}/${context.sessionId}`);
    if (state) await state.queue;
    const matches = [...(state?.targets.values() ?? [])].filter(t => t.tabId === tabId);
    if (matches.length === 0) {
      const owner = `${context.agentId}/${context.sessionId}`;
      if ([...this.owners.entries()].some(([key, targetOwner]) =>
          key.endsWith(`:${tabId}`) && targetOwner !== owner)) {
        throw new Error('Native browser tab belongs to another invocation.');
      }
      return null;
    }
    if (matches.length !== 1 || !matches[0].canFocus) {
      throw new Error('Native tab has no unambiguous supported focus transport.');
    }
    const target = matches[0];
    if (this.owners.get(target.key) !== `${context.agentId}/${context.sessionId}`) {
      throw new Error('Native browser tab belongs to another invocation.');
    }
    const focused = await this.ports.focusChromeTab(Number(tabId));
    if (!focused.success) throw new Error(focused.error ?? 'Native tab focus failed.');
    return { success: true, tabId: Number(tabId), streamId: target.streamId,
      appId: target.appId, title: target.windowName, url: target.url };
  }

  private async saveImage(context: NativeControlContext, itemId: string,
    target: CodexNativeTarget, data: string, mimeType: string): Promise<string> {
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
    return `/session-assets/${encodeURIComponent(context.agentId)}/${encodeURIComponent(context.sessionId)}/` +
      relative.map(encodeURIComponent).join('/');
  }

  private snapshot(context: NativeControlContext, target: CodexNativeTarget,
    timestamp: number, proof?: string, ended = false): LiveStream {
    return {
      agentId: context.agentId, sessionId: context.sessionId,
      streamId: target.streamId, appId: target.appId, appName: target.appName,
      windowId: target.windowId, windowName: target.windowName,
      type: target.streamType, tabId: target.tabId, tabName: target.tabId ? target.windowName : undefined,
      url: target.url, tabUrl: target.url, timestamp, updatedAt: timestamp,
      // Snapshot-only apps must not launch a viewer that guesses another app window.
      status: ended || (!context.nativeFrameStream && target.streamType === 'app' && !/^[1-9]\d*$/.test(target.windowId))
        ? 'ended' : 'running',
      ...(proof ? { frames: [{ type: 'visual', path: proof, timestamp }] } : {}),
    };
  }

  private async project(context: NativeControlContext, state: SessionState,
    item: NativeRecord, timestamp: number, record = true): Promise<NativeControlProjection | undefined> {
    const started = performance.now();
    const result = nativeRecord(item.result); const meta = nativeRecord(result._meta);
    const observation = this.browser.observe(result, [...state.targets.values()]) ?? this.cua.observe(result);
    if (!observation) return;
    const executionId = `${context.invocationId}:${String(item.id)}`;
    const owner = `${context.agentId}/${context.sessionId}`;
    const diagnostics = observation.diagnostic ? [observation.diagnostic] : [];
    const isError = item.status === 'failed' || Boolean(item.error || result.isError);
    let proof: string | undefined;
    const accepted = new Set<string>();
    if (!isError) {
      for (const target of observation.targets) {
        if (!context.nativeFrameStream && !target.tabId && this.ports.resolveAppCaptureWindow) {
          try {
            const binding = await this.ports.resolveAppCaptureWindow(target.appId);
            if (binding && /^[1-9]\d*$/.test(binding.windowId) &&
                Number.isSafeInteger(Number(binding.windowId))) {
              target.windowId = binding.windowId;
              target.windowName = binding.windowName;
            } else {
              diagnostics.push('Native app has no unique OS window; continuous video is unavailable.');
            }
          } catch {
            diagnostics.push('Native app window lookup failed; continuous video is unavailable.');
          }
        }
        const priorOwner = this.owners.get(target.key);
        // App selectors can be shared across chats; browser tabs cannot.
        if (target.tabId && priorOwner && priorOwner !== owner) {
          diagnostics.push('Native result attempted to adopt another session’s tab.');
          continue;
        }
        if (target.tabId) this.owners.set(target.key, owner);
        state.targets.set(target.key, target);
        accepted.add(target.key);
      }
      const target = observation.frameTarget;
      if (observation.image && target && accepted.has(target.key)) {
        try { proof = await this.saveImage(context, executionId, target,
          observation.image.data, observation.image.mimeType); }
        catch (error) { diagnostics.push(error instanceof Error ? error.message : 'Native proof write failed.'); }
      }
      for (const target of observation.targets) {
        if (!accepted.has(target.key)) continue;
        await this.ports.publish(context, this.snapshot(context, target, timestamp,
          target.key === observation.frameTarget?.key ? proof : undefined));
      }
      if (observation.openTargetKeys && observation.inventoryScope) {
        for (const target of [...state.targets.values()]) {
          if (!target.key.startsWith(`${observation.inventoryScope}:`) ||
              observation.openTargetKeys.includes(target.key)) continue;
          await this.ports.publish(context, this.snapshot(context, target, timestamp, undefined, true));
          state.targets.delete(target.key); this.owners.delete(target.key);
        }
      }
    }
    const browser = nativeRecord(meta['codex/toolSurface']).kind === 'browserUse';
    const target = observation.frameTarget && accepted.has(observation.frameTarget.key)
      ? observation.frameTarget : observation.targets.find(t => accepted.has(t.key));
    const title = nativeString(nativeRecord(item.arguments).title) ?? 'Native control action';
    const metadata = {
      provider: 'codex', source: 'codex_native_control',
      displayName: browser ? 'Browser' : 'Desktop', actionLabel: title, toolReason: title,
      streamId: target?.streamId, appId: target?.appId, windowId: target?.windowId,
      tabId: target?.tabId, url: target?.url, imageAssetUri: proof, screenshotPath: proof,
      nativeDurationMs: meta['codex/nodeReplExecutionDurationMs'],
      projectionDurationMs: Math.round(performance.now() - started),
      evidenceMode: context.nativeFrameStream ? 'native-continuous-frames' : 'native-result-snapshot',
      focusSupported: target?.canFocus ?? false,
      continuousNativeFramesSupported: Boolean(target),
      continuousVideoSupported: Boolean(target && !target.tabId && /^[1-9]\d*$/.test(target.windowId)),
      ...(diagnostics.length ? { evidenceDiagnostics: diagnostics } : {}),
    };
    // Do not persist base64 images, native documentation, or executable JS in the preview.
    const projection: NativeControlProjection = {
      executionId, toolName: browser ? 'codex_native_browser' : 'codex_native_cua',
      arguments: { title, native_server: item.server, native_tool: item.tool,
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
    return projection;
  }
}
