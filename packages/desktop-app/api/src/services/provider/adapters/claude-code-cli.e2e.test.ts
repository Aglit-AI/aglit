import fetch from 'node-fetch';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { executeTool } from '@aglit-ai/sdk';

/**
 * E2E test for Claude Code CLI integration
 * Tests that Claude Code CLI can use browser tools to extract console errors and network endpoints
 */

const BASE_URL = `http://localhost:${process.env.SERVER_PORT || '49217'}`;
const AGENT_ID = 'source-verifier-agent';
const TEST_PAGE_PORT = 9876; // Fixed port to match Claude CLI expectation
// Use 'hidden' to prevent tests from appearing in recent conversations
const TEST_SESSION_ID = 'hidden';
const FIXTURE_PATH = path.join(__dirname, '../../../../testing/fixtures/test-page.html');

describe('Claude Code CLI Integration', () => {
  let testServer: http.Server;
  let testPageUrl: string;
  let serverAvailable = false;

  // Server verification utility
  const verifyServerAccessible = async (url: string): Promise<boolean> => {
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        timeout: 5000,
      });
      return response.ok;
    } catch (error) {
      console.log(`❌ Server verification failed for ${url}:`, (error as Error).message);
      return false;
    }
  };

  // Utility function for agent tool calls with timeout, progress tracking, and better error reporting
  const callAgentTool = async (
    toolName: string,
    parameters: any,
    timeoutMs: number = 60000,
    options?: { reason?: string }
  ): Promise<any> => {
    console.log(`🔧 Calling tool "${toolName}" with timeout ${timeoutMs}ms`);
    console.log(`📝 Parameters:`, JSON.stringify(parameters, null, 2));

    // Verify test server is accessible before starting Claude CLI
    if (parameters.prompt && parameters.prompt.includes('http://localhost:9876')) {
      console.log('🔍 Verifying test server accessibility...');
      const isAccessible = await verifyServerAccessible('http://localhost:9876/test-page.html');
      if (!isAccessible) {
        throw new Error(
          'Test server at http://localhost:9876 is not accessible. Claude CLI will fail to connect.'
        );
      }
      console.log('✅ Test server verified accessible');
    }

    try {
      const { data: result } = await executeTool({
        agentId: AGENT_ID,
        request: {
          jsonrpc: '2.0',
          id: 1,
          params: {
            name: toolName,
            arguments: {
              ...parameters,
              x_aglit_ai_tool_reason: options?.reason || `E2E Test: ${toolName}`,
            },
          },
          _meta: {
            userId: '3p-integration',
            stream: false,
            sessionId: TEST_SESSION_ID,
          },
        },
        timeoutMs,
      });

      if (result?.error) {
        throw new Error(result.error?.message || JSON.stringify(result.error));
      }
      return result;
    } catch (error: any) {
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

  const tryFreePort = (port: number): Promise<void> =>
    new Promise(resolve => {
      if (process.platform === 'win32') {
        const cmd = [
          'powershell -NoProfile -Command',
          `"Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue |`,
          'Select-Object -First 1 -ExpandProperty OwningProcess |',
          'ForEach-Object { Stop-Process -Id $_ -Force }"',
        ].join(' ');
        exec(cmd, () => resolve());
      } else {
        exec(`lsof -ti :${port} | xargs kill -9`, () => resolve());
      }
    });

  // Start local server serving the test HTML page
  const startTestServer = (): Promise<void> => {
    return new Promise((resolve, reject) => {
      try {
        const testPageContent = fs.readFileSync(FIXTURE_PATH, 'utf8');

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
            void tryFreePort(TEST_PAGE_PORT).finally(() => {
              setTimeout(() => {
                testServer.listen(TEST_PAGE_PORT, 'localhost', () => {
                  testPageUrl = `http://localhost:${TEST_PAGE_PORT}/test-page.html`;
                  console.log(
                    `🌐 Test server started at ${testPageUrl} (fixed port: ${TEST_PAGE_PORT})`
                  );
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
    return new Promise(resolve => {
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
    if (!fs.existsSync(FIXTURE_PATH)) {
      console.log(`⚠️ Missing fixture: ${FIXTURE_PATH} - skipping Claude CLI tests`);
      serverAvailable = false;
      return;
    }
    await startTestServer();
    serverAvailable = true;
  }, 30000);

  afterAll(async () => {
    await stopTestServer();
  }, 10000);

  test('Claude Code CLI can extract console errors and network endpoints via browser automation', async () => {
    if (!serverAvailable) return;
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
      claudeCodeResult = await callAgentTool(
        'claude_code',
        {
          prompt: prompt,
          workingDirectory: process.env.HOME || process.env.USERPROFILE || '~', // Run from home directory to avoid project-specific debugging
        },
        300000
      );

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
        /final.*12345/i,
      ];

      const foundError = errorPatterns.some(pattern => pattern.test(responseText));
      expect(foundError).toBe(true);
      console.log('✅ Error "12345" patterns found in Claude Code response');

      // Verify the response contains the expected endpoint
      expect(responseText.toLowerCase()).toMatch(
        /api.*random-endpoint-xyz789|random-endpoint-xyz789/
      );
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
        console.log(
          '📊 Partial Claude Code result before failure:',
          JSON.stringify(claudeCodeResult, null, 2)
        );
      }

      throw error;
    }
  }, 330000); // 5.5 minute test timeout (longer than 5 minute tool timeout to capture abort)

  test('Test page is accessible', async () => {
    if (!serverAvailable || !testPageUrl) {
      console.log('⚠️ Test server unavailable - skipping');
      return;
    }
    // Simple sanity check that our test server is working
    const response = await fetch(testPageUrl);
    expect(response.ok).toBe(true);

    const content = await response.text();
    expect(content).toContain('error 12345');
    expect(content).toContain('random-endpoint-xyz789');

    console.log('✅ Test page is accessible and contains expected content');
  }, 10000);
});
