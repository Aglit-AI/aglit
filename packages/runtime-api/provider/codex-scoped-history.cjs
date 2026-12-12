'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Codex uses the extended DOS spelling for existing local Windows rollout files.
// Extended paths can also name devices, streams and names with different Win32
// semantics. Only translate an ordinary drive-absolute path component by component.
function ordinaryWindowsPath(value) {
  const drive = /^[a-z]:\\/i.test(value);
  if (!drive && !/^\\\\[^\\]+\\[^\\]+\\/.test(value)) return false;
  return value.slice(drive ? 3 : 2).split('\\').every(part =>
    part && !/[. ]$|[\/:*?"<>|\x00-\x1f]/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function normalizeNativeRolloutPath(value) {
  if (process.platform !== 'win32' || typeof value !== 'string') return value;
  const dos = value.startsWith('\\\\?\\') ? value.slice(4) : value;
  if (!/^[a-z]:\\/i.test(dos) || !ordinaryWindowsPath(dos)) return value;
  return dos[0].toUpperCase() + dos.slice(1);
}

function originalWindowsRollout(home, rollout) {
  if (process.platform !== 'win32' || typeof rollout !== 'string' || !path.isAbsolute(rollout)) return;
  const file = normalizeNativeRolloutPath(rollout);
  const root = normalizeNativeRolloutPath(home);
  if (!ordinaryWindowsPath(file) || !ordinaryWindowsPath(root) || path.normalize(file) !== file) return;
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return;
  try {
    let current = root;
    for (const part of relative.split(path.sep).slice(0, -1)) {
      current = path.join(current, part);
      if (!fs.lstatSync(current).isDirectory()) return;
    }
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return;
    // Windows may display an ancestor with different casing. Its real path must
    // still have the exact admitted parent, including on case-sensitive NTFS.
    const realRoot = fs.realpathSync.native(root);
    const realFile = fs.realpathSync.native(file);
    if (!realFile.startsWith(realRoot + path.sep) ||
        path.relative(realRoot, realFile).toLowerCase() !== relative.toLowerCase()) return;
    return path.join(root, path.relative(realRoot, realFile));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) return;
    throw error;
  }
}

function ownsRollout(home, rollout) {
  if (process.platform === 'win32') return Boolean(originalWindowsRollout(home, rollout));
  return typeof rollout === 'string' && path.isAbsolute(rollout) && path.resolve(rollout).startsWith(path.resolve(home) + path.sep);
}

function sameNativeRollout(home, left, right) {
  const a = normalizeNativeRolloutPath(left), b = normalizeNativeRolloutPath(right);
  if (a === b) return true;
  if (process.platform !== 'win32' || typeof a !== 'string' || typeof b !== 'string' ||
      a.toLowerCase() !== b.toLowerCase()) return false;
  const original = originalWindowsRollout(home, a);
  return Boolean(original && original === originalWindowsRollout(home, b));
}

/** A shared native index is discovery, never authority to read another chat. */
function scopedCodexHistoryRequest(request, home) {
  const owns = thread => ownsRollout(home, thread?.path);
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
        data.push(...result.data.filter(thread => owns(thread) &&
          thread.source?.subAgent?.other !== 'guardian' && thread.source?.subagent?.other !== 'guardian'));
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
module.exports = { scopedCodexHistoryRequest, normalizeNativeRolloutPath, originalWindowsRollout, sameNativeRollout, ownsRollout };
