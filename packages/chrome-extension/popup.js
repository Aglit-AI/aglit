const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const statusDescription = document.getElementById('statusDescription');
const statusBadge = document.getElementById('statusBadge');
const scriptsList = document.getElementById('scriptsList');
const scriptsEmpty = document.getElementById('scriptsEmpty');
const scriptsSubtitle = document.getElementById('scriptsSubtitle');
const scriptsHint = document.getElementById('scriptsHint');
const scriptsCreate = document.getElementById('scriptsCreate');
const scriptsToggleAdd = document.getElementById('scriptsToggleAdd');
const scriptsName = document.getElementById('scriptsName');
const scriptsMatches = document.getElementById('scriptsMatches');
const scriptsExclude = document.getElementById('scriptsExclude');
const scriptsRunAt = document.getElementById('scriptsRunAt');
const scriptsEnabled = document.getElementById('scriptsEnabled');
const scriptsObserve = document.getElementById('scriptsObserve');
const scriptsCode = document.getElementById('scriptsCode');
const scriptsAdd = document.getElementById('scriptsAdd');
const scriptsReset = document.getElementById('scriptsReset');
const scriptsAddStatus = document.getElementById('scriptsAddStatus');
const scriptsCreateTitle = document.getElementById('scriptsCreateTitle');
const scriptsPage = document.getElementById('scriptsPage');
const scriptsPrev = document.getElementById('scriptsPrev');
const scriptsNext = document.getElementById('scriptsNext');
const scriptsRefresh = document.getElementById('scriptsRefresh');

const SCRIPT_PAGE_SIZE = 5;
let scriptItems = [];
let currentPage = 1;
let editingScriptId = null;

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

function updateStatus(state, text, description) {
  // Remove all status classes
  statusIndicator.classList.remove('connected', 'disconnected', 'error');

  // Add the appropriate class
  if (state) {
    statusIndicator.classList.add(state);
  }

  if (statusBadge) {
    statusBadge.classList.remove('connected', 'disconnected', 'error', 'checking');
    statusBadge.classList.add(state || 'checking');
    statusBadge.textContent = text;
  }
  if (statusText) {
    statusText.textContent = 'Desktop app connection';
  }
  statusDescription.textContent = description;
}

function setScriptsEmptyVisible(visible) {
  if (!scriptsEmpty || !scriptsList) {
    return;
  }
  scriptsEmpty.style.display = visible ? 'block' : 'none';
  scriptsList.style.display = visible ? 'none' : 'flex';
}

function setScriptsHintVisible(visible) {
  if (!scriptsHint) {
    return;
  }
  scriptsHint.style.display = visible ? 'block' : 'none';
}

function setScriptsAddStatus(message, variant) {
  if (!scriptsAddStatus) {
    return;
  }
  scriptsAddStatus.classList.remove('success', 'error');
  if (variant) {
    scriptsAddStatus.classList.add(variant);
  }
  scriptsAddStatus.textContent = message || '';
}

function splitPatterns(value) {
  if (!value) {
    return [];
  }
  return value
    .split(/[\n,]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
}

function resetScriptForm() {
  editingScriptId = null;
  if (scriptsCreateTitle) scriptsCreateTitle.textContent = 'Add Script';
  if (scriptsAdd) scriptsAdd.textContent = 'Add Script';
  if (scriptsName) scriptsName.value = '';
  if (scriptsMatches) {
    scriptsMatches.value = '*://linkedin.com/*\n*://*.linkedin.com/*\n*://linked.com/*';
  }
  if (scriptsExclude) scriptsExclude.value = '';
  if (scriptsRunAt) scriptsRunAt.value = 'document_idle';
  if (scriptsEnabled) scriptsEnabled.checked = true;
  if (scriptsObserve) scriptsObserve.checked = true;
  if (scriptsCode) scriptsCode.value = '';
  setScriptsAddStatus('', null);
}

function setCreateVisible(visible) {
  if (!scriptsCreate) {
    return;
  }
  scriptsCreate.classList.toggle('is-visible', visible);
  if (scriptsToggleAdd) {
    scriptsToggleAdd.textContent = visible ? 'Hide' : 'Add Script';
  }
}

function setEditScript(script) {
  editingScriptId = script?.id || null;
  if (scriptsCreateTitle) {
    scriptsCreateTitle.textContent = editingScriptId ? 'Edit Script' : 'Add Script';
  }
  if (scriptsAdd) {
    scriptsAdd.textContent = editingScriptId ? 'Save Script' : 'Add Script';
  }
}

function populateScriptForm(script) {
  if (!script) {
    return;
  }
  setCreateVisible(true);
  setEditScript(script);
  if (scriptsName) scriptsName.value = script.name || '';
  if (scriptsMatches) {
    const matches = Array.isArray(script.matches) ? script.matches : [];
    scriptsMatches.value = matches.join('\n');
  }
  if (scriptsExclude) {
    const excludes = Array.isArray(script.excludeMatches) ? script.excludeMatches : [];
    scriptsExclude.value = excludes.join('\n');
  }
  if (scriptsRunAt) {
    scriptsRunAt.value = script.runAt === 'document_start' ? 'document_start' : 'document_idle';
  }
  if (scriptsEnabled) scriptsEnabled.checked = script.enabled !== false;
  if (scriptsObserve) scriptsObserve.checked = script.observeDom !== false;
  if (scriptsCode) scriptsCode.value = script.code || '';
  setScriptsAddStatus('', null);
}

function formatMatchSummary(script) {
  const matchCount = Array.isArray(script.matches) ? script.matches.length : 0;
  const excludeCount = Array.isArray(script.excludeMatches) ? script.excludeMatches.length : 0;
  const runAt = script.runAt === 'document_start' ? 'Document start' : 'Document idle';
  const base = `${runAt} | ${matchCount} match${matchCount === 1 ? '' : 'es'}`;
  if (excludeCount > 0) {
    return `${base} | ${excludeCount} exclude${excludeCount === 1 ? '' : 's'}`;
  }
  return base;
}

function formatScriptMetadata(script) {
  const createdAt = typeof script.createdAt === 'number' ? new Date(script.createdAt) : null;
  const createdLabel = createdAt ? createdAt.toLocaleString() : 'Unknown date';
  const agentLabel = script.createdByAgentId || 'unknown';
  const sessionLabel = script.createdBySessionId || 'unknown';
  return `Added ${createdLabel} | Agent ${agentLabel} | Session ${sessionLabel}`;
}

function renderScripts() {
  if (!scriptsList || !scriptsSubtitle || !scriptsPage || !scriptsPrev || !scriptsNext) {
    return;
  }

  const total = scriptItems.length;
  scriptsSubtitle.textContent =
    total === 0
      ? 'No scripts yet. Say "Hey Lucas, make this website capybara themed" (Requires the Aglit AI Desktop app and smart summons enabled)'
      : `${total} script${total === 1 ? '' : 's'}`;

  const totalPages = Math.max(1, Math.ceil(total / SCRIPT_PAGE_SIZE));
  currentPage = Math.min(Math.max(currentPage, 1), totalPages);

  scriptsPage.textContent = `${currentPage} / ${totalPages}`;
  scriptsPrev.disabled = currentPage <= 1;
  scriptsNext.disabled = currentPage >= totalPages;

  scriptsList.innerHTML = '';

  if (total === 0) {
    setScriptsEmptyVisible(true);
    return;
  }

  setScriptsEmptyVisible(false);

  const startIndex = (currentPage - 1) * SCRIPT_PAGE_SIZE;
  const pageItems = scriptItems.slice(startIndex, startIndex + SCRIPT_PAGE_SIZE);

  pageItems.forEach(script => {
    const item = document.createElement('div');
    item.className = 'script-item';

    const header = document.createElement('div');
    header.className = 'script-row';

    const name = document.createElement('div');
    name.className = 'script-name';
    name.textContent = script.name || 'Untitled Script';

    const actions = document.createElement('div');
    actions.className = 'script-actions';

    const toggle = document.createElement('button');
    toggle.className = `script-toggle${script.enabled ? '' : ' off'}`;
    toggle.textContent = script.enabled ? 'Enabled' : 'Disabled';
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      await toggleScript(script.id, !script.enabled);
      toggle.disabled = false;
    });

    const edit = document.createElement('button');
    edit.className = 'script-edit';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      populateScriptForm(script);
    });

    const remove = document.createElement('button');
    remove.className = 'script-delete';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      await deleteScript(script.id);
      remove.disabled = false;
    });

    actions.appendChild(toggle);
    actions.appendChild(edit);
    actions.appendChild(remove);

    header.appendChild(name);
    header.appendChild(actions);

    const meta = document.createElement('div');
    meta.className = 'script-meta';
    meta.textContent = formatMatchSummary(script);

    const secondary = document.createElement('div');
    secondary.className = 'script-meta-secondary';
    secondary.textContent = formatScriptMetadata(script);

    item.appendChild(header);
    item.appendChild(meta);
    item.appendChild(secondary);

    scriptsList.appendChild(item);
  });
}

async function loadScripts() {
  if (!scriptsSubtitle) {
    return;
  }
  scriptsSubtitle.textContent = 'Loading...';
  try {
    const response = await sendMessage({ type: 'listScripts' });
    if (!response?.ok) {
      scriptsSubtitle.textContent = 'Scripts unavailable';
      setScriptsEmptyVisible(true);
      setScriptsHintVisible(false);
      return;
    }

    const scripts = Array.isArray(response.scripts) ? response.scripts : [];

    scriptItems = scripts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    setScriptsHintVisible(response.userScriptsSupported === true && !response.userScriptsEnabled);
    renderScripts();
  } catch (error) {
    scriptsSubtitle.textContent = 'Scripts unavailable';
    setScriptsEmptyVisible(true);
    setScriptsHintVisible(false);
  }
}

async function toggleScript(scriptId, enabled) {
  try {
    const response = await sendMessage({ type: 'toggleScript', scriptId, enabled });
    if (response?.ok && response.script) {
      const index = scriptItems.findIndex(item => item.id === scriptId);
      if (index >= 0) {
        scriptItems[index] = response.script;
      }
    }
  } catch {
    // Ignore toggle errors for now.
  }
  renderScripts();
}

async function deleteScript(scriptId) {
  try {
    const response = await sendMessage({ type: 'deleteScript', scriptId });
    if (response?.ok) {
      scriptItems = scriptItems.filter(item => item.id !== scriptId);
      if (currentPage > 1 && scriptItems.length <= (currentPage - 1) * SCRIPT_PAGE_SIZE) {
        currentPage -= 1;
      }
    }
  } catch {
    // Ignore delete errors for now.
  }
  renderScripts();
}

async function handleAddScript() {
  if (!scriptsAdd) {
    return;
  }
  const name = scriptsName?.value?.trim() || '';
  const matches = splitPatterns(scriptsMatches?.value || '');
  const excludeMatches = splitPatterns(scriptsExclude?.value || '');
  const runAt = scriptsRunAt?.value === 'document_start' ? 'document_start' : 'document_idle';
  const enabled = scriptsEnabled?.checked !== false;
  const observeDom = scriptsObserve?.checked !== false;
  const code = scriptsCode?.value || '';

  if (!name) {
    setScriptsAddStatus('Name is required.', 'error');
    return;
  }
  if (!code.trim()) {
    setScriptsAddStatus('Code is required.', 'error');
    return;
  }
  if (matches.length === 0) {
    setScriptsAddStatus('At least one match pattern is required.', 'error');
    return;
  }

  scriptsAdd.disabled = true;
  if (scriptsReset) scriptsReset.disabled = true;
  setScriptsAddStatus(editingScriptId ? 'Saving script...' : 'Adding script...', null);

  try {
    const response = editingScriptId
      ? await sendMessage({
          type: 'updateScript',
          scriptId: editingScriptId,
          name,
          code,
          matches,
          excludeMatches,
          runAt,
          enabled,
          observeDom,
        })
      : await sendMessage({
          type: 'addScript',
          name,
          code,
          matches,
          excludeMatches,
          runAt,
          enabled,
          observeDom,
        });

    if (!response?.ok) {
      const fallback = editingScriptId ? 'Failed to update script.' : 'Failed to add script.';
      setScriptsAddStatus(response?.error || fallback, 'error');
      return;
    }

    resetScriptForm();
    setScriptsAddStatus(editingScriptId ? 'Script updated.' : 'Script added.', 'success');
    currentPage = 1;
    await loadScripts();
    setCreateVisible(false);
  } catch (error) {
    setScriptsAddStatus(error.message || 'Failed to add script.', 'error');
  } finally {
    scriptsAdd.disabled = false;
    if (scriptsReset) scriptsReset.disabled = false;
  }
}

async function checkConnection() {
  try {
    const response = await sendMessage({ type: 'status' });

    if (!response || !response.ok) {
      updateStatus('error', 'Error', response?.error || 'Failed to connect to background service');
      return;
    }

    // Check if native messaging is connected
    const nativeStatus = await sendMessage({ type: 'getNativeStatus' });

    if (nativeStatus && nativeStatus.ok && nativeStatus.connected) {
      updateStatus('connected', 'Connected', 'Desktop app can control this browser');
    } else {
      updateStatus(
        'disconnected',
        'Disconnected',
        'Extension loaded but desktop app not connected'
      );
    }
  } catch (error) {
    updateStatus('error', 'Error', error.message || 'Unable to communicate with extension');
  }
}

// Check connection on popup open
checkConnection();
loadScripts();
resetScriptForm();
setCreateVisible(false);

if (scriptsPrev) {
  scriptsPrev.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderScripts();
    }
  });
}

if (scriptsNext) {
  scriptsNext.addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil(scriptItems.length / SCRIPT_PAGE_SIZE));
    if (currentPage < totalPages) {
      currentPage += 1;
      renderScripts();
    }
  });
}

if (scriptsRefresh) {
  scriptsRefresh.addEventListener('click', () => {
    loadScripts();
  });
}

if (scriptsToggleAdd) {
  scriptsToggleAdd.addEventListener('click', () => {
    const visible = scriptsCreate?.classList.contains('is-visible') ?? false;
    setCreateVisible(!visible);
  });
}

if (scriptsAdd) {
  scriptsAdd.addEventListener('click', () => {
    handleAddScript();
  });
}

if (scriptsReset) {
  scriptsReset.addEventListener('click', () => {
    resetScriptForm();
  });
}

// Refresh status every 5 seconds
setInterval(checkConnection, 5000);
