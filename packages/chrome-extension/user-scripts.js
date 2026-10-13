'use strict';

// Only our extension options page may manage scripts. User scripts have no
// extension messaging or native-host access, even when they modify a page.
const SCRIPT_STORE = 'aglitUserScriptsV1';
const SCRIPT_PREFIX = 'aglit-user-';
const SCRIPT_FIELDS = ['id', 'name', 'code', 'matches', 'runAt', 'enabled'];
const SCRIPT_LIMIT = 50;
let scriptQueue = Promise.resolve();
const scriptRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const scriptKeys = (v, names) => Object.keys(v).every(k => names.includes(k));

function validateScript(v) {
  if (!scriptRecord(v) || !scriptKeys(v, SCRIPT_FIELDS) ||
      typeof v.id !== 'string' || !/^aglit-user-[a-f0-9-]{36}$/.test(v.id) ||
      typeof v.name !== 'string' || !v.name.trim() || v.name.length > 120 ||
      typeof v.code !== 'string' || !v.code.trim() || new TextEncoder().encode(v.code).length > 65536 ||
      typeof v.enabled !== 'boolean' ||
      !['document_start', 'document_end', 'document_idle'].includes(v.runAt) ||
      !Array.isArray(v.matches) || !v.matches.length || v.matches.length > 20 ||
      !v.matches.every(p => typeof p === 'string' && p.length <= 2048 &&
        /^(https?|\*):\/\/(\*|(?:\*\.)?[a-zA-Z0-9.-]+)\/[^\s]*$/.test(p))) {
    throw new Error('Supply a name, JavaScript, and valid HTTP/HTTPS website match patterns.');
  }
  return { ...v, name: v.name.trim(), matches: [...new Set(v.matches)] };
}

async function savedScripts() {
  const value = (await chrome.storage.local.get(SCRIPT_STORE))[SCRIPT_STORE] || [];
  if (!Array.isArray(value) || value.length > SCRIPT_LIMIT) throw new Error('Saved script collection is invalid.');
  const scripts = value.map(validateScript);
  if (new Set(scripts.map(s => s.id)).size !== scripts.length) throw new Error('Saved script IDs are duplicated.');
  return scripts;
}

async function scriptApi() {
  try {
    const api = chrome.userScripts;
    if (!api) throw new Error();
    await api.getScripts();
    await api.configureWorld({ messaging: false });
    return api;
  } catch {
    throw new Error('Enable Allow User Scripts in this extension’s Chrome details, then reload this page. Chrome 136–137 uses Developer mode.');
  }
}

async function applyScripts(scripts) {
  const api = await scriptApi();
  // This minimal replacement owns the extension's userscript registry. Remove
  // legacy registrations too; never silently resume retired automation scripts.
  const existing = await api.getScripts();
  const enabled = [];
  for (const script of scripts.filter(s => s.enabled)) {
    if (!await chrome.permissions.contains({ origins: script.matches })) {
      throw new Error(`Website access is missing for ${script.name}. Edit and save it to grant access.`);
    }
    enabled.push({ id: script.id, matches: script.matches, runAt: script.runAt,
      world: 'USER_SCRIPT', allFrames: false, js: [{ code: script.code }] });
  }
  const desired = new Set(enabled.map(s => s.id));
  const existingIds = new Set(existing.map(s => s.id));
  const updates = enabled.filter(s => existingIds.has(s.id));
  const additions = enabled.filter(s => !existingIds.has(s.id));
  if (updates.length) await api.update(updates);
  if (additions.length) await api.register(additions);
  const removed = existing.filter(s => !desired.has(s.id)).map(s => s.id);
  if (removed.length) await api.unregister({ ids: removed });
}

async function scriptCommand(message) {
  if (!scriptRecord(message) || !scriptKeys(message, ['action', 'script', 'id']) ||
      !['scripts:list', 'scripts:save', 'scripts:delete'].includes(message.action) ||
      (message.action === 'scripts:list' && Object.keys(message).length !== 1) ||
      (message.action === 'scripts:save' && (!Object.hasOwn(message, 'script') || Object.hasOwn(message, 'id'))) ||
      (message.action === 'scripts:delete' && (!Object.hasOwn(message, 'id') || Object.hasOwn(message, 'script')))) {
    throw new Error('Invalid script manager command.');
  }
  const script = message.action === 'scripts:save' ? validateScript(message.script) : null;
  if (message.action === 'scripts:delete' &&
      (typeof message.id !== 'string' || !/^aglit-user-[a-f0-9-]{36}$/.test(message.id))) throw new Error('Invalid script ID.');
  const previous = await savedScripts();
  if (message.action === 'scripts:list') {
    try { await applyScripts(previous); return { scripts: previous, ready: true }; }
    catch (error) { return { scripts: previous, ready: false, error: error.message }; }
  }
  const next = previous.filter(s => s.id !== (script?.id || message.id));
  if (script) next.push(script);
  if (next.length > SCRIPT_LIMIT) throw new Error('You can save up to 50 scripts.');
  try {
    await applyScripts(next);
    await chrome.storage.local.set({ [SCRIPT_STORE]: next });
  } catch (error) {
    await applyScripts(previous).catch(() => undefined);
    throw error;
  }
  return { scripts: next, ready: true };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('scripts.html') ||
      !scriptRecord(message) || typeof message.action !== 'string' || !message.action.startsWith('scripts:')) return false;
  scriptQueue = scriptQueue.then(() => scriptCommand(message));
  scriptQueue.then(result => respond({ success: true, ...result }),
    error => respond({ success: false, error: error.message }));
  scriptQueue = scriptQueue.catch(() => undefined);
  return true;
});
chrome.runtime.onInstalled.addListener(() => {
  scriptQueue = scriptQueue.then(async () => applyScripts(await savedScripts())).catch(() => undefined);
});
chrome.permissions.onRemoved.addListener(() => {
  scriptQueue = scriptQueue.then(async () => {
    const api = await scriptApi();
    const scripts = await savedScripts();
    for (const script of scripts) {
      if (!await chrome.permissions.contains({ origins: script.matches })) await api.unregister({ ids: [script.id] });
    }
  }).catch(() => undefined);
});
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

