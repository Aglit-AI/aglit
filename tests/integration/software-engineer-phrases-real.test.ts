import fetch from 'node-fetch';
import { TestHarness } from './helpers/tool-test-harness';

/**
 * REAL E2E Test for Software Engineer Agent Example Phrases
 * This actually executes the example phrases and verifies tools are called
 */

const harness = new TestHarness();
const BASE_URL = harness.baseUrl; // Dev/prod port derived from SERVER_PORT/PORT
const USER_ID = 'test-user';
const AGENT_ID = 'software-engineer-agent';

interface ChatMessage {
  id: string;
  content: string;
  from: string;
  to: string;
  toolExecutions?: Array<{
    id: string;
    toolName: string;
    arguments: any;
    status: string;
    result?: any;
  }>;
}

// Utility functions
const apiCall = async (method: string, endpoint: string, body?: any): Promise<any> => {
  const url = `${BASE_URL}${endpoint}`;
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }

  return await response.json();
};

const createTestChat = async (title: string): Promise<string> => {
  const response = await apiCall('POST', '/chats', {
    title,
    initialMessage: `E2E Test: ${title}`,
  });
  const chatId = response.chat.id;
  console.log(`📝 Created chat: ${chatId}`);
  return chatId;
};

const sendMessage = async (chatId: string, message: string): Promise<void> => {
  await apiCall('POST', `/agents/${AGENT_ID}/send`, {
    chatId,
    message,
    userId: USER_ID,
  });
  console.log(`📤 Sent: "${message.substring(0, 80)}..."`);
};

const getChatMessages = async (chatId: string): Promise<ChatMessage[]> => {
  const response = await apiCall('GET', `/chats/${chatId}`);
  return response.chat.messages || [];
};

const waitForResponse = async (chatId: string, maxWait: number = 60000): Promise<ChatMessage[]> => {
  const startTime = Date.now();
  let lastCount = 0;

  while (Date.now() - startTime < maxWait) {
    const messages = await getChatMessages(chatId);

    if (messages.length > lastCount) {
      lastCount = messages.length;
      const latest = messages[messages.length - 1];

      // Check if response is complete (no pending tools)
      if (latest.from === 'assistant' &&
          (!latest.toolExecutions ||
           !latest.toolExecutions.some((te: any) => te.status === 'pending' || te.status === 'running'))) {
        return messages;
      }
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  return await getChatMessages(chatId);
};

const cleanup = async (chatId: string): Promise<void> => {
  try {
    await apiCall('DELETE', `/chats/${chatId}`);
    console.log(`🗑️  Cleaned up chat: ${chatId}`);
  } catch (error) {
    console.warn('⚠️  Failed to cleanup:', error);
  }
};

beforeAll(async () => {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error(`Server not available at ${harness.baseUrl}. Start desktop app before running.`);
  }
});

describe('Software Engineer Agent - Real E2E Example Phrases', () => {
  jest.setTimeout(120000); // 2 minutes per test

  test('Phrase 1: Make a potato themed website and open it', async () => {
    console.log('\n🥔 Testing: Make a potato themed website and open it\n');

    const chatId = await createTestChat('Potato Website E2E');

    try {
      await sendMessage(chatId, 'Make a potato themed website and open it');

      const messages = await waitForResponse(chatId, 90000);

      // Extract all tool calls
      const toolsCalled = new Set<string>();
      messages.forEach((msg: ChatMessage) => {
        msg.toolExecutions?.forEach((te: any) => {
          toolsCalled.add(te.toolName);
        });
      });

      console.log(`\n   Tools called: ${Array.from(toolsCalled).join(', ')}`);

      // Verify terminal tools were used (to create the website)
      const hasTerminalTools = Array.from(toolsCalled).some(tool =>
        tool.startsWith('p1_terminal_')
      );

      // Verify browser tools were used (to open it)
      const hasBrowserTools = Array.from(toolsCalled).some(tool =>
        tool.startsWith('p1_browser_')
      );

      console.log(`   ✓ Terminal tools used: ${hasTerminalTools}`);
      console.log(`   ✓ Browser tools used: ${hasBrowserTools}`);

      expect(toolsCalled.size).toBeGreaterThan(0);
      expect(hasTerminalTools || hasBrowserTools).toBe(true);

      console.log('\n✅ Potato website test completed\n');
    } finally {
      await cleanup(chatId);
    }
  });

  test('Phrase 2: Simple test - list files in current directory', async () => {
    console.log('\n📁 Testing: Simple terminal command\n');

    const chatId = await createTestChat('Simple Terminal Test');

    try {
      await sendMessage(chatId, 'Use the terminal to list files in the current directory');

      const messages = await waitForResponse(chatId, 30000);

      // Extract all tool calls
      const toolsCalled = new Set<string>();
      messages.forEach((msg: ChatMessage) => {
        msg.toolExecutions?.forEach((te: any) => {
          toolsCalled.add(te.toolName);
          console.log(`   Tool: ${te.toolName} - Status: ${te.status}`);
        });
      });

      console.log(`\n   Total tools called: ${toolsCalled.size}`);

      // Verify terminal tools were used
      const hasTerminalOpen = toolsCalled.has('p1_terminal_open_terminal');
      const hasTerminalType = toolsCalled.has('p1_terminal_type');
      const hasTerminalFileWrite = toolsCalled.has('p1_terminal_file_write');
      const hasTerminalFileUpdate = toolsCalled.has('p1_terminal_file_update');
      const hasTerminalView = toolsCalled.has('p1_terminal_view_terminal');

      console.log(`   ✓ Open terminal: ${hasTerminalOpen}`);
      console.log(`   ✓ Type in terminal: ${hasTerminalType}`);
      console.log(`   ✓ File write: ${hasTerminalFileWrite}`);
      console.log(`   ✓ File update: ${hasTerminalFileUpdate}`);
      console.log(`   ✓ View terminal: ${hasTerminalView}`);

      expect(toolsCalled.size).toBeGreaterThan(0);
      expect(
        hasTerminalOpen ||
          hasTerminalType ||
          hasTerminalFileWrite ||
          hasTerminalFileUpdate ||
          hasTerminalView
      ).toBe(true);

      console.log('\n✅ Terminal test completed\n');
    } finally {
      await cleanup(chatId);
    }
  });
});
