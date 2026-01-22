/// <reference types="jest" />
/**
 * MCP SSE Router E2E Tests
 *
 * Tests SSE connection, tools/list, and tool execution.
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
    const pendingRequests: Map<
      number,
      { resolve: (r: MCPResponse) => void; reject: (e: Error) => void }
    > = new Map();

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

          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';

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
              try {
                const parsed = JSON.parse(data);
                events.emit('message', parsed);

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

describe('MCP SSE Router E2E Tests', () => {
  let connection: SSEConnection | null = null;

  afterEach(() => {
    if (connection) {
      connection.close();
      connection = null;
    }
  });

  it('should pass health check', async () => {
    const healthRes = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/mcp/health`);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
  });

  it('should connect to SSE endpoint', async () => {
    connection = await makeSSEConnection(AGENT_ID);
    expect(connection.sessionId).toBeTruthy();
    console.log(`✅ SSE connected, session: ${connection.sessionId}`);
  });

  it('should list tools via MCP protocol', async () => {
    connection = await makeSSEConnection(AGENT_ID);

    await new Promise(r => setTimeout(r, 200));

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

    expect(listResult.error).toBeUndefined();

    const toolCount = listResult.result?.tools?.length || 0;
    console.log(`✅ Listed ${toolCount} tools (${listDuration}ms)`);

    if (toolCount === 0) {
      console.warn('⚠️  No tools returned - this may indicate a configuration issue');
    } else {
      const sampleTools = listResult.result.tools.slice(0, 5).map((t: any) => t.name);
      console.log('   Sample tools:', sampleTools.join(', '));
    }

    expect(toolCount).toBeGreaterThan(0);
  });

  it('should show active sessions', async () => {
    connection = await makeSSEConnection(AGENT_ID);

    const sessionsRes = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/mcp/sessions`);
    const sessions = await sessionsRes.json();
    console.log(`📊 Active sessions: ${sessions.count}`);
    expect(sessions.count).toBeGreaterThanOrEqual(1);
  });
});
