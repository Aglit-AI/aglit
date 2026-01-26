/**
 * codex-latency-profile.e2e.test.ts
 *
 * Detailed latency profiling for Codex provider to identify bottlenecks.
 *
 * Run with:
 *   SERVER_PORT=49217 npx tsx packages/desktop-app/api/src/services/provider/codex-latency-profile.e2e.test.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

interface TimingEntry {
  name: string;
  startMs: number;
  endMs?: number;
  durationMs?: number;
}

const timings: TimingEntry[] = [];

function startTiming(name: string): () => number {
  const entry: TimingEntry = { name, startMs: Date.now() };
  timings.push(entry);
  return () => {
    entry.endMs = Date.now();
    entry.durationMs = entry.endMs - entry.startMs;
    return entry.durationMs;
  };
}

async function profileConfigFileWrite() {
  const endTotal = startTiming('Config file write (total)');

  const codexHome = path.join(os.homedir(), '.codex');
  const codexConfigDir = path.join(os.homedir(), '.config', 'codex');

  // Simulate config content (similar to what CodexAdapter generates)
  const configContent = `trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[features]
shell_tool = false
unified_exec = false

[mcp_servers."aglit-test-agent"]
command = "/usr/local/bin/node"
args = ["/path/to/mcp-server.js", "--agent-id", "test-agent", "--session-id", "test-session"]
tool_timeout_sec = 3153600000

[tools]
command = false
exec = false
bash = false
web_search = false
`;

  // Time mkdir
  const endMkdir = startTiming('mkdir (recursive)');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(codexConfigDir, { recursive: true });
  endMkdir();

  // Time file write 1
  const endWrite1 = startTiming('writeFileSync (config 1)');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), configContent, 'utf8');
  endWrite1();

  // Time file write 2
  const endWrite2 = startTiming('writeFileSync (config 2)');
  fs.writeFileSync(path.join(codexConfigDir, 'config.toml'), configContent, 'utf8');
  endWrite2();

  endTotal();
}

async function profileCliPathResolution() {
  const endTotal = startTiming('CLI path resolution (total)');

  // Check various locations like PathManager does
  const candidates = [
    process.env.AGLIT_CODEX_CLI_PATH,
    path.join(os.homedir(), '.local', 'bin', 'codex'),
    path.join(os.homedir(), '.volta', 'bin', 'codex'),
    '/usr/local/bin/codex',
    '/opt/homebrew/bin/codex',
  ].filter(Boolean) as string[];

  const endExistsChecks = startTiming('fs.existsSync checks');
  for (const candidate of candidates) {
    fs.existsSync(candidate);
  }
  endExistsChecks();

  endTotal();
}

async function profileHttpRequest() {
  const serverPort = process.env.SERVER_PORT || '49217';
  const serverUrl = `http://localhost:${serverPort}`;

  const endTotal = startTiming('HTTP health check');
  try {
    await fetch(`${serverUrl}/system/health`);
  } catch {
    // Ignore errors
  }
  endTotal();
}

async function profileAgentCreation() {
  const serverPort = process.env.SERVER_PORT || '49217';
  const serverUrl = `http://localhost:${serverPort}`;

  const endTotal = startTiming('Agent creation via API');
  try {
    // This simulates what the test harness does
    const response = await fetch(`${serverUrl}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'root-agent',
        sessionId: 'hidden',
        request: {
          params: {
            name: 'p1_agent',
            arguments: {
              action: 'create',
              id: `latency-test-${Date.now()}`,
              name: 'Latency Test Agent',
              shortDescription: 'For latency profiling',
              providerSettings: { chatProvider: 'codex' },
              toolIds: ['p1_system'],
              systemPrompt: 'Keep responses concise.',
              hidden: true,
            },
          },
        },
      }),
    });
    await response.json();
  } catch (error) {
    console.error('Agent creation failed:', error);
  }
  endTotal();
}

async function profileFullCodexInvocation() {
  const serverPort = process.env.SERVER_PORT || '49217';
  const serverUrl = `http://localhost:${serverPort}`;

  // First create an agent
  const agentId = `latency-test-${Date.now()}`;

  const endAgentCreate = startTiming('Create test agent');
  try {
    await fetch(`${serverUrl}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'root-agent',
        sessionId: 'hidden',
        request: {
          params: {
            name: 'p1_agent',
            arguments: {
              action: 'create',
              id: agentId,
              name: 'Latency Test Agent',
              shortDescription: 'For latency profiling',
              providerSettings: { chatProvider: 'codex' },
              toolIds: ['p1_system'],
              systemPrompt: 'You are a test assistant. Say only "Hello!" and nothing else.',
              hidden: true,
            },
          },
        },
      }),
    });
  } catch (error) {
    console.error('Agent creation failed:', error);
    return;
  }
  endAgentCreate();

  // Now send a message via p1_chat
  const endChatSend = startTiming('Send message via p1_chat (Codex)');
  try {
    const response = await fetch(`${serverUrl}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'root-agent',
        sessionId: 'hidden',
        request: {
          params: {
            name: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: agentId,
              message: 'Say "Hello!" and nothing else.',
              await_response: true,
              x_aglit_ai_tool_reason: 'Latency profiling',
            },
          },
        },
      }),
    });
    await response.json();
  } catch (error) {
    console.error('Chat send failed:', error);
  }
  endChatSend();

  // Cleanup
  const endCleanup = startTiming('Delete test agent');
  try {
    await fetch(`${serverUrl}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'root-agent',
        sessionId: 'hidden',
        request: {
          params: {
            name: 'p1_agent',
            arguments: { action: 'delete', agentId },
          },
        },
      }),
    });
  } catch {
    // Ignore cleanup errors
  }
  endCleanup();
}

async function main() {
  console.log('🔬 Codex Latency Profiling\n');
  console.log('='.repeat(60));

  // Check server availability
  const serverPort = process.env.SERVER_PORT || '49217';
  try {
    const response = await fetch(`http://localhost:${serverPort}/system/health`);
    if (!response.ok) throw new Error('Server not healthy');
    console.log(`✅ Server available at port ${serverPort}\n`);
  } catch {
    console.error(`❌ Server not available at port ${serverPort}`);
    console.error('   Start with: pnpm run dev');
    process.exit(1);
  }

  console.log('📊 Running latency profiles...\n');

  // Profile individual components
  console.log('1️⃣  Config file I/O...');
  await profileConfigFileWrite();

  console.log('2️⃣  CLI path resolution...');
  await profileCliPathResolution();

  console.log('3️⃣  HTTP request baseline...');
  await profileHttpRequest();

  console.log('4️⃣  Agent creation overhead...');
  await profileAgentCreation();

  console.log('5️⃣  Full Codex invocation (this may take 10-20s)...');
  await profileFullCodexInvocation();

  // Print results
  console.log('\n' + '='.repeat(60));
  console.log('📈 LATENCY BREAKDOWN\n');
  console.log('Component'.padEnd(45) + '| Duration');
  console.log('-'.repeat(60));

  for (const entry of timings) {
    if (entry.durationMs !== undefined) {
      const indent = entry.name.startsWith('  ') ? '' : '';
      console.log(`${indent}${entry.name.padEnd(45)}| ${entry.durationMs}ms`);
    }
  }

  // Calculate percentages for full invocation
  const fullInvocation = timings.find(t => t.name === 'Send message via p1_chat (Codex)');
  const configWrite = timings.find(t => t.name === 'Config file write (total)');

  if (fullInvocation?.durationMs && configWrite?.durationMs) {
    console.log('\n' + '='.repeat(60));
    console.log('📊 ANALYSIS\n');

    const configPercent = ((configWrite.durationMs / fullInvocation.durationMs) * 100).toFixed(1);
    console.log(`Config file I/O: ${configWrite.durationMs}ms (${configPercent}% of total)`);

    const remaining = fullInvocation.durationMs - configWrite.durationMs;
    console.log(`CLI startup + API call: ~${remaining}ms`);

    console.log('\n💡 Optimization opportunities:');
    if (configWrite.durationMs > 10) {
      console.log(`   - Config caching could save ~${configWrite.durationMs}ms per request`);
    }
    console.log('   - Process pooling could eliminate CLI startup overhead');
    console.log('   - Pre-warming could reduce first-request latency');
  }

  console.log('\n✅ Profiling complete');
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Codex latency profiling (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('❌ Profiling failed:', error);
    process.exit(1);
  });
}
