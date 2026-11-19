'use strict';
const { CodexAdapter } = require('./codex-adapter.cjs');
const { visibleUserMessage, projectNativeUserMessage } = require('./prompt.cjs');
const { createCodexVoiceTranscript, codexVoiceMessage } = require('./codex-voice.cjs');

/** Scope is supplied by the admitted runtime, never by HTTP input or the saved pointer itself. */
function validateCodexHistoryBinding(binding, scope) {
  const keys = ['version', 'originalDeviceId', 'employeeId', 'accountNamespace', 'threadId', 'originalCodexHome', 'rolloutPath'];
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      Object.keys(binding).some(key => !keys.includes(key)) || binding.version !== 1)
    throw new Error('Invalid native history binding');
  for (const key of ['originalDeviceId', 'employeeId', 'accountNamespace', 'originalCodexHome']) {
    string(scope[key], key);
    if (binding[key] !== scope[key]) throw new Error('Native history binding belongs to another owner');
  }
  string(binding.threadId, 'thread ID');
  if (binding.rolloutPath !== undefined) string(binding.rolloutPath, 'rollout path');
  return Object.freeze({ ...binding });
}

const string = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing native history ${name}`);
  return value;
};
const page = options => {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['cursor', 'limit', 'archived'].includes(key)))
    throw new Error('Unknown native history page input');
  const { cursor, limit = 50, archived = false } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || typeof archived !== 'boolean' ||
      (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor.length > 8192)))
    throw new Error('Invalid native history page');
  return { limit, archived, ...(cursor ? { cursor } : {}) };
};
const date = seconds => {
  if (!Number.isFinite(seconds)) throw new Error('Invalid native history timestamp');
  return new Date(seconds * 1000).toISOString();
};

const CATALOGUE_PREVIEW_LIMIT = 400;
function cataloguePreview(preview) {
  if (preview.length <= CATALOGUE_PREVIEW_LIMIT) return preview;
  return preview.slice(0, CATALOGUE_PREVIEW_LIMIT - 1)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd() + '…';
}

/** Internal projection over an already authorized original-owner lease. No process or catalogue of its own. */
class CodexHistory {
  constructor(owner) {
    for (const key of ['originalDeviceId', 'employeeId', 'agentName', 'accountNamespace', 'originalCodexHome'])
      string(owner[key], key);
    if (typeof owner.assertCurrent !== 'function' || typeof owner.request !== 'function')
      throw new Error('An admitted native owner lease is required');
    this.owner = Object.freeze({ ...owner, assertCurrent: owner.assertCurrent.bind(owner), request: owner.request.bind(owner) });
    this.adapter = new CodexAdapter(async (method, params) => {
      await this.owner.assertCurrent();
      const response = await this.owner.request(method, params);
      await this.owner.assertCurrent();
      return response;
    });
  }

  summary(thread, archived) {
    const id = string(thread.id, 'thread ID');
    const rawPreview = typeof thread.preview === 'string' ? thread.preview : '';
    const visiblePreview = visibleUserMessage(rawPreview);
    // Native previews can be truncated inside a transport envelope. There is
    // no user text to recover from that fragment; don't expose it as a title.
    const projectedPreview = /^(ATTACHMENT CONTEXT:|Message context \(attribution; manager authority is scoped\):)/.test(visiblePreview)
      ? '' : visiblePreview;
    // Catalogue rows show a snippet. Keep native names and full detail reads.
    const preview = typeof archived === 'boolean' ? cataloguePreview(projectedPreview) : projectedPreview;
    return {
      id, employeeId: this.owner.employeeId, agentName: this.owner.agentName,
      title: typeof thread.name === 'string' && thread.name.trim() ? thread.name : preview,
      preview,
      startTime: date(thread.createdAt), lastActivity: date(thread.updatedAt),
      messageCount: 0, toolExecutionCount: 0, hasErrors: false,
      status: thread.status?.type === 'active' ? 'active' : 'completed',
      ...(typeof archived === 'boolean' ? { archived } : {}),
      sessionContext: { deviceId: this.owner.originalDeviceId },
    };
  }

  async #listThreads(input, searchTerm) {
    if (searchTerm !== undefined && (typeof searchTerm !== 'string' || !searchTerm.trim() || searchTerm.length > 1024))
      throw new Error('Invalid native history search');
    const response = await this.adapter.listThreads({ ...input, sortKey: 'updated_at', sortDirection: 'desc',
      ...(searchTerm !== undefined ? { searchTerm: searchTerm.trim() } : {}),
      sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'subAgent', 'subAgentReview', 'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther', 'unknown'] });
    if (!Array.isArray(response?.data)) throw new Error('Invalid native thread page');
    return response;
  }

  async list(options = {}) {
    const { searchTerm, ...pagination } = options;
    const input = page(pagination);
    const response = await this.#listThreads(input, searchTerm);
    return {
      success: true, summaries: response.data.map(thread => this.summary(thread, input.archived)),
      nextCursor: response.nextCursor ?? null, hasMore: Boolean(response.nextCursor),
    };
  }

  /** Filter under the admitted owner's policy before consuming visible offsets.
   * Storage pointers, authorization and aggregate read budgets belong to adapters. */
  async listAdmitted(options) {
    const { count, admit, onPage, searchTerm, cursor: initialCursor } = options;
    if (!Number.isSafeInteger(count) || count < 1 || typeof admit !== 'function' || typeof onPage !== 'function')
      throw new Error('Invalid admitted native history page');
    const summaries = [], cursors = new Set(initialCursor ? [initialCursor] : []);
    let cursor = initialCursor;
    let encounteredRejectedRow = false;
    while (true) {
      // Once a row is rejected, an almost-full result can scan one stale row
      // per request. Read ahead in a bounded page while admitting the same order.
      const remaining = count - summaries.length;
      const limit = Math.min(50, Math.max(remaining, encounteredRejectedRow ? 16 : 0));
      const input = page({ limit, cursor });
      const response = await this.#listThreads(input, searchTerm);
      await onPage(response.data.length);
      for (const [index, thread] of response.data.entries()) {
        const summary = this.summary(thread, input.archived);
        if (await admit(summary, thread.path)) {
          summaries.push(summary);
          if (summaries.length === count)
            return { summaries, exhausted: !response.nextCursor && index === response.data.length - 1 };
        } else {
          encounteredRejectedRow = true;
        }
      }
      if (!response.nextCursor) return { summaries, exhausted: true };
      if (cursors.has(response.nextCursor)) throw new Error('Invalid native history cursor');
      cursor = response.nextCursor; cursors.add(cursor);
    }
  }

  async read(threadId, options = {}, deliveryMessages = []) {
    string(threadId, 'thread ID');
    const input = page(options);
    const seen = new Set(input.cursor ? [input.cursor] : []);
    // Native cursors page over all events. Give a message read a bounded chance
    // to get past consecutive pages of tool calls and reasoning.
    let result;
    for (let scanned = 0; scanned < 8; scanned++) {
      result = await this.#readPage(threadId, input, deliveryMessages);
      const next = result.nextCursor;
      if (next && seen.has(next)) throw new Error('Native message history cursor did not advance');
      if (result.conversation.messages.length || !next) return result;
      seen.add(next);
      input.cursor = next;
    }
    return result;
  }

  async #readPage(threadId, input, deliveryMessages) {
    let { thread } = await this.adapter.readThread(threadId);
    let items;
    let nativeTimeline = false;
    try {
      items = await this.adapter.listTimeline(threadId, { limit: input.limit,
        ...(input.cursor ? { cursor: input.cursor } : {}) });
      nativeTimeline = true;
    } catch (error) {
      // Only a native unsupported-method reply admits the older text-only API.
      // Authorization, history and transport failures must remain visible.
      if (error?.code !== -32601) throw error;
    }
    if (!nativeTimeline && (!thread.historyMode || thread.historyMode === 'legacy')) {
      // Legacy native rollouts do not implement items/list. The native reader is
      // still authoritative; never relabel the writer or fabricate item pages.
      if (input.cursor) throw new Error('Native legacy history does not support item cursors');
      ({ thread } = await this.adapter.readThread(threadId, { includeTurns: true }));
      items = { data: (thread.turns ?? []).flatMap(turn =>
        (turn.items ?? []).map(item => ({ item, turnId: turn.id }))), nextCursor: null };
    } else if (!nativeTimeline) {
      items = await this.adapter.listItems(threadId, {
        limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}), sortDirection: 'desc',
      });
    }
    if (!nativeTimeline && thread.historyMode && thread.historyMode !== 'legacy' && Array.isArray(items?.data)) items.data.reverse();
    if (!Array.isArray(items?.data)) throw new Error('Invalid native item page');
    if (nativeTimeline) items.data.sort((a, b) => a.position - b.position);
    const messages = [];
    let speechTimestamp = date(thread.createdAt);
    const transcribe = createCodexVoiceTranscript(threadId, 'history', async transcript => {
      messages.push(codexVoiceMessage(threadId, transcript, speechTimestamp));
    });
    for (const entry of items.data) {
      const item = entry?.item;
      // Native input RPC answers are display-only delivery receipts, rather
      // than userMessage items. Join them at their exact original native item,
      // before skipping tool-only pages. Never use timestamps or prose to match.
      for (const saved of deliveryMessages) {
        const metadata = saved?.metadata;
        if (metadata?.source !== 'native_user_input' || metadata.nativeThreadId !== threadId ||
            !entry.turnId || metadata.nativeTurnId !== entry.turnId || !item?.id ||
            metadata.nativeUserInputItemId !== item.id ||
            !['user', 'assistant'].includes(saved.role)) continue;
        const kind = saved.role === 'user' ? 'answer' : 'question';
        const id = `native-input:${threadId}:${entry.turnId}:${item.id}:${kind}`;
        if ((saved.id ?? metadata.messageId) !== id || messages.some(message => message.id === id)) continue;
        messages.push({ ...saved, id });
      }
      if (nativeTimeline && entry.type === 'realtime') {
        speechTimestamp = typeof item?.startedAtMs === 'number' ? new Date(item.startedAtMs).toISOString() : date(thread.createdAt);
        await transcribe({ method: 'thread/realtime/item/completed', params: { threadId, item } });
        continue;
      }
      if (item?.type !== 'userMessage' && item?.type !== 'agentMessage') continue;
      const id = string(item.id, 'item ID');
      const content = item.type === 'agentMessage' ? item.text :
        (item.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
      if (typeof content !== 'string') throw new Error('Invalid native message');
      const projected = item.type === 'userMessage' ? projectNativeUserMessage(content) : { content };
      messages.push({ id, role: item.type === 'userMessage' ? 'user' : 'assistant',
        content: projected.content,
        timestamp: typeof (entry.startedAtMs ?? item.startedAtMs) === 'number'
          ? new Date(entry.startedAtMs ?? item.startedAtMs).toISOString() : date(thread.createdAt),
        finalized: true, messageType: 'message',
        ...(item.clientId ? { clientMessageId: item.clientId } : {}),
        metadata: { nativeThreadId: threadId, nativeTurnId: entry.turnId, nativeItemId: id,
          ...(projected.sender ? { nativeSender: projected.sender } : {}) },
      });
    }
    return { conversation: { ...this.summary(thread), messages },
      nextCursor: items.nextCursor ?? null, hasMore: Boolean(items.nextCursor),
      // Server-private pointer. HTTP adapters must return conversation/page only.
      binding: { version: 1, originalDeviceId: this.owner.originalDeviceId,
        employeeId: this.owner.employeeId, accountNamespace: this.owner.accountNamespace,
        threadId, originalCodexHome: this.owner.originalCodexHome,
        ...(typeof thread.path === 'string' ? { rolloutPath: thread.path } : {}) },
    };
  }
}
module.exports = { CodexHistory, validateCodexHistoryBinding };
