const fs = require('fs');
const os = require('os');
const path = require('path');
// Shared example utilities for @aglit-ai/sdk
const { executeTool, createChat } = require('..');

const baseUrl =
  process.env.AGLIT_DESKTOP_BASE_URL ??
  `http://localhost:${process.env.SERVER_PORT ?? process.env.PORT ?? '49117'}`;

const agentId = process.env.AGLIT_AGENT_ID ?? 'root-agent';

function makeSessionId(name) {
  return `sdk-example-${name}-${Date.now().toString(36)}`;
}

async function enableAutoApproveTools(sessionId, agent = agentId, base = baseUrl) {
  // Best effort: write session-config on disk so the server picks up agent mode immediately
  const userDataRoots = [];
  if (process.env.AGLIT_USER_DATA_PATH) {
    const override = process.env.AGLIT_USER_DATA_PATH;
    userDataRoots.push(
      override.startsWith('~/') || override.startsWith('~')
        ? path.join(os.homedir(), override.replace(/^~\//, '').replace(/^~/, ''))
        : override
    );
  }
  // Use platform-standard paths (matches Electron's app.getPath('userData'))
  if (process.platform === 'darwin') {
    userDataRoots.push(path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)'));
    userDataRoots.push(path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    userDataRoots.push(path.join(appData, 'Aglit AI (Dev)'));
    userDataRoots.push(path.join(appData, 'Aglit AI'));
  } else {
    userDataRoots.push(path.join(os.homedir(), '.config', 'Aglit AI (Dev)'));
    userDataRoots.push(path.join(os.homedir(), '.config', 'Aglit AI'));
  }
  // Legacy paths for backward compatibility
  userDataRoots.push(path.join(os.homedir(), '.aglit-ai-dev'));
  userDataRoots.push(path.join(os.homedir(), '.aglit-ai'));

  for (const root of userDataRoots) {
    try {
      const sessionDir = path.join(root, 'agents', agent, 'sessions', sessionId);
      fs.mkdirSync(sessionDir, { recursive: true });
      const configPath = path.join(sessionDir, 'session-config.json');
      let existing = {};
      if (fs.existsSync(configPath)) {
        try {
          existing = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        } catch (err) {
          console.warn('[shared] failed to parse existing session-config', configPath, err);
        }
      }
      const now = new Date().toISOString();
      const updated = {
        ...existing,
        autoApproveTools: true,
        updatedAt: now,
        createdAt: existing.createdAt || now,
      };
      fs.writeFileSync(configPath, JSON.stringify(updated, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[shared] failed to write session-config', root, err);
    }
  }

  try {
    const url = `${base}/chats/${encodeURIComponent(sessionId)}/agent-mode?agentId=${encodeURIComponent(agent)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoApproveTools: true }),
    });

    if (!res.ok) {
      const text = await res.text();
      console.warn('[shared] auto-approve request failed', res.status, res.statusText, text);
    }
  } catch (err) {
    console.warn('[shared] auto-approve request error', err);
  }
}

function unwrapResult(toolResponse) {
  const result = toolResponse?.data?.result || null;
  if (!result) return null;

  // Newer tool responses carry structured metadata under `_meta`; surface key fields for examples.
  if (result._meta) return { ...result, ...result._meta };
  return result;
}

module.exports = {
  executeTool,
  createChat,
  baseUrl,
  agentId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
};
