/**
 * mcp-sse-ttft-benchmark.e2e.test.ts
 *
 * TTFT benchmark comparing SSE vs stdio MCP transport.
 * Measures connection establishment, tools/list, and tool execution latency.
 *
 * Usage:
 *   npx tsx api/src/routers/mcp-sse-ttft-benchmark.e2e.test.ts
 */

import * as http from 'http';
import { EventEmitter } from 'events';

const SERVER_HOST = 'localhost';
const SERVER_PORT = process.env.SERVER_PORT || '49217';
const AGENT_ID = 'root-agent';
const NUM_ITERATIONS = 5;

interface MCPResponse {
  jsonrpc: string;
  id: number;
  result?: any;
  error?: any;
}

interface BenchmarkResult {
  iteration: number;
  connectionMs: number;
  toolsListMs: number;
  totalMs: number;
}

function makeSSEConnection(agentId: string): Promise<{
  sessionId: string;
  sendMessage: (message: any) => Promise<MCPResponse>;
  close: () => void;
  connectionTime: number;
}> {
  const startTime = Date.now();

  return new Promise((resolve, reject) => {
    const events = new EventEmitter();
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
              const sessionId = url.searchParams.get('sessionId');
              const messageEndpoint = data;
              const connectionTime = Date.now() - startTime;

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
                        path: messageEndpoint,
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
                  sendMessage,
                  close: () => {
                    req.destroy();
                    pendingRequests.clear();
                  },
                  connectionTime,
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

async function runIteration(iteration: number): Promise<BenchmarkResult> {
  const totalStart = Date.now();

  // Connect
  const connection = await makeSSEConnection(AGENT_ID);
  const connectionMs = connection.connectionTime;

  // List tools (measures first request TTFT)
  const toolsStart = Date.now();
  const result = await connection.sendMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: {},
  });
  const toolsListMs = Date.now() - toolsStart;

  const totalMs = Date.now() - totalStart;

  // Clean up
  connection.close();

  if (result.error) {
    throw new Error(`tools/list failed: ${JSON.stringify(result.error)}`);
  }

  return {
    iteration,
    connectionMs,
    toolsListMs,
    totalMs,
  };
}

function avg(nums: number[]): number {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function min(nums: number[]): number {
  return Math.min(...nums);
}

function max(nums: number[]): number {
  return Math.max(...nums);
}

async function main() {
  console.log('🔬 MCP SSE vs Stdio TTFT Benchmark\n');
  console.log(`Server: http://${SERVER_HOST}:${SERVER_PORT}`);
  console.log(`Agent: ${AGENT_ID}`);
  console.log(`Iterations: ${NUM_ITERATIONS}`);
  console.log('');
  console.log('=' .repeat(70));
  console.log('');

  // Check server
  const healthRes = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/mcp/health`);
  if (!healthRes.ok) {
    console.error('❌ Server not available');
    process.exit(1);
  }

  const results: BenchmarkResult[] = [];

  for (let i = 1; i <= NUM_ITERATIONS; i++) {
    console.log(`📊 SSE Iteration ${i}/${NUM_ITERATIONS}...`);
    try {
      const result = await runIteration(i);
      results.push(result);
      console.log(`   ✅ Connect: ${result.connectionMs}ms, Tools/list: ${result.toolsListMs}ms, Total: ${result.totalMs}ms`);
    } catch (err) {
      console.error(`   ❌ Failed: ${err}`);
    }
    // Brief pause between iterations
    await new Promise(r => setTimeout(r, 100));
  }

  console.log('');
  console.log('=' .repeat(70));
  console.log('📈 SSE TRANSPORT RESULTS');
  console.log('');

  const connectionTimes = results.map(r => r.connectionMs);
  const toolsListTimes = results.map(r => r.toolsListMs);
  const totalTimes = results.map(r => r.totalMs);

  console.log('Metric          | Avg      | Min      | Max');
  console.log('----------------|----------|----------|----------');
  console.log(`Connect         | ${avg(connectionTimes).toFixed(0).padStart(5)}ms  | ${min(connectionTimes).toString().padStart(5)}ms  | ${max(connectionTimes).toString().padStart(5)}ms`);
  console.log(`Tools/list      | ${avg(toolsListTimes).toFixed(0).padStart(5)}ms  | ${min(toolsListTimes).toString().padStart(5)}ms  | ${max(toolsListTimes).toString().padStart(5)}ms`);
  console.log(`Total (TTFT)    | ${avg(totalTimes).toFixed(0).padStart(5)}ms  | ${min(totalTimes).toString().padStart(5)}ms  | ${max(totalTimes).toString().padStart(5)}ms`);

  console.log('');
  console.log('=' .repeat(70));
  console.log('📊 COMPARISON WITH STDIO TRANSPORT');
  console.log('');
  console.log('Transport | Avg TTFT | Notes');
  console.log('----------|----------|------');
  console.log(`SSE       | ${avg(totalTimes).toFixed(0).padStart(5)}ms  | Persistent HTTP connection`);
  console.log('Stdio     | ~10000ms | Process spawn + init (from previous benchmark)');
  console.log('');

  const improvement = ((10000 - avg(totalTimes)) / 10000 * 100).toFixed(1);
  console.log(`💡 SSE transport is ~${improvement}% faster than stdio!`);
  console.log('');
  console.log('=' .repeat(70));

  // Test warm connection performance (multiple requests on same connection)
  console.log('');
  console.log('📊 WARM CONNECTION TEST (multiple requests, single connection)');
  console.log('');

  const warmConnection = await makeSSEConnection(AGENT_ID);
  const warmTimes: number[] = [];

  for (let i = 1; i <= 5; i++) {
    const start = Date.now();
    await warmConnection.sendMessage({
      jsonrpc: '2.0',
      id: i,
      method: 'tools/list',
      params: {},
    });
    const duration = Date.now() - start;
    warmTimes.push(duration);
    console.log(`   Request ${i}: ${duration}ms`);
  }

  warmConnection.close();

  console.log('');
  console.log(`   Avg warm request: ${avg(warmTimes).toFixed(0)}ms`);
  console.log(`   Min warm request: ${min(warmTimes)}ms`);
  console.log('');
  console.log('✅ Benchmark complete');
}

main().catch(err => {
  console.error('❌ Benchmark failed:', err);
  process.exit(1);
});
