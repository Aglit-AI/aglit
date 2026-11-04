const { version: CODEX_CLIENT_VERSION } = require('./codex-release.json');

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

module.exports = { CODEX_CLIENT_VERSION, parseCodexAccountModels, readCodexModelCatalog };
