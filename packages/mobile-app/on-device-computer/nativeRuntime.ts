import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest, PrivateNativeRuntimeResponse } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { NativeSessionStore } from './sessionStore';

type Schema = Record<string, unknown>;
type RuntimeOptions = {
  sessions: NativeSessionStore;
  computer?: { state(): unknown; desktopState(): unknown };
  report?(event: { operationId: string; status: number; error?: string }): void;
  state(): { configured: boolean; assistant_name: string; model: string };
  validate(schema: Schema, input: unknown): void;
};
const operations = new Set(['getOnDeviceComputer', 'getOnDeviceComputerDesktop', 'listAgents', 'getAgent', 'getAgentChatConfig', 'initSession', 'getChat', 'providerStreamPublic', 'sessionEventsStream', 'listChats', 'activeChatsStream', 'stopChat']);
const streams = new Set(['providerStreamPublic', 'sessionEventsStream', 'activeChatsStream']);
const jsonHeaders = { 'content-type': 'application/json' };
const streamHeaders = { 'content-type': 'text/event-stream', 'cache-control': 'no-store' };

/** UTF-8 base64 without Node Buffer or browser-only globals. */
export function nativeRuntimeBase64(text: string) {
  const binary = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, byte: string) => String.fromCharCode(parseInt(byte, 16)));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < binary.length; i += 3) {
    const a = binary.charCodeAt(i), b = binary.charCodeAt(i + 1), c = binary.charCodeAt(i + 2);
    result += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (Number.isNaN(b) ? 0 : b >> 4)];
    result += Number.isNaN(b) ? '=' : alphabet[((b & 15) << 2) | (Number.isNaN(c) ? 0 : c >> 6)];
    result += Number.isNaN(c) ? '=' : alphabet[c & 63];
  }
  return result;
}
function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function bool(value: unknown, fallback: boolean) {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('Invalid boolean query');
}
function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid numeric query');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error('Numeric query is outside its limit');
  return number;
}
function response(status: number, body: unknown): PrivateNativeRuntimeResponse { return { status, headers: jsonHeaders, bodyBase64: nativeRuntimeBase64(JSON.stringify(body)) }; }

/** Mounted only by the trusted native app shell. This does not enroll a public device. */
export function createMobileNativeRuntime(options: RuntimeOptions): PrivateNativeRuntimeBridge & { invalidate(): void } {
  const { sessions } = options;
  let invalidated = false;
  const invalidationListeners = new Set<() => void>();
  const openStreams = new Set<() => void>();
  const agent = () => ({ id: sessions.agentId, name: options.state().assistant_name,
    shortDescription: 'Assistant on this phone',
    providerSettings: { chatProvider: 'codex', chatModel: options.state().model } });
  function admit(input: PrivateNativeRuntimeRequest) {
    if (invalidated || !options.state().configured) throw new Error('Mobile runtime is unavailable');
    if (!object(input) || input.version !== 1 || !operations.has(input.operationId) ||
        Object.keys(input).some(key => !['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) ||
        !object(input.pathParams) || !object(input.query)) throw new Error('Unsupported native runtime request');
    const route = RUNTIME_API_ROUTE_DEFS[input.operationId as keyof typeof RUNTIME_API_ROUTE_DEFS];
    if (Object.keys(input.pathParams).some(key => !(route.params as readonly string[]).includes(key)) ||
        route.params.some(key => typeof input.pathParams[key] !== 'string' || !input.pathParams[key]) ||
        Object.keys(input.query).some(key => !(route.queryParams as readonly string[]).includes(key)) ||
        Object.values(input.query).some(value => typeof value !== 'string' || value.length > 512)) throw new Error('Invalid native runtime selectors');
    if ((input.pathParams.agentId && input.pathParams.agentId !== sessions.agentId) ||
        (input.query.agentId && input.query.agentId !== sessions.agentId) ||
        (input.query.deviceId && input.query.deviceId !== sessions.deviceId) || input.query.remoteAuthUserEmail !== undefined) throw new Error('Foreign mobile runtime scope denied');
    if (input.operationId === 'getChat' && input.query.agentId !== sessions.agentId) throw new Error('The mobile chat agent is required');
    if (input.pathParams.sessionId) sessions.conversation(input.pathParams.sessionId);
    if ('requestBodySchema' in route) options.validate({ ...(route.requestBodySchema as Schema), additionalProperties: false }, input.body);
    else if (route.method !== 'GET') throw new Error('Generated input schema is unavailable');
    else if (input.body !== undefined) throw new Error('Unexpected native request body');
    if (object(input.body)) {
      const body = input.body;
      if ((body.agentId !== undefined && body.agentId !== sessions.agentId) || (body.model !== undefined && body.model !== options.state().model) ||
          (body.provider !== undefined && body.provider !== 'codex')) throw new Error('Foreign mobile provider scope denied');
      if (typeof body.sessionId === 'string') sessions.conversation(body.sessionId);
      if (body.forkSessionId !== undefined || body.context !== undefined || body.voiceMode === true || body.autoApproveTools === true ||
          (Array.isArray(body.attachments) && body.attachments.length)) throw new Error('This mobile operation is not supported yet');
    }
  }
  function prepareMessage(input: PrivateNativeRuntimeRequest) {
    const body = input.body as Record<string, unknown>;
    const sessionId = body.sessionId;
    if (typeof sessionId !== 'string') throw new Error('Initialize this mobile chat first');
    sessions.conversation(sessionId);
    // The original RuntimeAPI sends both aliases; reject disagreement, not equality.
    if (body.query !== undefined && body.message !== undefined && body.query !== body.message) throw new Error('Message aliases disagree');
    const message = typeof body.query === 'string' ? body.query : typeof body.message === 'string' ? body.message : '';
    if (!message.trim() || message.length > 16000) throw new Error('Invalid mobile chat message');
    const clientMessageId = body.queuedMessageId;
    if (clientMessageId !== undefined && (typeof clientMessageId !== 'string' || !clientMessageId.trim() || clientMessageId.length > 256)) throw new Error('Invalid client message identifier');
    const duplicate = typeof clientMessageId === 'string' && sessions.hasAcceptedMessage(sessionId, clientMessageId, message);
    if (!duplicate) sessions.assertCanRun(sessionId, message);
    return { sessionId, message, clientMessageId: clientMessageId as string | undefined, duplicate };
  }
  function getConversation(input: PrivateNativeRuntimeRequest) {
    const conversation = sessions.conversation(input.pathParams.sessionId);
    const query = input.query;
    const messageOffset = integer(query.messageOffset, 0, 0, 100000), messageLimit = integer(query.messageLimit, 100, 1, 500);
    const toolOffset = integer(query.toolExecutionOffset, 0, 0, 100000), toolLimit = integer(query.toolExecutionLimit, 100, 1, 500);
    bool(query.includeFullToolData, false);
    const messages = conversation.messages, tools = conversation.toolExecutions;
    const end = Math.max(0, messages.length - messageOffset), toolEnd = Math.max(0, tools.length - toolOffset);
    conversation.messages = bool(query.includeMessages, true) ? messages.slice(Math.max(0, end - messageLimit), end) : [];
    conversation.toolExecutions = bool(query.includeToolExecutions, true) ? tools.slice(Math.max(0, toolEnd - toolLimit), toolEnd) : [];
    Object.assign(conversation.sessionContext, {
      totalMessages: messages.length, loadedMessageCount: conversation.messages.length,
      hasOlderMessages: end > messageLimit, nextMessageOffset: messageOffset + conversation.messages.length,
      totalToolCalls: tools.length, loadedToolExecutionCount: conversation.toolExecutions.length,
      hasOlderToolExecutions: toolEnd > toolLimit, nextToolExecutionOffset: toolOffset + conversation.toolExecutions.length,
    });
    return conversation;
  }

  return {
    version: 1, kind: 'mobile',
    async getConnectionState() { return { version: 1, state: invalidated ? 'disconnected' : options.state().configured ? 'ready' : 'setup', deviceId: sessions.deviceId }; },
    onInvalidated(listener) { invalidationListeners.add(listener); return () => { invalidationListeners.delete(listener); }; },
    invalidate() {
      if (invalidated) return;
      invalidated = true;
      for (const close of [...openStreams]) close();
      for (const item of sessions.activeSummaries()) sessions.stop(item.sessionId!);
      for (const listener of invalidationListeners) listener();
      invalidationListeners.clear();
    },
    async request(input) {
      try {
        admit(input);
        if (input.operationId === 'providerStreamPublic') {
          const turn = prepareMessage(input);
          if (!turn.duplicate) {
            // JSON acknowledgement follows the durable user receipt. Provider work
            // continues through canonical session/global streams after this returns.
            await new Promise<void>((resolve, reject) => {
              void sessions.run(turn.sessionId, turn.message, turn.clientMessageId, resolve).catch(reject);
            });
          }
          return response(200, { success: true, sessionId: turn.sessionId, messageAcceptanceVersion: 1 });
        }
        if (streams.has(input.operationId)) return response(405, { error: 'Use openStream for this operation' });
        switch (input.operationId) {
          case 'getOnDeviceComputer':
            if (!options.computer) throw new Error('Native computer unavailable');
            return response(200, options.computer.state());
          case 'getOnDeviceComputerDesktop':
            if (!options.computer) throw new Error('Native desktop unavailable');
            return response(200, options.computer.desktopState());
          case 'listAgents': return response(200, { success: true, agents: [agent()] });
          case 'getAgent': return response(200, { success: true, agent: agent() });
          case 'getAgentChatConfig': return response(200, { success: true, agentId: sessions.agentId, chatConfig: { suggestedPrompts: [] } });
          case 'initSession': {
            const conversation = await sessions.create();
            return response(200, { success: true, sessionId: conversation.id, agentId: sessions.agentId, provider: 'codex', model: options.state().model, agentVersion: 1 });
          }
          case 'getChat': return response(200, { success: true, conversation: getConversation(input) });
          case 'listChats': {
            bool(input.query.includeHidden, false);
            const all = sessions.summaries(), offset = integer(input.query.offset, 0, 0, 100000), limit = integer(input.query.limit, 20, 1, 100);
            return response(200, { success: true, summaries: all.slice(offset, offset + limit), totalCount: all.length, hasMore: offset + limit < all.length });
          }
          case 'stopChat': sessions.stop(input.pathParams.sessionId); return response(200, { success: true });
          default: return response(404, { error: 'Unavailable mobile operation' });
        }
      } catch (error) {
        options.report?.({ operationId: input.operationId, status: 400, error: error instanceof Error ? error.message : 'Mobile request failed' });
        return response(400, { error: error instanceof Error ? error.message : 'Mobile request failed' });
      }
    },
    async openStream(input, listener) {
      admit(input);
      if (!streams.has(input.operationId)) throw new Error('Unavailable mobile stream');
      const body = input.body as Record<string, unknown> | undefined;
      const sessionId = input.operationId === 'providerStreamPublic' ? body?.sessionId : input.pathParams.sessionId;
      const turn = input.operationId === 'providerStreamPublic' ? prepareMessage(input) : undefined;
      let closed = false;
      const send = (value: unknown) => { if (!closed) listener({ type: 'data', bytesBase64: nativeRuntimeBase64(`data: ${JSON.stringify(value)}\n\n`) }); };
      const unsubscribe = sessions.subscribe(event => {
        if (input.operationId === 'activeChatsStream') {
          if (event.type === 'active_chats_changed') send({ type: 'sessions', sessions: sessions.activeSummaries() });
          else send({ type: 'session_event', sessionId: event.sessionId, agentId: sessions.agentId, event });
        } else if (event.sessionId === sessionId && event.type !== 'active_chats_changed') send(event);
      });
      const close = () => {
        if (closed) return;
        closed = true; unsubscribe(); openStreams.delete(close);
        if (turn && !turn.duplicate) sessions.stop(turn.sessionId);
      };
      const finish = () => { if (!closed) { listener({ type: 'end' }); close(); } };
      openStreams.add(close);
      listener({ type: 'open', status: 200, headers: streamHeaders });
      if (input.operationId === 'activeChatsStream') send({ type: 'sessions', sessions: sessions.activeSummaries() });
      if (turn) {
        if (turn.duplicate) { finish(); return close; }
        void sessions.run(turn.sessionId, turn.message, turn.clientMessageId).then(finish, () => {
          // The store publishes the actual provider_error/session_stop receipt before ending.
          finish();
        });
      }
      return close;
    },
  };
}
