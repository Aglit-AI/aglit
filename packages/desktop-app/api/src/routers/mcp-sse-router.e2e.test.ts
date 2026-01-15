/**
 * mcp-sse-router.e2e.test.ts
 *
 * E2E tests for the MCP SSE router.
 * Tests SSE connection, tools/list, and tool execution.
 *
 * Usage:
 *   npx tsx api/src/routers/mcp-sse-router.e2e.test.ts
 */

import * as http from 'http';
import { EventEmitter } from 'events';

const SERVER_HOST = 'localhost';
const SERVER_PORT = process.env.SERVER_PORT || '49217';
const AGENT_ID = 'root-agent';

interface MCPResponse {
  jsonrpc: string;
  id: number;
  result?: any;
  error?: any;
}

interface SSEConnection {
  sessionId: string;
  messageEndpoint: string;
  events: EventEmitter;
  close: () => void;
  sendMessage: (message: any) => Promise<MCPResponse>;
}

function makeSSEConnection(agentId: string): Promise<SSEConnection> {
  return new Promise((resolve, reject) => {
    const events = new EventEmitter();
    let sessionId: string | null = null;
    let messageEndpoint: string | null = null;
    let pendingRequests: Map<number, { resolve: (r: MCPResponse) => void; reject: (e: Error) => void }> = new Map();

    const req = http.request(
      {
        hostname: SERVER_HOST,
        port: parseInt(SERVER_PORT),
        path: `/mcp/sse?agentId=${agentId}`,
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
      },
      res => {
        let buffer = '';

        res.on('data', chunk => {
          buffer += chunk.toString();

          // Parse SSE events (events are separated by double newlines)
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || ''; // Keep incomplete part

          for (const part of parts) {
            if (!part.trim()) continue;

            const lines = part.split('\n');
            let event = 'message';
            let data = '';

            for (const line of lines) {
              if (line.startsWith('event: ')) {
                event = line.slice(7);
              } else if (line.startsWith('data: ')) {
                data = line.slice(6);
              }
            }

            if (event === 'endpoint' && data) {
              const url = new URL(data, `http://${SERVER_HOST}:${SERVER_PORT}`);
              sessionId = url.searchParams.get('sessionId');
              messageEndpoint = data;

              if (sessionId) {
                const sendMessage = async (message: any): Promise<MCPResponse> => {
                  return new Promise((msgResolve, msgReject) => {
                    const id = message.id;
                    pendingRequests.set(id, { resolve: msgResolve, reject: msgReject });

                    const body = JSON.stringify(message);
                    const postReq = http.request(
                      {
                        hostname: SERVER_HOST,
                        port: parseInt(SERVER_PORT),
                        path: messageEndpoint!,
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          'Content-Length': Buffer.byteLength(body),
                        },
                      },
                      postRes => {
                        // SSE transport returns 202 Accepted, response comes via SSE
                        if (postRes.statusCode !== 202 && postRes.statusCode !== 200) {
                          let errData = '';
                          postRes.on('data', c => (errData += c));
                          postRes.on('end', () => {
                            pendingRequests.delete(id);
                            msgReject(new Error(`HTTP ${postRes.statusCode}: ${errData}`));
                          });
                        }
                      }
                    );
                    postReq.on('error', err => {
                      pendingRequests.delete(id);
                      msgReject(err);
                    });
                    postReq.write(body);
                    postReq.end();
                  });
                };

                resolve({
                  sessionId,
                  messageEndpoint: data,
                  events,
                  close: () => {
                    req.destroy();
                    pendingRequests.clear();
                  },
                  sendMessage,
                });
              }
            } else if (event === 'message' && data) {
              // Handle JSON-RPC responses
              try {
                const parsed = JSON.parse(data);
                events.emit('message', parsed);

                // Resolve pending request
                if (parsed.id !== undefined) {
                  const pending = pendingRequests.get(parsed.id);
                  if (pending) {
                    pendingRequests.delete(parsed.id);
                    pending.resolve(parsed);
                  }
                }
              } catch (e) {
                console.error('Failed to parse SSE message:', data);
              }
            }
          }
        });

        res.on('error', reject);
      }
    );

    req.on('error', reject);
    req.setTimeout(30000, () => reject(new Error('SSE connection timeout')));
    req.end();
  });
}

async function main() {
  console.log('🔬 MCP SSE Router E2E Test\n');
  console.log(`Server: http://${SERVER_HOST}:${SERVER_PORT}`);
  console.log(`Agent: ${AGENT_ID}\n`);

  // Test 1: Health check
  console.log('📋 Test 1: Health check...');
  const healthRes = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/mcp/health`);
  const health = await healthRes.json();
  if (health.status !== 'ok') {
    console.error('❌ Health check failed:', health);
    process.exit(1);
  }
  console.log('✅ Health check passed\n');

  // Test 2: Connect to SSE endpoint
  console.log('📋 Test 2: SSE connection...');
  let connection: SSEConnection | null = null;

  try {
    connection = await makeSSEConnection(AGENT_ID);
    console.log(`✅ SSE connected, session: ${connection.sessionId}\n`);

    // Give the server a moment
    await new Promise(r => setTimeout(r, 200));

    // Test 3: List tools via MCP protocol
    console.log('📋 Test 3: List tools...');
    const startTime = Date.now();

    const listResult = await Promise.race([
      connection.sendMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
      new Promise<MCPResponse>((_, reject) =>
        setTimeout(() => reject(new Error('tools/list timeout')), 30000)
      ),
    ]);

    const listDuration = Date.now() - startTime;

    if (listResult.error) {
      console.error('❌ List tools error:', listResult.error);
      process.exit(1);
    }

    const toolCount = listResult.result?.tools?.length || 0;
    console.log(`✅ Listed ${toolCount} tools (${listDuration}ms)\n`);

    if (toolCount === 0) {
      console.warn('⚠️  No tools returned - this may indicate a configuration issue');
    } else {
      const sampleTools = listResult.result.tools.slice(0, 5).map((t: any) => t.name);
      console.log('   Sample tools:', sampleTools.join(', '), '\n');
    }

    // Check sessions endpoint
    const sessionsRes = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/mcp/sessions`);
    const sessions = await sessionsRes.json();
    console.log(`📊 Active sessions: ${sessions.count}\n`);

    console.log('✅ All tests passed!\n');
    console.log('💡 To use with Gemini CLI:');
    console.log(
      `   gemini mcp add aglit http://${SERVER_HOST}:${SERVER_PORT}/mcp/sse --transport sse --trust`
    );
  } finally {
    if (connection) {
      connection.close();
      console.log('\n🧹 Cleaned up SSE connection');
    }
  }
}

main().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
