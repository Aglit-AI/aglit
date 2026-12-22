#!/usr/bin/env node
/**
 * Open a chat session in the desktop app (voice/text) via the Electron bridge server.
 *
 * This avoids relying on macOS URL scheme registration (which can be flaky in local dev).
 *
 * Usage:
 *   node scripts/open-chat-session.js --employeeId root-agent --sessionId <uuid> --mode text
 *   node scripts/open-chat-session.js --deepLink "aglit-ai-dev://chats/<uuid>?mode=text&employeeId=root-agent"
 *
 * Optional:
 *   --bridgePort 49221
 *   --host 127.0.0.1
 *   --sdkConfig <userData>/ipc/sdk-ipc.json   (defaults to AGLIT_SDK_IPC_CONFIG_PATH, then the installed app)
 */

const DEFAULT_HOST = process.env.ELECTRON_BRIDGE_HOST || '127.0.0.1';
const DEFAULT_PORT = Number.parseInt(process.env.ELECTRON_BRIDGE_PORT || '49121', 10);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') continue;
    if (!token || !token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function parseDeepLink(deepLink) {
  const parsed = new URL(deepLink);
  const modeParam = (parsed.searchParams.get('mode') || '').trim().toLowerCase();
  const mode = modeParam === 'voice' ? 'voice' : 'text';
  const employeeId = (parsed.searchParams.get('employeeId') || '').trim();

  const chatMatch =
    parsed.pathname.match(/^\/?chats\/([^/]+)\/?$/) ||
    parsed.pathname.match(/^\/?chat\/([^/]+)\/?$/) ||
    ((parsed.host === 'chats' || parsed.host === 'chat') &&
      parsed.pathname.match(/^\/?([^/]+)\/?$/)) ||
    null;

  const rawSessionId =
    chatMatch && Array.isArray(chatMatch)
      ? chatMatch[1]
      : parsed.pathname.split('/').filter(Boolean)[1] || '';

  const sessionId = decodeURIComponent((rawSessionId || '').trim());
  return { employeeId, sessionId, mode };
}

// The bridge requires the local app credential of the app that owns the port.
async function readBridgeHeaders(args) {
  const { resolveLocalSdkConfigPath } = await import('@aglit-ai/sdk');
  const configPath = resolveLocalSdkConfigPath(
    typeof args.sdkConfig === 'string' ? args.sdkConfig : undefined
  );
  const { readFileSync } = await import('node:fs');
  const { token } = JSON.parse(readFileSync(configPath, 'utf8'));
  return { 'content-type': 'application/json', 'x-aglit-bridge-token': token };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const host = typeof args.host === 'string' ? args.host : DEFAULT_HOST;
  const bridgePort = args.bridgePort ? Number.parseInt(String(args.bridgePort), 10) : DEFAULT_PORT;

  let employeeId = typeof args.employeeId === 'string' ? args.employeeId.trim() : '';
  let sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : '';
  let mode = args.mode === 'voice' ? 'voice' : 'text';
  const skipIntroPhrase = String(args.skipIntroPhrase || '').trim() === '1';

  if (typeof args.deepLink === 'string' && args.deepLink.trim()) {
    const parsed = parseDeepLink(args.deepLink.trim());
    employeeId = parsed.employeeId || employeeId;
    sessionId = parsed.sessionId || sessionId;
    mode = parsed.mode || mode;
  }

  if (!employeeId || !sessionId) {
    console.error('Missing --employeeId and/or --sessionId (or provide --deepLink).');
    process.exit(2);
  }

  const candidateHosts = Array.from(new Set([host, 'localhost', '127.0.0.1', '[::1]']));

  const tryFetch = async (path, init) => {
    let lastError = null;
    for (const h of candidateHosts) {
      const base = `http://${h}:${bridgePort}`;
      try {
        const res = await fetch(`${base}${path}`, init);
        return { res, base };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error('fetch failed');
  };

  // Quick connectivity check so failures are actionable.
  try {
    const { res, base } = await tryFetch('/bridge/health', {
      method: 'GET',
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Bridge health check failed at ${base} (${res.status}): ${body}`);
    }
  } catch (error) {
    console.error(
      `Electron bridge not reachable on port ${bridgePort}. Is the desktop Electron process running?\n` +
        `Tried hosts: ${candidateHosts.join(', ')}\n` +
        `Error: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(1);
  }

  const bridgeHeaders = await readBridgeHeaders(args);
  const openChatPayload = {
    employeeId,
    sessionId,
    mode,
    skipIntroPhrase,
    focus: true,
  };

  const { res: openChatRes } = await tryFetch('/bridge/open-chat', {
    method: 'POST',
    headers: bridgeHeaders,
    body: JSON.stringify(openChatPayload),
  });

  const openChatBody = await openChatRes.text();
  if (openChatRes.ok) {
    try {
      const json = JSON.parse(openChatBody);
      console.log(JSON.stringify(json, null, 2));
    } catch {
      console.log(openChatBody);
    }
    return;
  }

  // Backward compatibility for older dev builds without /bridge/open-chat.
  if (openChatRes.status !== 404) {
    console.error(`Bridge request failed (${openChatRes.status}): ${openChatBody}`);
    process.exit(1);
  }

  const code = `
    const api = window.electronAPI;
    if (!api?.avatarMode?.enable) throw new Error('electronAPI.avatarMode.enable not available');
    const result = await api.avatarMode.enable(${JSON.stringify(employeeId)}, ${JSON.stringify(
      sessionId
    )}, ${JSON.stringify(mode)}, { skipMinimize: true });
    if (typeof api.focusApp === 'function') {
      try { await api.focusApp(); } catch {}
    }
    return result;
  `;

  const { res } = await tryFetch('/bridge/execute-js', {
    method: 'POST',
    headers: bridgeHeaders,
    body: JSON.stringify({ code, timeout: 30000, targetWindow: 'main' }),
  });

  const body = await res.text();
  if (!res.ok) {
    console.error(`Bridge request failed (${res.status}): ${body}`);
    process.exit(1);
  }

  try {
    const json = JSON.parse(body);
    console.log(JSON.stringify(json, null, 2));
  } catch {
    console.log(body);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
