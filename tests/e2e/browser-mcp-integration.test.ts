import fetch from 'node-fetch';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

/**
 * E2E test for browser MCP integration
 * Tests that browser tools can extract console secrets and network endpoints
 */

const BASE_URL = 'http://localhost:8081';
const AGENT_ID = 'web-development-agent-claude';
const TEST_PAGE_PORT = 9876;

describe('Browser MCP Integration', () => {
  let testServer: http.Server;
  let testPageUrl: string;

  // Utility function for agent tool calls
  const callAgentTool = async (toolName: string, parameters: any): Promise<any> => {
    const url = `${BASE_URL}/agents/${AGENT_ID}/tools/execute`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        params: {
          name: toolName,
          arguments: parameters
        },
        _meta: {
          userId: '3p-integration', // Default user for testing
        }
      })
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    }

    return await response.json();
  };

  // Start local server serving the test HTML page
  const startTestServer = (): Promise<void> => {
    return new Promise((resolve, reject) => {
      const testPagePath = path.join(__dirname, '../fixtures/test-page.html');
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

      testServer.listen(TEST_PAGE_PORT, () => {
        testPageUrl = `http://localhost:${TEST_PAGE_PORT}/test-page.html`;
        console.log(`🌐 Test server started at ${testPageUrl}`);
        resolve();
      });

      testServer.on('error', reject);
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
    console.log('🧪 Testing Claude Code CLI browser MCP integration...');

    // Use Claude Code CLI to extract error message and endpoint via browser automation
    console.log('📝 Asking Claude Code to extract console error and network endpoint');

    const prompt = `Navigate to ${testPageUrl} using your browser tools to analyze the page behavior:

1. Visit the page at ${testPageUrl}
2. Check the browser console for any logged error messages
3. Monitor network requests to see what API endpoints are being called
4. Report what error codes and endpoint URLs you observe

Please navigate to the page and tell me what error messages are logged and what network calls are made.`;

    const claudeCodeResult = await callAgentTool('claude_code', {
      prompt: prompt,
      workingDirectory: '/Users/allen/Projects/enterprise-desktop'
    });

    expect(claudeCodeResult.result).toBeDefined();
    console.log('📊 Full Claude Code result:', JSON.stringify(claudeCodeResult, null, 2));

    // Extract text from MCP format response
    const responseText = claudeCodeResult.result.content?.[0]?.text || '';

    // Verify the response contains the expected error code
    expect(responseText.toLowerCase()).toMatch(/error.*12345|12345.*error/);
    console.log('✅ Error "12345" found in Claude Code response');

    // Verify the response contains the expected endpoint
    expect(responseText.toLowerCase()).toMatch(/api.*random-endpoint-xyz789|random-endpoint-xyz789/);
    console.log('✅ Endpoint "random-endpoint-xyz789" found in Claude Code response');

    console.log('🎉 Claude Code CLI browser MCP integration test completed successfully!');
  }, 120000); // 2 minute timeout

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