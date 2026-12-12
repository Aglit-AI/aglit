// Catalog compatibility is independent of the signed native memory harness.
// Keep explicit native callers on their own version. The account picker uses
// the catalog schema that includes 6.3 Astra for eligible accounts.
const CODEX_CLIENT_VERSION = '0.177.1';

/** ChatGPT account catalogs, not API-key discovery. Provider visibility is authoritative. */
function parseCodexAccountModels(data, source = 'app-server') {
  const entries = source === 'backend' ? data?.models : data?.data;
  if (!Array.isArray(entries) || entries.length > 512) throw Error('Invalid account model catalog');
  const seen = new Set();
  return entries.filter(entry => source === 'backend' ? entry?.visibility === 'list' : entry && !entry.hidden)
    .map(entry => {
      const id = source === 'backend' ? entry.slug : entry.model;
      const name = source === 'backend' ? entry.display_name : entry.displayName;
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id) || seen.has(id))
        throw Error('Invalid account model catalog');
      seen.add(id);
      return { id, name: typeof name === 'string' && name.trim() && name.length <= 200 ? name : id,
        priority: source === 'backend' && typeof entry.priority === 'number' && Number.isFinite(entry.priority)
          ? entry.priority : Number.MAX_SAFE_INTEGER };
    }).sort((a, b) => a.priority - b.priority).map(({ id, name }) => ({ id, name }));
}

/** Transport/account lifetime belongs to the native caller; no cross-account cache. */
async function readCodexModelCatalog(request) {
  const entries = [], cursors = new Set();
  let cursor;
  do {
    const page = await request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(page?.data) || entries.length + page.data.length > 512) throw Error('Invalid account model catalog');
    entries.push(...page.data);
    cursor = page.nextCursor;
    if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) throw Error('Invalid account model cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return parseCodexAccountModels({ data: entries });
}


/** Native account capability only: fixed upstream, bounded response, original owner checks.
 * Preserve provider metadata instead of manufacturing Codex capability defaults. */
async function readCodexBackendModelCatalog(options) {
  const { accessToken, accountId, signal, assertOwner } = options;
  const version = options.clientVersion ?? CODEX_CLIENT_VERSION;
  if (typeof accessToken !== 'string' || !accessToken || accessToken.length > 65536 ||
      /[\x00-\x1f\x7f]/.test(accessToken) ||
      accountId != null && (typeof accountId !== 'string' || !accountId || accountId.length > 256 ||
        /[\x00-\x1f\x7f]/.test(accountId)) ||
      typeof version !== 'string' || !/^[A-Za-z0-9.+_-]{1,80}$/.test(version) ||
      typeof assertOwner !== 'function' || !signal) throw Error('Native account catalog unavailable');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  await assertOwner(); lifetime.throwIfAborted();
  const response = await fetch('https://chatgpt.com/backend-api/codex/models?client_version=' +
    encodeURIComponent(version), { redirect: 'error', signal: lifetime,
      headers: { authorization: 'Bearer ' + accessToken,
        ...(accountId ? { 'ChatGPT-Account-ID': accountId } : {}) } });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw Object.assign(Error('Native account catalog unavailable'), { httpStatus: response.status });
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error('Native account catalog unavailable');
  const chunks = []; let bytes = 0;
  let data;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 1048576) throw Error('Native account catalog unavailable');
      chunks.push(Buffer.from(next.value));
    }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    parseCodexAccountModels(data, 'backend');
  } finally { await reader.cancel().catch(() => undefined); }
  await assertOwner(); lifetime.throwIfAborted();
  return data;
}

module.exports = { CODEX_CLIENT_VERSION, parseCodexAccountModels, readCodexModelCatalog, readCodexBackendModelCatalog };
