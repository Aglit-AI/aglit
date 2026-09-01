$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credential = $null
foreach ($candidate in @('User', 'aglit')) {
  try {
    $candidateCredential = New-Object System.Management.Automation.PSCredential($candidate, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $candidateCredential -ScriptBlock { $env:USERNAME } -ErrorAction Stop | Out-Null
    $credential = $candidateCredential
    break
  } catch {}
}
if ($null -eq $credential) {
  throw 'Unable to authenticate to the managed Windows guest as User or aglit'
}

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $credential -ScriptBlock {
  $ErrorActionPreference = 'Stop'

  $ipcPath = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
  if (-not (Test-Path -LiteralPath $ipcPath)) {
    throw "SDK IPC config not found: $ipcPath"
  }

  $scriptPath = Join-Path $env:TEMP 'aglit-desktop-input-smoke.js'
  $script = @'
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const configPath = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const sessionId = `iris-desktop-input-smoke-${Date.now().toString(36)}`;
const agentId = 'root-agent';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function callHttp(request, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const body = JSON.stringify(request.body);
    const req = http.request({
      hostname: '127.0.0.1',
      port: 49117,
      method: request.method,
      path: request.path,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        if (settled) return;
        settled = true;
        const text = Buffer.concat(chunks).toString('utf8');
        if ((response.statusCode || 500) >= 300) {
          reject(new Error(`HTTP ${response.statusCode}: ${text.slice(0, 500)}`));
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch (error) {
          reject(new Error(`Invalid localhost SDK JSON: ${text.slice(0, 500)}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`HTTP timeout after ${timeoutMs}ms`)));
    req.on('error', error => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    req.end(body);
  });
}

const timings = [];
async function executeDesktop(args, reason, timeoutMs = 60000) {
  const request = {
    method: 'POST',
    path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
    body: {
      jsonrpc: '2.0',
      id: crypto.randomUUID ? crypto.randomUUID() : `tool-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'p1_desktop',
        arguments: {
          ...args,
          initiatedBy: 'user',
          x_aglit_ai_tool_reason: reason,
        },
      },
      _meta: {
        sessionId,
        stream: false,
      },
    },
  };
  const startedAt = performance.now();
  const response = await callHttp(request, timeoutMs);
  timings.push({
    action: args.action,
    durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
  });
  if (response && response.error) {
    throw new Error(response.error.message || JSON.stringify(response.error));
  }
  const result = response && response.result ? response.result : response;
  if (result && result.isError) {
    throw new Error(JSON.stringify(result));
  }
  const meta = extractMeta(result);
  if (meta.agentToolError || meta.result?.agentToolError) {
    throw new Error(JSON.stringify(meta.result || meta));
  }
  return result;
}

async function sendRemoteInput(message) {
  const paths = [
    `/remote-access/api/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/input`,
    `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/input`,
  ];
  let lastError;
  for (const requestPath of paths) {
    const startedAt = performance.now();
    try {
      const response = await callHttp({
        method: 'POST',
        path: requestPath,
        body: { agentId, ...message },
      });
      return {
        response,
        requestPath,
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      };
    } catch (error) {
      lastError = error;
      if (!String(error && error.message).includes('HTTP 404')) throw error;
    }
  }
  throw lastError || new Error('Remote input route unavailable');
}

function extractMeta(toolResult) {
  return (toolResult && toolResult._meta) || {};
}

function extractWindows(toolResult) {
  const meta = extractMeta(toolResult);
  if (Array.isArray(meta.windows)) return meta.windows;
  if (meta.result && Array.isArray(meta.result.windows)) return meta.result.windows;
  if (Array.isArray(toolResult && toolResult.windows)) return toolResult.windows;
  return [];
}

function extractApps(toolResult) {
  const meta = extractMeta(toolResult);
  if (Array.isArray(meta.apps)) return meta.apps;
  if (meta.result && Array.isArray(meta.result.apps)) return meta.result.apps;
  if (Array.isArray(toolResult && toolResult.apps)) return toolResult.apps;
  return [];
}

function firstNotepadWindow(toolResult) {
  const windows = extractWindows(toolResult);
  const found = windows.find(window => {
    const title = String(window.title || '').toLowerCase();
    return title.includes('notepad') || title.includes('untitled');
  }) || windows[0];
  if (!found || !found.bounds || !found.windowId) {
    throw new Error(`No Notepad window with bounds found: ${JSON.stringify(windows).slice(0, 1000)}`);
  }
  return found;
}

async function main() {
  const open = await executeDesktop(
    { action: 'open', appName: 'notepad.exe' },
    'Smoke test: open Notepad for Windows desktop input validation'
  );
  await sleep(2000);

  const appsResult = await executeDesktop(
    { action: 'list_apps' },
    'Smoke test: list apps to resolve Notepad process'
  );
  const apps = extractApps(appsResult);
  const notepadApp = apps.find(app => {
    const name = String(app.name || '').toLowerCase();
    const appId = String(app.appId || '').toLowerCase();
    return name.includes('notepad') || appId.includes('notepad');
  });
  const notepadAppId = String((notepadApp && notepadApp.appId) || 'notepad.exe');

  const beforeList = await executeDesktop(
    { action: 'list', appId: notepadAppId },
    'Smoke test: get Notepad bounds before drag'
  );
  let beforeWindow;
  try {
    beforeWindow = firstNotepadWindow(beforeList);
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      stage: 'before-window',
      openMeta: extractMeta(open).result || extractMeta(open),
      apps,
      notepadAppId,
      beforeListMeta: extractMeta(beforeList).result || extractMeta(beforeList),
      error: error instanceof Error ? error.message : String(error),
    }, null, 2));
    process.exit(2);
    return;
  }
  const before = beforeWindow.bounds;
  const startX = Math.round(before.x + Math.max(80, Math.min(180, before.width / 3)));
  const startY = Math.round(before.y + 14);
  const endX = startX + 90;
  const endY = startY + 55;

  await executeDesktop(
    {
      action: 'click',
      appId: 'desktop',
      windowId: beforeWindow.windowId,
      x: startX,
      y: startY,
      coordinateSystem: 'screen',
    },
    'Smoke test: activate Notepad through the same Windows pointer path used by remote input'
  );

  await executeDesktop(
    {
      action: 'view',
      appId: 'desktop',
      windowId: 1,
      display: 1,
      streamTransport: 'webrtc',
      visionMode: 'skip',
      fast: true,
    },
    'Smoke test: establish an authorized desktop stream for remote input'
  );
  const streamStatePath = path.join(
    process.env.APPDATA,
    'Aglit AI',
    'sessions',
    sessionId,
    'live-streams',
    'state.json'
  );
  const streamState = JSON.parse(fs.readFileSync(streamStatePath, 'utf8'));
  const activeStream = Object.values(streamState).find(
    stream => stream && stream.status === 'running' && String(stream.streamId || '').startsWith('display-')
  );
  if (!activeStream) {
    throw new Error(`No authorized desktop stream in ${streamStatePath}: ${JSON.stringify(streamState)}`);
  }
  const remoteTarget = {
    streamType: 'desktop',
    chatSessionId: sessionId,
    streamId: activeStream.streamId,
    webrtcSessionId: `smoke-${Date.now().toString(36)}`,
    displayId: 1,
  };
  const remoteClick = await sendRemoteInput({
    type: 'click',
    target: remoteTarget,
    x: startX,
    y: startY,
    coordinateSystem: 'screen',
    inputDebugId: `click-${Date.now().toString(36)}`,
  });
  await sendRemoteInput({
    type: 'click',
    target: remoteTarget,
    x: Math.round(before.x + Math.min(300, before.width / 2)),
    y: Math.round(before.y + Math.min(140, before.height / 3)),
    coordinateSystem: 'screen',
    inputDebugId: `content-click-${Date.now().toString(36)}`,
  });
  const remoteType = await sendRemoteInput({
    type: 'type',
    target: remoteTarget,
    text: ` EGLIT_REMOTE_INPUT_OK_${Date.now()} `,
    inputDebugId: `type-${Date.now().toString(36)}`,
  });
  await sleep(3000);
  const remoteDrag = await sendRemoteInput({
    type: 'drag',
    target: remoteTarget,
    fromX: Math.round(before.x + Math.min(700, before.width * 0.7)),
    fromY: Math.round(before.y + 15),
    toX: Math.round(before.x + Math.min(700, before.width * 0.7)) + 90,
    toY: Math.round(before.y + 15) + 55,
    coordinateSystem: 'screen',
    inputDebugId: `drag-${Date.now().toString(36)}`,
  });
  await sleep(1500);

  const drag = await executeDesktop(
    {
      action: 'click',
      appId: 'desktop',
      windowId: beforeWindow.windowId,
      x: startX,
      y: startY,
      dragToX: endX,
      dragToY: endY,
      coordinateSystem: 'screen',
      release: true,
    },
    'Smoke test: drag Notepad window using desktop automation',
    90000
  );
  await sleep(1500);

  const afterList = await executeDesktop(
    { action: 'list', appId: notepadAppId },
    'Smoke test: get Notepad bounds after drag'
  );
  const afterWindow = firstNotepadWindow(afterList);
  const after = afterWindow.bounds;
  const delta = {
    x: Math.round(after.x - before.x),
    y: Math.round(after.y - before.y),
  };
  const moved = Math.abs(delta.x) >= 20 || Math.abs(delta.y) >= 20;

  const type = await executeDesktop(
    {
      action: 'type',
      appId: 'desktop',
      windowId: afterWindow.windowId,
      text: `Iris desktop input smoke ${new Date().toISOString()}`,
    },
    'Smoke test: type into Notepad using desktop automation',
    90000
  );

  const scroll = await executeDesktop(
    {
      action: 'scroll',
      appId: 'desktop',
      windowId: afterWindow.windowId,
      direction: 'down',
      amount: 120,
      x: Math.round(after.x + 80),
      y: Math.round(after.y + 100),
    },
    'Smoke test: scroll Notepad using desktop automation',
    90000
  );

  const key = await executeDesktop(
    {
      action: 'key',
      appId: 'desktop',
      windowId: afterWindow.windowId,
      key: 'a',
      modifiers: { ctrl: true },
    },
    'Smoke test: send Ctrl+A using desktop automation',
    90000
  );

  const close = await executeDesktop(
    {
      action: 'close',
      appId: notepadAppId,
      windowId: afterWindow.windowId,
    },
    'Smoke test: close the exact Notepad validation window',
    30000
  );
  await callHttp({
    method: 'POST',
    path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
    body: {
      jsonrpc: '2.0',
      id: crypto.randomUUID ? crypto.randomUUID() : `cleanup-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'p1_system',
        arguments: {
          action: 'stop_session',
          sessionId,
          x_aglit_ai_tool_reason: 'Cleaning up the desktop latency smoke session',
          x_aglit_ai_risk_score: 0,
        },
      },
      _meta: { sessionId, stream: false },
    },
  }, 30000);

  console.log(JSON.stringify({
    ok: moved,
    sessionId,
    notepadAppId,
    before: { windowId: beforeWindow.windowId, title: beforeWindow.title, bounds: before },
    after: { windowId: afterWindow.windowId, title: afterWindow.title, bounds: after },
    delta,
    timings,
    remoteInputTimings: {
      clickAckMs: remoteClick.durationMs,
      dragAckMs: remoteDrag.durationMs,
      typeAckMs: remoteType.durationMs,
      requestPath: remoteClick.requestPath,
    },
    dragMeta: extractMeta(drag).result || extractMeta(drag),
    typeMeta: extractMeta(type).result || extractMeta(type),
    scrollMeta: extractMeta(scroll).result || extractMeta(scroll),
    keyMeta: extractMeta(key).result || extractMeta(key),
    cleanup: {
      windowClosed: true,
      sessionStopped: true,
      closeMeta: extractMeta(close).result || extractMeta(close),
    },
  }, null, 2));

  if (!moved) {
    process.exitCode = 2;
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
'@

  Set-Content -LiteralPath $scriptPath -Value $script -Encoding UTF8
  $env:AGLIT_SDK_IPC_CONFIG_PATH = $ipcPath
  $nodePath = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
  if ([string]::IsNullOrWhiteSpace($nodePath)) {
    $nodePath = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\runtime\node.exe'
  }
  if (-not (Test-Path -LiteralPath $nodePath)) {
    throw "Node runtime not found: $nodePath"
  }
  & $nodePath $scriptPath
}
