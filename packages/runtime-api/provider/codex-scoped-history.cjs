'use strict';
const path = require('node:path');

/** A shared native index is discovery, never authority to read another chat. */
function scopedCodexHistoryRequest(request, home) {
  const owns = thread => typeof thread?.path === 'string' && path.isAbsolute(thread.path) &&
    path.resolve(thread.path).startsWith(path.resolve(home) + path.sep);
  function logRejectedRead(method, phase, threadId, thread) {
    const reason = !thread ? 'missing-thread' : thread.id !== threadId ? 'unexpected-thread-id' :
      typeof thread.path !== 'string' || !thread.path ? 'missing-path' :
      !path.isAbsolute(thread.path) ? 'relative-path' : 'outside-home';
    console.error('[Codex] Native history read rejected', {
      method, phase, reason, threadId, returnedThreadId: thread?.id, expectedHome: home, rolloutPath: thread?.path,
    });
  }
  return async (method, params) => {
    if (method === 'thread/list') {
      const limit = params.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid native history limit');
      const data = [], cursors = new Set();
      let cursor = params.cursor, scanned = 0, result;
      do {
        result = await request(method, { ...params, limit: limit - data.length, ...(cursor ? { cursor } : {}) });
        if (!Array.isArray(result?.data)) throw Error('Invalid native history page');
        scanned += result.data.length;
        if (scanned > 2000) throw Error('Native history scope exceeds its read budget');
        data.push(...result.data.filter(owns));
        cursor = result.nextCursor;
        if (cursor && cursors.has(cursor)) throw Error('Invalid native history cursor');
        if (cursor) cursors.add(cursor);
      } while (cursor && data.length < limit);
      return { ...result, data };
    }
    if (!['thread/read', 'thread/turns/list', 'thread/items/list', 'thread/timeline/list'].includes(method))
      throw Error('Native history lease is readonly');
    const metadata = await request('thread/read', { threadId: params.threadId, includeTurns: false });
    if (metadata?.thread?.id !== params.threadId || !owns(metadata.thread)) {
      logRejectedRead(method, 'metadata', params.threadId, metadata?.thread);
      throw Error('Native history belongs to another home');
    }
    if (method === 'thread/read' && params.includeTurns !== true) return metadata;
    const result = await request(method, params);
    if (method === 'thread/read' && (result?.thread?.id !== params.threadId || !owns(result.thread))) {
      logRejectedRead(method, 'content', params.threadId, result?.thread);
      throw Error('Native history owner changed');
    }
    return result;
  };
}
module.exports = { scopedCodexHistoryRequest };
