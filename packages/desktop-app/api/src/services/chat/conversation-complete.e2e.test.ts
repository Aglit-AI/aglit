import fetch from 'node-fetch';
import { executeTool } from '@aglit-ai/sdk';

/**
 * Simple API test to check if conversation ends with p1_system respond_to_user action
 */

const BASE_URL = 'http://localhost:8081';
const USER_ID = 'default-user';
const AGENT_ID = 'default-agent';

// Jest test wrapper for the integration test class

interface Chat {
  id: string;
  title: string;
  messages: ChatMessage[];
}

interface ChatMessage {
  id: string;
  content: string;
  from: string;
  toolExecutions?: ToolExecution[];
}

interface ToolExecution {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: string;
}

class ConversationCompleteTest {
  private chatId: string = '';

  private async apiCall(method: string, endpoint: string, body?: any): Promise<any> {
    const url = `${BASE_URL}${endpoint}`;
    console.log(`${method} ${endpoint}`);

    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return await response.json();
  }

  private async createChat(): Promise<void> {
    const response = await this.apiCall('POST', '/chats', {
      title: 'Conversation Complete Test',
      initialMessage: 'Test conversation',
    });

    this.chatId = response.chat.id;
    console.log(`Created chat: ${this.chatId}`);
  }

  private async sendMessage(content: string): Promise<void> {
    console.log(`Sending: "${content}"`);

    await this.apiCall('POST', `/agents/${AGENT_ID}/send`, {
      chatId: this.chatId,
      message: content,
      userId: USER_ID,
    });
  }

  private async getChat(): Promise<Chat> {
    const response = await this.apiCall('GET', `/chats/${this.chatId}`);
    return response.chat;
  }

  private async executeTools(chat: Chat): Promise<void> {
    const lastMessage = chat.messages[chat.messages.length - 1];

    if (!lastMessage?.toolExecutions) return;

    const pendingTools = lastMessage.toolExecutions.filter(
      te => te.status === 'pending' || te.status === 'running'
    );

    const toolReason = 'Test: Execute pending tool';
    for (const tool of pendingTools) {
      console.log(`Executing tool: ${tool.toolName}`);

      const { data: payload } = await executeTool({
        agentId: AGENT_ID,
        request: {
          params: {
            name: tool.toolName,
            arguments: {
              ...(tool.arguments || {}),
              x_aglit_ai_tool_reason: toolReason,
            },
          },
          _meta: {
            sessionId: this.chatId,
            chatId: this.chatId,
            messageId: lastMessage.id,
            toolExecutionId: tool.id,
          },
        },
      });

      if (payload?.error) {
        throw new Error(payload.error.message || JSON.stringify(payload.error));
      }
    }
  }

  private checkConversationComplete(chat: Chat): boolean {
    for (const message of chat.messages) {
      if (message.toolExecutions) {
        const hasConversationComplete = message.toolExecutions.some(
          te => te.toolName === 'p1_system' && te.arguments?.action === 'respond_to_user'
        );
        if (hasConversationComplete) {
          console.log('✅ Found p1_system respond_to_user action');
          return true;
        }
      }
    }
    console.log('❌ No p1_system respond_to_user action found');
    return false;
  }

  async run(): Promise<boolean> {
    console.log('🚀 Testing p1_system respond_to_user action');

    try {
      // Create chat and send message
      await this.createChat();
      await this.sendMessage(
        'Please complete this conversation using p1_system action "respond_to_user"'
      );

      // Wait and monitor for tools
      for (let i = 0; i < 10; i++) {
        await new Promise(resolve => setTimeout(resolve, 3000));

        const chat = await this.getChat();
        await this.executeTools(chat);

        if (this.checkConversationComplete(chat)) {
          return true;
        }
      }

      return false;
    } catch (error) {
      console.error('Test failed:', error);
      return false;
    }
  }
}

// Jest test suite
describe('Conversation Complete Integration', () => {
  it('should have a ConversationCompleteTest class', () => {
    const test = new ConversationCompleteTest();
    expect(test).toBeDefined();
    expect(typeof test.run).toBe('function');
  });
});

// Run test (for standalone execution)
if (require.main === module) {
  const test = new ConversationCompleteTest();
  test
    .run()
    .then(success => {
      console.log(success ? '✅ SUCCESS' : '❌ FAILED');
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Error:', error);
      process.exit(1);
    });
}

export { ConversationCompleteTest };
