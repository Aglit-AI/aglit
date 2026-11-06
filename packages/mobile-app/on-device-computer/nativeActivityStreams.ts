import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { LiveStream, FileFrame, TerminalFrame } from '@aglit-ai/types';
import type { PrivateNativeRuntimeRequest } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { NativeSessionEvent } from './sessionStore';
import { resolveWorkspacePath } from './workspace';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fileActions = new Set(['files_read', 'files_write', 'files_edit', 'files_delete']);
export function nativeActivityIdentity(action: string, path?: string) {
  if (action === 'terminal_execute') return { streamId: 'mini-terminal', appId: 'terminal', appName: 'Terminal', windowId: 'terminal', windowName: 'Terminal' };
  if (!fileActions.has(action) || typeof path !== 'string') return null;
  let filePath: string;
  try { filePath = resolveWorkspacePath(path); }
  catch { return null; } // Invalid tool inputs must still reach the ordinary tool error receipt.
  // Both harness receipt metadata and activity streams use this identity. Keep
  // different files separate, and aliases for one virtual path together. Encode
  // UTF-16 code units directly, without Node Buffer or a TextEncoder polyfill.
  const pathBytes = new Uint8Array(filePath.length * 2);
  for (let index = 0; index < filePath.length; index++) {
    const code = filePath.charCodeAt(index);
    pathBytes[index * 2] = code >>> 8; pathBytes[index * 2 + 1] = code & 255;
  }
  const streamId = `mini-files:${bytesToHex(sha256(pathBytes))}`;
  return { streamId, appId: 'file', appName: 'Files', windowId: filePath, windowName: filePath.split('/').pop() || 'Files' };
}

/** Canonical activity from real tool receipts, isolated by owned chat. No shell or filesystem action is executed here. */
export function createNativeActivityStreams(options: {
  employeeId: string; deviceId: string; uuid(): string; encode(text: string): string;
  assertSession(id: string): void; getFile(path: string): string;
  validate(schema: Record<string, unknown>, value: unknown): void;
  publish(sessionId: string, stream: LiveStream): void;
}) {
  const streams = new Map<string, Map<string, LiveStream>>();
  const transcripts = new Map<string, string>();
  const before = new Map<string, string>();
  const assets = new Map<string, { sessionId: string; text: string }>();
  const restored = new Set<string>();
  let clock = 0, alive = true;
  const timestamp = () => clock = Math.max(Date.now(), clock + 1);
  const bounded = (text: string) => text.slice(0, 32768);
  function file(path: string) { try { return options.getFile(path); } catch { return undefined; } }
  function snapshots(sessionId: string) { return Object.fromEntries(streams.get(sessionId) ?? []); }
  function receive(event: NativeSessionEvent, historical = false) {
    if (!alive || !['tool_start', 'tool_complete', 'tool_error'].includes(event.type) || !object(event.data)) return;
    const tool = event.data, args = tool.arguments;
    if (tool.toolName !== 'mini_computer.local_tool' || !object(args) || typeof args.action !== 'string') return;
    const identity = nativeActivityIdentity(args.action, typeof args.path === 'string' ? args.path : undefined);
    if (!identity || typeof tool.id !== 'string') return;
    options.assertSession(event.sessionId);
    if (!streams.has(event.sessionId) && streams.size >= 64) return;
    const session = streams.get(event.sessionId) ?? new Map<string, LiveStream>(); streams.set(event.sessionId, session);
    const previous = session.get(identity.streamId), now = historical ? new Date(tool.timestamp as string).getTime() || timestamp() : timestamp(), pending = `${event.sessionId}:${tool.id}`;
    const last = previous?.frames?.at(-1);
    const frames = identity.appId === 'file' && last?.type === 'file' && last.metadata?.filePath !== args.path ? [] : [...previous?.frames ?? []];
    const result = object(tool.result) ? tool.result : {};
    // Text is opaque file/terminal data; only the native envelope reports failure.
    const receipt = result;
    const failed = event.type === 'tool_error' || event.type === 'tool_complete' &&
      (tool.isError === true || receipt.success === false || receipt.isError === true || Boolean(receipt.error) || typeof receipt.exitCode === 'number' && receipt.exitCode !== 0);
    const completed = event.type === 'tool_complete' && !failed;
    let media = previous?.media;
    if (args.action === 'terminal_execute') {
      let text = transcripts.get(event.sessionId) ?? '';
      if (event.type === 'tool_start' && typeof args.command === 'string') text += `\n$ ${args.command}\n`;
      if (completed && typeof result.text === 'string') text += `${result.text}\n`;
      if (failed) text += `${typeof receipt.error === 'string' ? receipt.error : typeof result.text === 'string' ? result.text : 'Tool failed'}\n`;
      text = text.slice(-48000); transcripts.set(event.sessionId, text);
      const id = `${options.uuid()}.txt`;
      assets.set(id, { sessionId: event.sessionId, text });
      while (assets.size > 32) assets.delete(assets.keys().next().value!);
      const path = `/session-assets/sessions/${event.sessionId}/live-streams/mobile-activity/${id}?employeeId=${encodeURIComponent(options.employeeId)}&deviceId=${encodeURIComponent(options.deviceId)}`;
      const frame: TerminalFrame = { type: 'terminal', path, format: 'plain', timestamp: now }; frames.push(frame);
      media = { kind: 'text', text, format: 'plain', metadata: { terminalSnapshot: text, terminalSequence: now } };
    } else if (typeof args.path === 'string') {
      if (event.type === 'tool_start') {
        const value = historical ? (last?.type === 'file' ? last.after : undefined) : file(args.path);
        if (value !== undefined && value.length <= 32768 && before.size < 128) before.set(pending, value);
      } else {
        const prior = before.get(pending); before.delete(pending);
        if (completed) {
          let excerpt = historical && last?.type === 'file' && (last.metadata?.truncated === true || last.metadata?.excerpt === true);
          let beforeValue = prior;
          let value = args.action === 'files_delete' ? '' : args.action === 'files_read' && typeof result.text === 'string' ? result.text : args.action === 'files_write' && typeof args.content === 'string' ? args.content : historical ? undefined : file(args.path);
          if ((historical || value === undefined) && args.action === 'files_edit' && typeof args.old_text === 'string' && typeof args.new_text === 'string') {
            if (prior !== undefined && prior.includes(args.old_text) && prior.indexOf(args.old_text, prior.indexOf(args.old_text) + 1) < 0) value = prior.replace(args.old_text, () => args.new_text as string);
            else { beforeValue = args.old_text; value = args.new_text; excerpt = true; }
          }
          if (value !== undefined) {
            const frame: FileFrame = { type: 'file', operation: args.action === 'files_read' ? 'read' : args.action === 'files_delete' ? 'delete' : 'update',
              summary: `${args.action.replace(/_/g, ' ')} ${args.path}${excerpt ? ' (changed excerpt)' : value.length > 32768 ? ' (preview truncated)' : ''}`,
              ...(beforeValue !== undefined ? { before: beforeValue } : {}), after: bounded(value), timestamp: now,
              metadata: { filePath: args.path, truncated: value.length > 32768, ...(excerpt ? { excerpt: true } : {}) } }; frames.push(frame);
          }
        }
      }
    }
    const stream: LiveStream = { ...identity, sessionId: event.sessionId, employeeId: options.employeeId,
      timestamp: now, createdAt: previous?.createdAt ?? now, updatedAt: now, type: identity.appId,
      status: failed ? 'error' : completed ? 'ended' : 'running', frames: frames.slice(-8), ...(media ? { media } : {}) };
    if (identity.appId === 'file' && typeof args.path === 'string') stream.windowName = args.path.split('/').pop() || args.path;
    session.set(identity.streamId, stream); if (!historical) options.publish(event.sessionId, stream);
  }
  function restore(sessionId: string, tools: Array<{ id: string; timestamp: unknown; result?: unknown; metadata?: Record<string, unknown>; isError?: boolean; toolExecutionContext?: { status?: string } }>) {
    if (!alive || restored.has(sessionId) || restored.size >= 64) return;
    options.assertSession(sessionId);
    restored.add(sessionId);
    // Rebuild previews from audited receipts, never today's workspace contents.
    // Older edit-only histories retain an explicitly labelled changed excerpt.
    for (const tool of [...tools].sort((a, b) => new Date(a.timestamp as string).getTime() - new Date(b.timestamp as string).getTime()).slice(-256)) {
      if (tool.metadata?.isExecuting === true || tool.result == null || ['pending', 'executing'].includes(tool.toolExecutionContext?.status ?? '') || ['pending', 'pending_approval', 'executing'].includes(String(tool.metadata?.status ?? ''))) continue;
      const time = new Date(tool.timestamp as string);
      if (!Number.isFinite(time.getTime())) continue;
      const event = { sessionId, timestamp: time.toISOString(), data: tool };
      receive({ ...event, type: 'tool_start' }, true);
      receive({ ...event, type: tool.isError ? 'tool_error' : 'tool_complete' }, true);
    }
  }
  function readAsset(input: PrivateNativeRuntimeRequest) {
    if (input.operationId !== 'readSessionAsset' || !object(input.body) || typeof input.body.reference !== 'string' ||
        !input.body.reference.includes('/live-streams/mobile-activity/')) return null;
    try {
      if (!alive || input.version !== 1 || Object.keys(input).some(key => !['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) ||
          !object(input.pathParams) || Object.keys(input.pathParams).length || !object(input.query) ||
          Object.keys(input.query).some(key => key !== 'deviceId') || (input.query.deviceId !== undefined && input.query.deviceId !== options.deviceId)) throw new Error('Invalid native activity request');
      options.validate({ ...RUNTIME_API_ROUTE_DEFS.readSessionAsset.requestBodySchema!, additionalProperties: false }, input.body);
      const asset = parseSessionAssetReference(input.body.reference), routing = new URLSearchParams(input.body.reference.split('?')[1] ?? '');
      if (!asset.reference.startsWith('/session-assets/sessions/') || input.body.reference.includes('#') || asset.assetPath.length !== 3 ||
          asset.assetPath[0] !== 'live-streams' || asset.assetPath[1] !== 'mobile-activity' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$/i.test(asset.assetPath[2]) ||
          [...routing.keys()].some(key => !['employeeId', 'deviceId'].includes(key) || routing.getAll(key).length !== 1) ||
          routing.get('employeeId') !== options.employeeId || routing.get('deviceId') !== options.deviceId ||
          (input.body.employeeId !== undefined && input.body.employeeId !== options.employeeId) ||
          (input.body.sessionId !== undefined && input.body.sessionId !== asset.sessionId)) throw new Error('Foreign native activity asset');
      options.assertSession(asset.sessionId);
      const assetValue = assets.get(asset.assetPath[2]);
      if (!assetValue || assetValue.sessionId !== asset.sessionId) return { status: 404, body: { error: 'Native activity frame expired or unavailable' } };
      return { status: 200, body: null, bodyBase64: options.encode(assetValue.text), headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' } };
    } catch (error) { return { status: 400, body: { error: error instanceof Error ? error.message : 'Invalid activity asset' } }; }
  }
  return { receive, restore, snapshots, readAsset, invalidate() { alive = false; streams.clear(); transcripts.clear(); before.clear(); assets.clear(); restored.clear(); } };
}
