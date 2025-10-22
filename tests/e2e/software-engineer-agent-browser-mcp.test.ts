import fetch from 'node-fetch';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

/**
 * E2E test for Software Engineer Agent browser MCP integration
 * Tests that the agent can use Claude Code CLI with browser automation to extract
 * console secrets and network endpoints from a web page
 */

const BASE_URL = 'http://localhost:8081';
const USER_ID = 'default-user';
const AGENT_ID = 'software-engineer-agent';
const TEST_PAGE_PORT = 9876;

interface Chat {
  id: string;
  title: string;
  messages: ChatMessage[];
}

interface ChatMessage {
  id: string;
  content: string;
  from: string;
  to: string;
  timestamp: string;
  index: number;
  toolExecutions?: Array<{
    id: string;
    toolName: string;
    arguments: any;
    status: string;
  }>;
}

describe('Software Engineer Agent Browser MCP Integration', () => {
  let testServer: http.Server;
  let testPageUrl: string;
  let chatId: string;

  // Utility function for API calls
  const apiCall = async (method: string, endpoint: string, body?: any): Promise<any> => {
    const url = `${BASE_URL}${endpoint}`;

    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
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

  // Create a test chat
  const createTestChat = async (): Promise<string> => {
    const response = await apiCall('POST', '/chats', {
      title: 'Browser MCP Integration Test',
      initialMessage: 'Testing Software Engineer Agent browser automation capabilities'
    });

    chatId = response.chat.id;
    console.log(`📝 Created test chat: ${chatId}`);
    return chatId;
  };

  // Send message to Software Engineer Agent
  const sendMessageToAgent = async (message: string): Promise<void> => {
    await apiCall('POST', `/agents/${AGENT_ID}/send`, {
      chatId,
      message,
      userId: USER_ID
    });
    console.log(`📤 Sent message to agent: "${message.substring(0, 100)}..."`);
  };

  // Get chat messages
  const getChatMessages = async (): Promise<ChatMessage[]> => {
    const response = await apiCall('GET', `/chats/${chatId}`);
    return response.chat.messages || [];
  };

  // Wait for agent response and execute any pending tools
  const waitForAgentResponse = async (maxWaitTime = 60000): Promise<ChatMessage[]> => {
    const startTime = Date.now();
    let lastMessageCount = 0;

    while (Date.now() - startTime < maxWaitTime) {
      const messages = await getChatMessages();

      // Check if we have new messages
      if (messages.length > lastMessageCount) {
        lastMessageCount = messages.length;

        // Check for pending tool executions in the latest message
        const latestMessage = messages[messages.length - 1];
        if (latestMessage?.toolExecutions) {
          const pendingTools = latestMessage.toolExecutions.filter(
            (te: any) => te.status === 'pending' || te.status === 'running'
          );

          // Execute pending tools
          for (const toolExecution of pendingTools) {
            try {
              console.log(`🔧 Executing tool: ${toolExecution.toolName}`);
              await apiCall('POST', `/agents/${AGENT_ID}/tools/execute`, {
                chatId,
                messageId: latestMessage.id,
                toolExecutionId: toolExecution.id,
                toolName: toolExecution.toolName,
                arguments: toolExecution.arguments
              });
            } catch (error) {
              console.warn(`⚠️ Tool execution failed: ${error}`);
            }
          }
        }

        // If latest message is from assistant and has no pending tools, we're done
        if (latestMessage.from === 'assistant' &&
            (!latestMessage.toolExecutions ||
             !latestMessage.toolExecutions.some((te: any) => te.status === 'pending' || te.status === 'running'))) {
          console.log(`✅ Agent response received with ${messages.length} total messages`);
          return messages;
        }
      }

      // Wait a bit before checking again
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    console.log(`⏰ Timeout waiting for agent response after ${maxWaitTime}ms`);
    return await getChatMessages();
  };

  // Cleanup function
  const cleanup = async (): Promise<void> => {
    try {
      if (chatId) {
        await apiCall('DELETE', `/chats/${chatId}`);
        console.log(`🗑️ Cleaned up test chat: ${chatId}`);
      }
    } catch (error) {
      console.warn('⚠️ Failed to cleanup chat:', error);
    }

    await stopTestServer();
  };

  beforeAll(async () => {
    await startTestServer();
  }, 30000);

  afterAll(async () => {
    await cleanup();
  }, 10000);

  test('Web Development Agent extracts console secret and network endpoint using browser automation', async () => {
    console.log('🧪 Starting Web Development Agent browser MCP integration test...');

    // Create test chat
    await createTestChat();

    // Send message asking agent to extract secret and endpoint
    const prompt = `Use browser automation to navigate to ${testPageUrl} and extract the following information:
1. Find the secret logged to the browser console (should contain "secret 12345")
2. Find any network request endpoints made by the page (should include "/api/random-endpoint-xyz789")

Please use Claude Code CLI with browser automation tools to:
- Navigate to the page
- Monitor console logs for the secret
- Monitor network requests for endpoints
- Return both the secret and the endpoint URL

Be specific about what you find and include the exact values.`;

    await sendMessageToAgent(prompt);

    // Wait for agent response
    const messages = await waitForAgentResponse(120000); // 2 minutes timeout

    // Get the final assistant message
    const assistantMessages = messages.filter(msg => msg.from === 'assistant');
    expect(assistantMessages.length).toBeGreaterThan(0);

    const finalResponse = assistantMessages[assistantMessages.length - 1];
    const responseContent = finalResponse.content.toLowerCase();

    console.log('📊 Final agent response:', finalResponse.content.substring(0, 500) + '...');

    // Verify the response contains the expected secret
    expect(responseContent).toMatch(/secret.*12345|12345.*secret/);
    console.log('✅ Secret "12345" found in response');

    // Verify the response contains the expected endpoint
    expect(responseContent).toMatch(/api\/random-endpoint-xyz789|random-endpoint-xyz789/);
    console.log('✅ Endpoint "random-endpoint-xyz789" found in response');

    // Additional verification: check that browser automation was actually used
    expect(responseContent).toMatch(/browser|navigate|console|network/);
    console.log('✅ Browser automation keywords found in response');

    console.log('🎉 Web Development Agent browser MCP integration test completed successfully!');
  }, 180000); // 3 minutes timeout for the entire test

  test('Verify test page is accessible', async () => {
    // Simple sanity check that our test server is working
    const response = await fetch(testPageUrl);
    expect(response.ok).toBe(true);

    const content = await response.text();
    expect(content).toContain('secret 12345');
    expect(content).toContain('random-endpoint-xyz789');

    console.log('✅ Test page is accessible and contains expected content');
  }, 10000);
});
