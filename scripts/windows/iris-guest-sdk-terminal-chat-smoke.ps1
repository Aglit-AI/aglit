$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD)) {
  throw 'Set AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD for the original guest account.'
}

$password = ConvertTo-SecureString $env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD -AsPlainText -Force
$credential = New-Object System.Management.Automation.PSCredential('User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $credential -ScriptBlock {
  $ErrorActionPreference = 'Stop'

  $ipcPath = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
  if (-not (Test-Path -LiteralPath $ipcPath)) {
    throw "SDK IPC config not found: $ipcPath"
  }

  $scriptPath = Join-Path $env:TEMP 'aglit-terminal-chat-smoke.js'
  $script = @'
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');

const config = JSON.parse(fs.readFileSync(process.env.AGLIT_SDK_IPC_CONFIG_PATH, 'utf8'));
const employeeId = 'root-agent';
const workspaceId = '5c380cb04542b8c3a1d56ae108cd7c7d';
const sessionId = `eglit-terminal-chat-smoke-${Date.now().toString(36)}`;

function callTool(name, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method: 'tools/call',
      params: { name, arguments: args },
      _meta: { sessionId, stream: false },
    });
    const request = http.request({
      hostname: '127.0.0.1',
      port: 49117,
      method: 'POST',
      path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`,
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
        const text = Buffer.concat(chunks).toString('utf8');
        if ((response.statusCode || 500) >= 300) {
          reject(new Error(`${name} HTTP ${response.statusCode}: ${text.slice(0, 1000)}`));
          return;
        }
        try {
          const parsed = JSON.parse(text);
          if (parsed.error) reject(new Error(`${name}: ${JSON.stringify(parsed.error)}`));
          else resolve(parsed.result || parsed);
        } catch (error) {
          reject(new Error(`${name} invalid JSON: ${text.slice(0, 1000)}`));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error(`${name} timeout after ${timeoutMs}ms`)));
    request.on('error', reject);
    request.end(body);
  });
}

function text(result) {
  const blocks = Array.isArray(result && result.content) ? result.content : [];
  return blocks.filter(block => block && block.type === 'text').map(block => block.text || '').join('\n');
}

async function timed(label, fn) {
  const startedAt = Date.now();
  const result = await fn();
  if (result && result.isError) throw new Error(`${label}: ${text(result).slice(0, 1200)}`);
  return { label, durationMs: Date.now() - startedAt, result };
}

async function resolvePending(label, timedResult) {
  let current = timedResult.result;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let pending;
    try { pending = JSON.parse(text(current)); } catch { pending = null; }
    if (!pending || pending.status !== 'pending' || !pending.toolExecutionId) {
      return { ...timedResult, result: current };
    }
    current = await callTool('p1_system', {
      action: 'wait',
      tool_execution_id: pending.toolExecutionId,
      seconds: 45,
      x_aglit_ai_tool_reason: `Waiting for ${label}`,
      x_aglit_ai_risk_score: 0,
    }, 60000);
  }
  return { ...timedResult, result: current };
}

async function main() {
  const terminal = await timed('terminal_open', () => callTool('p1_terminal', {
    action: 'open',
    windowId: `${sessionId}-terminal`,
    name: 'Eglit terminal smoke',
    x_aglit_ai_tool_reason: 'Verifying terminal startup',
    x_aglit_ai_risk_score: 0,
  }, 30000));
  const terminalOutput = text(terminal.result);
  if (
    !terminalOutput.includes('Terminal session created successfully') ||
    terminalOutput.includes('Terminal Session Creation Error')
  ) {
    throw new Error(`Terminal creation verification failed: ${terminalOutput.slice(0, 1200)}`);
  }

  const newMessage = await resolvePending('new message completion', await timed('new_message', () => callTool('p1_chat', {
    action: 'send_message',
    employee_id: employeeId,
    workspace_id: workspaceId,
    create_session_id: sessionId,
    message: 'Reply with exactly EGLIT_NEW_MESSAGE_OK.',
    await_response: true,
    await_final_message: true,
    completion_mode: 'finalized',
    x_aglit_ai_tool_reason: 'Verifying new message delivery',
    x_aglit_ai_risk_score: 0,
  }, 180000)));

  const followUp = await timed('follow_up', () => callTool('p1_chat', {
    action: 'queue_message',
    employee_id: employeeId,
    session_id: sessionId,
    message: 'Reply with exactly EGLIT_FOLLOW_UP_OK.',
    client_message_id: crypto.randomUUID(),
    resume_inactive_session: true,
    x_aglit_ai_tool_reason: 'Verifying follow-up delivery',
    x_aglit_ai_risk_score: 0,
  }, 30000));

  let conversation;
  let conversationText = '';
  let newMessageVerified = false;
  let followUpVerified = false;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    conversation = await timed('conversation_read', () => callTool('p1_chat', {
      action: 'get',
      employee_id: employeeId,
      session_id: sessionId,
      x_aglit_ai_tool_reason: 'Verifying delivered chat responses',
      x_aglit_ai_risk_score: 0,
    }, 30000));
    conversationText = JSON.stringify(conversation.result);
    newMessageVerified = conversationText.includes('EGLIT_NEW_MESSAGE_OK');
    followUpVerified = conversationText.includes('EGLIT_FOLLOW_UP_OK');
    if (newMessageVerified && followUpVerified) break;
    await new Promise(resolve => setTimeout(resolve, 5000));
  }

  if (!newMessageVerified || !followUpVerified) {
    throw new Error(`Conversation verification failed: new=${newMessageVerified} followUp=${followUpVerified}; ${conversationText.slice(-2000)}`);
  }

  await callTool(
    'p1_terminal',
    {
      action: 'close',
      windowId: `${sessionId}-terminal`,
      x_aglit_ai_tool_reason: 'Cleaning up terminal smoke session',
      x_aglit_ai_risk_score: 0,
    },
    30000
  );
  await callTool(
    'p1_system',
    {
      action: 'stop_session',
      sessionId,
      x_aglit_ai_tool_reason: 'Cleaning up chat smoke session',
      x_aglit_ai_risk_score: 0,
    },
    30000
  );

  const output = {
    ok: newMessageVerified && followUpVerified,
    sessionId,
    terminal: { durationMs: terminal.durationMs, output: terminalOutput.slice(0, 500) },
    newMessage: { durationMs: newMessage.durationMs, output: text(newMessage.result).slice(-1000) },
    followUp: { durationMs: followUp.durationMs, output: text(followUp.result).slice(-1000) },
    verification: { newMessageVerified, followUpVerified },
    cleanup: { terminalClosed: true, sessionStopped: true },
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
'@

  Set-Content -LiteralPath $scriptPath -Value $script -Encoding UTF8
  $env:AGLIT_SDK_IPC_CONFIG_PATH = $ipcPath
  $nodePath = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\runtime\node.exe'
  if (-not (Test-Path -LiteralPath $nodePath)) {
    throw "Node runtime not found: $nodePath"
  }
  & $nodePath $scriptPath
}
