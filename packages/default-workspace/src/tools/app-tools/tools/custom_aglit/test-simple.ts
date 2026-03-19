#!/usr/bin/env npx tsx
/**
 * Minimal test - tests that p1_desktop tool works via SDK
 */
import { executeTool } from '@aglit-ai/sdk';

async function main() {
  console.log('Starting simple test...');
  console.log('Calling p1_desktop via SDK...');

  const result = await executeTool({
    agentId: 'root-agent',
    request: {
      params: {
        name: 'p1_desktop',
        arguments: {
          action: 'open',
          appId: 'com.github.Electron',
          x_aglit_ai_tool_reason: 'Test: open Electron app',
        },
      },
      _meta: { sessionId: 'test-simple' },
    },
  });

  console.log('Success!');
  console.log('Result:', JSON.stringify(result.data, null, 2).slice(0, 500));
}

main().catch(e => {
  console.error('Error:', e.message);
  process.exit(1);
});
