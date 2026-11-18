'use strict';
// Original OS-user histories only. No credentials, CLI installation or source writes.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 512;
const UUID = /^[0-9a-f-]{36}$/i;

async function owned(target, directory = false) {
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) ||
      process.getuid && stat.uid !== process.getuid() || !directory && (stat.nlink !== 1 || stat.size > MAX_BYTES) ||
      await fs.realpath(target) !== target) throw Error('Original regular provider history required');
  return stat;
}
async function children(directory) {
  try {
    await owned(directory, true);
    const result = [];
    const handle = await fs.opendir(directory);
    try {
      for (let entry; (entry = await handle.read());) {
        if (result.length >= MAX_ENTRIES) break;
        if (!entry.isSymbolicLink()) result.push(entry);
      }
    } finally { await handle.close(); }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function snapshot(file) {
  const before = await owned(file);
  // Avoid incomplete active writes; a subsequent inventory will retry.
  if (Date.now() - before.mtimeMs < 5000) return null;
  const handle = await fs.open(file, require('node:fs').constants.O_RDONLY | (require('node:fs').constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw Error('Provider history changed');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw Error('Provider history changed');
    return { bytes, startedAt: before.birthtime.toISOString() };
  } finally { await handle.close(); }
}
function geminiToClaude(bytes, key) {
  const session = JSON.parse(bytes.toString('utf8'));
  if (!session || !Array.isArray(session.messages) || session.messages.length > 100000) throw Error('Unsupported Gemini transcript');
  const records = [];
  let parent = null;
  const startedAt = session.startTime || session.messages[0]?.timestamp;
  const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  if (!iso(startedAt)) throw Error('Gemini start timestamp required');
  const append = (role, content, timestamp, model) => {
    const id = hash(key + ':' + records.length);
    records.push({ type: role, uuid: id, parentUuid: parent, sessionId: key,
      timestamp: iso(timestamp) || iso(startedAt), message: { role, content, ...(model ? { model } : {}) } });
    parent = id;
  };
  for (const message of session.messages) {
    if (!['user', 'gemini', 'assistant', 'info', 'error', 'warning'].includes(message.type)) throw Error('Unsupported Gemini message kind');
    if (!['user', 'gemini', 'assistant'].includes(message.type)) continue;
    const content = message.content;
    // Reject unsupported attachments rather than silently losing context.
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string' && Object.keys(part).every(k => k === 'text')) return part.text;
      throw Error('Unsupported Gemini content part');
    }).join('\n') : null;
    if (text === null) throw Error('Unsupported Gemini content');
    const role = message.type === 'user' ? 'user' : 'assistant';
    const blocks = text ? [{ type: 'text', text }] : [];
    const calls = message.toolCalls ?? [];
    if (!Array.isArray(calls)) throw Error('Unsupported Gemini tools');
    for (const call of calls) {
      if (role !== 'assistant' || typeof call.id !== 'string' || typeof call.name !== 'string' ||
          !call.args || typeof call.args !== 'object' || Array.isArray(call.args) ||
          !['success', 'error', 'cancelled'].includes(call.status)) throw Error('Incomplete Gemini tool call');
      blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
    }
    if (blocks.length) append(role, blocks, message.timestamp, message.model);
    for (const call of calls) {
      if (call.result === undefined) throw Error('Gemini tool result required');
      append('user', [{ type: 'tool_result', tool_use_id: call.id,
        content: typeof call.result === 'string' ? call.result : JSON.stringify(call.result),
        is_error: call.status !== 'success' }], message.timestamp);
    }
  }
  if (!records.some(record => record.type === 'user')) throw Error('Empty Gemini conversation');
  return Buffer.from(records.map(record => JSON.stringify(record)).join('\n') + '\n');
}

/** Bounded, fixed-depth discovery. Call only after admitting the native installation owner. */
async function discoverExternalProviderHistory(userHome, { excludeKeys = new Set() } = {}) {
  await owned(userHome, true);
  const candidates = [], failures = [];
  const specs = [
    ['claude', '.claude/projects', 1, name => UUID.test(name.replace(/\.jsonl$/, '')) && name.endsWith('.jsonl')],
    ['gemini', '.gemini/tmp', 2, name => /^session-.*\.json$/.test(name)],
    ['grok', '.grok/sessions', 1, name => UUID.test(name)],
    ['pi', '.pi/agent/sessions', 1, name => name.endsWith('.jsonl')],
    ['omp', '.omp/agent/sessions', 1, name => name.endsWith('.jsonl')],
    ['qwen', '.qwen/projects', 2, name => name.endsWith('.jsonl')],
  ];
  let retainedBytes = 0;
  for (const [provider, relative, depth, accepts] of specs) {
    // A large Claude backlog must not prevent discovery of other installed providers.
    let budget = 340, providerCandidates = 0;
    const root = path.join(userHome, relative);
    try {
      // Validate every parent; realpath of a leaf alone misses symlinked ancestors.
      let parent = userHome;
      for (const part of relative.split('/')) { parent = path.join(parent, part); await owned(parent, true); }
      const visit = async (directory, level) => {
        for (const entry of await children(directory)) {
          if (--budget < 0 || providerCandidates >= 16) return;
          const file = path.join(directory, entry.name);
          if (level > 0 && entry.isDirectory()) {
            if (provider === 'gemini' && level === 1 && entry.name !== 'chats' ||
                provider === 'qwen' && level === 1 && entry.name !== 'chats') continue;
            await owned(file, true); await visit(file, level - 1);
          } else if (level === 0 && accepts(entry.name) && (provider === 'grok' ? entry.isDirectory() : entry.isFile())) {
            try {
              const key = hash(provider + ':' + file);
              if (excludeKeys.has(key)) continue;
              let files, startedAt;
              if (provider === 'grok') {
                await owned(file, true);
                const summary = await snapshot(path.join(file, 'summary.json'));
                const updates = await snapshot(path.join(file, 'updates.jsonl'));
                if (!summary || !updates) continue;
                const metadata = JSON.parse(summary.bytes.toString('utf8'));
                if (metadata.info?.id !== entry.name) throw Error('Grok identity mismatch');
                startedAt = metadata.created_at || summary.startedAt;
                files = { 'summary.json': summary.bytes, 'updates.jsonl': updates.bytes };
              } else {
                const source = await snapshot(file);
                if (!source) continue;
                startedAt = source.startedAt;
                files = { 'transcript.jsonl': provider === 'gemini' ? geminiToClaude(source.bytes, key) : source.bytes };
              }
              retainedBytes += Object.values(files).reduce((total, bytes) => total + bytes.length, 0);
              if (retainedBytes > 64 * 1024 * 1024) { budget = 0; return; }
              providerCandidates++;
              candidates.push({ key, provider, sourcePath: file, sourceFormat: provider === 'gemini' ? 'claude' : provider,
                startedAt, files });
            } catch { failures.push({ provider, reason: 'unsupported-or-changing-history' }); }
          }
        }
      };
      await visit(root, depth);
    } catch (error) { if (error.code !== 'ENOENT') failures.push({ provider, reason: 'unavailable-history' }); }
  }
  return { candidates, failures };
}
module.exports = { discoverExternalProviderHistory, geminiToClaude };
