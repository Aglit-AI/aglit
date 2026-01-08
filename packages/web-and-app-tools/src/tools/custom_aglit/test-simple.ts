#!/usr/bin/env npx tsx
/**
 * Minimal IPC test
 */
import { createIpcFetch } from '@aglit-ai/sdk';

const ipcFetch = createIpcFetch({ timeoutMs: 30000 });

async function main() {
  console.log('Starting simple test...');
  console.log('Making IPC request...');

  const request = {
    jsonrpc: '2.0' as const,
    id: `test-${Date.now()}`,
    params: {
      name: 'p1_desktop',
      arguments: {
        action: 'open',
        appId: 'com.github.Electron',
        x_aglit_tool_reason: 'Test',
      },
    },
    context: {
      sessionId: 'test-simple',
      agentId: 'root-agent',
    },
  };

  const response = await ipcFetch('http://localhost/agents/root-agent/tools/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });

  console.log('Response status:', response.status);
  const data = await response.json();
  console.log('Success!');
  console.log('Result:', JSON.stringify(data, null, 2).slice(0, 500));
}

main().catch(e => {
  console.error('Error:', e.message);
  process.exit(1);
});
