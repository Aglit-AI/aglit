import fetch from 'node-fetch';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

/**
 * E2E test for Claude Code CLI integration
 * Tests that Claude Code CLI can use browser tools to extract console errors and network endpoints
 */

const BASE_URL = `http://localhost:${process.env.SERVER_PORT || '49217'}`;
const AGENT_ID = 'source-verifier-agent';
const TEST_PAGE_PORT = 9876; // Fixed port to match Claude CLI expectation
// Use 'hidden' to prevent tests from appearing in recent conversations
const TEST_SESSION_ID = 'hidden';

describe('Claude Code CLI Integration', () => {
  let testServer: http.Server;
  let testPageUrl: string;

  // Server verification utility
  const verifyServerAccessible = async (url: string): Promise<boolean> => {
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        timeout: 5000
      });
      return response.ok;
    } catch (error) {
      console.log(`❌ Server verification failed for ${url}:`, (error as Error).message);
      return false;
    }
  };

  // Utility function for agent tool calls with timeout, progress tracking, and better error reporting
  const callAgentTool = async (toolName: string, parameters: any, timeoutMs: number = 60000): Promise<any> => {
    const url = `${BASE_URL}/agents/${AGENT_ID}/tools/execute`;

    console.log(`🔧 Calling tool "${toolName}" with timeout ${timeoutMs}ms`);
    console.log(`📝 Parameters:`, JSON.stringify(parameters, null, 2));

    // Verify test server is accessible before starting Claude CLI
    if (parameters.prompt && parameters.prompt.includes('http://localhost:9876')) {
      console.log('🔍 Verifying test server accessibility...');
      const isAccessible = await verifyServerAccessible('http://localhost:9876/test-page.html');
      if (!isAccessible) {
        throw new Error('Test server at http://localhost:9876 is not accessible. Claude CLI will fail to connect.');
      }
      console.log('✅ Test server verified accessible');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      console.log(`⏰ Timeout reached (${timeoutMs}ms), aborting request to ${toolName}`);
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream' // Support streaming responses
        },
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          params: {
            name: toolName,
            arguments: parameters,
            progressToken: 'claude-cli-test-progress' // Enable progress streaming
          },
          _meta: {
            userId: '3p-integration', // Default user for testing
            stream: true, // Enable SSE streaming for progress updates
            sessionId: TEST_SESSION_ID
          }
        })
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        console.log(`❌ HTTP Error ${response.status}:`, errorText);
        throw new Error(`HTTP ${response.status}: ${errorText}`);
      }

      // Handle streaming responses for progress updates
      const contentType = response.headers.get('content-type');
      if (contentType && contentType.includes('text/event-stream')) {
        console.log('🔄 Streaming response detected, monitoring progress...');

        return new Promise((resolve, reject) => {
          // Node.js fetch doesn't have getReader() - use text() instead
          let finalResult: any = null;

          const processStreamData = async () => {
            try {
              // Real-time streaming processing for Node.js
              if (!response.body) {
                reject(new Error('No response body available for streaming'));
                return;
              }

              let buffer = '';
              const decoder = new TextDecoder();

              // Use node-fetch stream processing
              for await (const chunk of response.body) {
                const text = decoder.decode(chunk as BufferSource, { stream: true });
                buffer += text;

                // Process complete lines
                const lines = buffer.split('\n');
                buffer = lines.pop() || ''; // Keep incomplete line in buffer

                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const data = JSON.parse(line.slice(6));

                      if (data.method === 'notifications/progress') {
                        console.log(`📊 Progress: ${data.params.message} (${data.params.progress}%)`);
                        // Removed verbose JSON logging to fix test issues
                      } else if (data.result) {
                        finalResult = data;
                        console.log(`✅ Tool "${toolName}" completed successfully`);
                        resolve(finalResult);
                        return;
                      } else {
                        console.log(`📨 MCP Message:`, JSON.stringify(data, null, 2));
                      }
                    } catch (e) {
                      // Skip malformed streaming data
                    }
                  }
                }
              }

              // Process any remaining data in buffer after stream ends
              if (buffer && buffer.trim()) {
                const lines = buffer.split('\n');
                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const data = JSON.parse(line.slice(6));
                      if (data.result) {
                        finalResult = data;
                        console.log(`✅ Tool "${toolName}" completed successfully (from buffer)`);
                        break;
                      }
                    } catch (e) {
                      // Skip malformed buffered data
                    }
                  }
                }
              }

              if (finalResult) {
                resolve(finalResult);
              } else {
                reject(new Error('No final result received from streaming response'));
              }
            } catch (error) {
              reject(error);
            }
          };

          processStreamData();
        });
      } else {
        // Non-streaming response
        console.log(`📡 Non-streaming response detected, content-type: ${contentType}`);
        const result = await response.json();
        console.log(`✅ Tool "${toolName}" completed successfully (non-streaming)`);
        console.log(`📊 Non-streaming result:`, JSON.stringify(result, null, 2));
        return result;
      }

    } catch (error: any) {
      clearTimeout(timeoutId);

      if (error.name === 'AbortError') {
        console.log(`🚫 Tool "${toolName}" was aborted due to timeout (${timeoutMs}ms)`);
        throw new Error(`Tool execution timeout after ${timeoutMs}ms`);
      }

      console.log(`💥 Tool "${toolName}" failed:`, error.message);
      throw error;
    }
  };

  // Helper function to find an available port
  const findAvailablePort = (startPort: number = 9876): Promise<number> => {
    return new Promise((resolve, reject) => {
      const tryPort = (port: number) => {
        const testServer = http.createServer();
        testServer.listen(port, 'localhost', () => {
          const actualPort = (testServer.address() as any)?.port || port;
          testServer.close(() => resolve(actualPort));
        });
        testServer.on('error', (err: any) => {
          if (err.code === 'EADDRINUSE') {
            tryPort(port + 1);
          } else {
            reject(err);
          }
        });
      };
      tryPort(startPort);
    });
  };

  // Start local server serving the test HTML page
  const startTestServer = (): Promise<void> => {
    return new Promise(async (resolve, reject) => {
      try {
        const testPagePath = path.join(
          __dirname,
          '../../../../testing/fixtures/test-page.html'
        );
        const testPageContent = fs.readFileSync(testPagePath, 'utf8');

        testServer = http.createServer((req, res) => {
          // Set CORS headers
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

          if (req.method === 'OPTIONS') {
            res.writeHead(200);
            res.end();
            return;
          }

          if (req.url === '/test-page.html' || req.url === '/') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(testPageContent);
          } else {
            // For any other requests (including our test endpoints), return 404
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Not found', url: req.url }));
          }
        });

        testServer.listen(TEST_PAGE_PORT, 'localhost', () => {
          testPageUrl = `http://localhost:${TEST_PAGE_PORT}/test-page.html`;
          console.log(`🌐 Test server started at ${testPageUrl} (fixed port: ${TEST_PAGE_PORT})`);
          resolve();
        });

        testServer.on('error', (error: any) => {
          if (error.code === 'EADDRINUSE') {
            console.log(`⚠️ Port ${TEST_PAGE_PORT} is in use, trying to close existing server...`);
            // Try to kill any process using the port
            require('child_process').exec(`lsof -ti :${TEST_PAGE_PORT} | xargs kill -9`, () => {
              setTimeout(() => {
                testServer.listen(TEST_PAGE_PORT, 'localhost', () => {
                  testPageUrl = `http://localhost:${TEST_PAGE_PORT}/test-page.html`;
                  console.log(`🌐 Test server started at ${testPageUrl} (fixed port: ${TEST_PAGE_PORT})`);
                  resolve();
                });
              }, 1000);
            });
          } else {
            reject(error);
          }
        });
      } catch (error) {
        reject(error);
      }
    });
  };

  // Stop the test server
  const stopTestServer = (): Promise<void> => {
    return new Promise((resolve) => {
      if (testServer) {
        testServer.close(() => {
          console.log('🛑 Test server stopped');
          resolve();
        });
      } else {
        resolve();
      }
    });
  };

  beforeAll(async () => {
    await startTestServer();
  }, 30000);

  afterAll(async () => {
    await stopTestServer();
  }, 10000);

  test('Claude Code CLI can extract console errors and network endpoints via browser automation', async () => {
    console.log('🧪 Testing Claude Code CLI browser integration...');

    // Use Claude Code CLI to extract error message and endpoint via browser automation
    console.log('📝 Asking Claude Code to extract console error and network endpoint');

    const prompt = `Navigate to ${testPageUrl} using your browser tools to analyze the page behavior:

1. Visit the page at ${testPageUrl}
2. Check the browser console for any logged error messages
3. Monitor network requests to see what API endpoints are being called
4. Report what error codes and endpoint URLs you observe

Please navigate to the page and tell me what error messages are logged and what network calls are made.`;

    // Monitor test server health during Claude CLI execution
    const serverHealthInterval = setInterval(async () => {
      try {
        const healthResponse = await fetch(testPageUrl, { method: 'HEAD', timeout: 5000 });
        if (!healthResponse.ok) {
          console.log(`⚠️ Server health check failed: ${healthResponse.status}`);
        }
      } catch (error) {
        console.log(`❌ Server health check error: ${(error as Error).message}`);
      }
    }, 30000); // Check every 30 seconds

    let claudeCodeResult;
    try {
      // Call with 5 minute timeout - Claude CLI takes 3.4+ minutes for complete browser analysis:
      // - Starting browser session, navigating to page
      // - Analyzing page content and structure
      // - Capturing console logs and network requests
      // - Processing JavaScript execution and DOM updates
      // - Running AI analysis on captured data
      // - Generating comprehensive response
      claudeCodeResult = await callAgentTool('claude_code', {
        prompt: prompt,
        workingDirectory: process.env.HOME || process.env.USERPROFILE || '~' // Run from home directory to avoid project-specific debugging
      }, 300000);

      console.log('📊 Full Claude Code result:', JSON.stringify(claudeCodeResult, null, 2));

      expect(claudeCodeResult.result).toBeDefined();

      // Extract text from MCP format response
      const responseText = claudeCodeResult.result.content?.[0]?.text || '';
      console.log('📄 Claude Code response text:', responseText);

      // Verify the response contains the expected error code (now with multiple patterns)
      const errorPatterns = [
        /error.*12345|12345.*error/i,
        /immediate.*12345/i,
        /delayed.*12345/i,
        /final.*12345/i
      ];

      const foundError = errorPatterns.some(pattern => pattern.test(responseText));
      expect(foundError).toBe(true);
      console.log('✅ Error "12345" patterns found in Claude Code response');

      // Verify the response contains the expected endpoint
      expect(responseText.toLowerCase()).toMatch(/api.*random-endpoint-xyz789|random-endpoint-xyz789/);
      console.log('✅ Endpoint "random-endpoint-xyz789" found in Claude Code response');

      console.log('🎉 Claude Code CLI browser integration test completed successfully!');

      // Clean up server health monitoring
      clearInterval(serverHealthInterval);

    } catch (error: any) {
      console.log('💥 Test failed with error:', error.message);
      console.log('🔍 Error details:', error);

      // Clean up server health monitoring
      clearInterval(serverHealthInterval);

      if (claudeCodeResult) {
        console.log('📊 Partial Claude Code result before failure:', JSON.stringify(claudeCodeResult, null, 2));
      }

      throw error;
    }
  }, 330000); // 5.5 minute test timeout (longer than 5 minute tool timeout to capture abort)

  test('Test page is accessible', async () => {
    // Simple sanity check that our test server is working
    const response = await fetch(testPageUrl);
    expect(response.ok).toBe(true);

    const content = await response.text();
    expect(content).toContain('error 12345');
    expect(content).toContain('random-endpoint-xyz789');

    console.log('✅ Test page is accessible and contains expected content');
  }, 10000);
});
