const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const statusDescription = document.getElementById('statusDescription');
const statusBadge = document.getElementById('statusBadge');
const scriptsList = document.getElementById('scriptsList');
const scriptsEmpty = document.getElementById('scriptsEmpty');
const scriptsSubtitle = document.getElementById('scriptsSubtitle');
const scriptsPage = document.getElementById('scriptsPage');
const scriptsPrev = document.getElementById('scriptsPrev');
const scriptsNext = document.getElementById('scriptsNext');
const scriptsRefresh = document.getElementById('scriptsRefresh');

const SCRIPT_PAGE_SIZE = 5;
let scriptItems = [];
let currentPage = 1;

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

function renderScripts() {
  if (!scriptsList || !scriptsSubtitle || !scriptsPage || !scriptsPrev || !scriptsNext) {
    return;
  }

  const total = scriptItems.length;
  scriptsSubtitle.textContent =
    total === 0 ? 'No scripts yet' : `${total} script${total === 1 ? '' : 's'}`;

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

    const remove = document.createElement('button');
    remove.className = 'script-delete';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      await deleteScript(script.id);
      remove.disabled = false;
    });

    actions.appendChild(toggle);
    actions.appendChild(remove);

    header.appendChild(name);
    header.appendChild(actions);

    const meta = document.createElement('div');
    meta.className = 'script-meta';
    meta.textContent = formatMatchSummary(script);

    item.appendChild(header);
    item.appendChild(meta);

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
      return;
    }

    const scripts = Array.isArray(response.scripts) ? response.scripts : [];

    scriptItems = scripts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    renderScripts();
  } catch (error) {
    scriptsSubtitle.textContent = 'Scripts unavailable';
    setScriptsEmptyVisible(true);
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

// Refresh status every 5 seconds
setInterval(checkConnection, 5000);
