#!/usr/bin/env node

/**
 * Test script for MCP stdio server debugging
 *
 * Usage:
 *   node scripts/test-mcp-server.js [--agent-id software-engineer-agent]
 *
 * This script:
 * 1. Spawns the MCP stdio server
 * 2. Sends test MCP protocol messages
 * 3. Shows all stderr logs for debugging
 * 4. Tests tools/list and tools/call
 */

const { spawn } = require('child_process');
const path = require('path');

const args = process.argv.slice(2);
let agentId = 'software-engineer-agent';

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--agent-id' && i + 1 < args.length) {
    agentId = args[i + 1];
    i++;
  }
}

const mcpServerPath = path.join(
  __dirname,
  '..',
  'dist-electron',
  'desktop-app',
  'standalone',
  'mcp-stdio-server.js'
);

console.log('🚀 Starting MCP stdio server test');
console.log('📁 Server path:', mcpServerPath);
console.log('🤖 Agent ID:', agentId);
console.log('');

const server = spawn('node', [mcpServerPath, '--agent-id', agentId], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, SERVER_PORT: '49117' },
});

let messageId = 1;

// Capture stderr (server logs)
server.stderr.on('data', data => {
  const lines = data.toString().split('\n');
  lines.forEach(line => {
    if (line.trim()) {
      console.log('[SERVER LOG]', line);
    }
  });
});

// Capture stdout (MCP responses)
let stdoutBuffer = '';
server.stdout.on('data', data => {
  stdoutBuffer += data.toString();
  const lines = stdoutBuffer.split('\n');

  // Process complete lines
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i].trim();
    if (line) {
      try {
        const parsed = JSON.parse(line);
        console.log('[MCP RESPONSE]', JSON.stringify(parsed, null, 2));
      } catch (e) {
        console.log('[MCP OUTPUT]', line);
      }
    }
  }

  // Keep the last incomplete line in the buffer
  stdoutBuffer = lines[lines.length - 1];
});

server.on('error', error => {
  console.error('❌ Server error:', error);
  process.exit(1);
});

server.on('close', code => {
  console.log(`\n🛑 Server exited with code ${code}`);
  process.exit(code || 0);
});

// Send test messages after a short delay to let server initialize
setTimeout(() => {
  console.log('\n📤 Sending initialize request...\n');
  const initRequest = {
    jsonrpc: '2.0',
    id: messageId++,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'test-client',
        version: '1.0.0',
      },
    },
  };
  server.stdin.write(JSON.stringify(initRequest) + '\n');

  // Wait for initialize response, then list tools
  setTimeout(() => {
    console.log('\n📤 Sending tools/list request...\n');
    const listToolsRequest = {
      jsonrpc: '2.0',
      id: messageId++,
      method: 'tools/list',
    };
    server.stdin.write(JSON.stringify(listToolsRequest) + '\n');

    // Wait for tools list, then try calling a tool
    setTimeout(() => {
      console.log('\n📤 Sending tools/call request (p1_desktop_window get_displays)...\n');
      const callToolRequest = {
        jsonrpc: '2.0',
        id: messageId++,
        method: 'tools/call',
        params: {
          name: 'p1_desktop_window',
          arguments: { action: 'get_displays', appId: 'desktop' },
        },
      };
      server.stdin.write(JSON.stringify(callToolRequest) + '\n');

      // Exit after a delay
      setTimeout(() => {
        console.log('\n✅ Test complete, exiting...');
        server.kill();
      }, 5000);
    }, 2000);
  }, 2000);
}, 1000);

// Handle process termination
process.on('SIGINT', () => {
  console.log('\n⚠️  Interrupted, killing server...');
  server.kill();
  process.exit(0);
});
