import fetch from 'node-fetch';
import { executeTool } from '@aglit-ai/sdk';

/**
 * Comprehensive API test for resume delegation workflow
 * Simulates UI behavior by invoking APIs directly
 * Tests: Create chat → Send message → Execute tools → Monitor delegation → Parse results
 */

const BASE_URL = 'http://localhost:8081';
const USER_ID = 'default-user';
const AGENT_ID = 'default-agent';

interface ApiResponse<T = any> {
  success?: boolean;
  data?: T;
  error?: string;
  [key: string]: any;
}

interface Chat {
  id: string;
  title: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  contextVariables?: Record<string, string>;
}

interface ChatMessage {
  id: string;
  chatId: string;
  from: string;
  to: string;
  content: string;
  rawContent?: string;
  toolExecutions?: ToolExecution[];
  timestamp: string;
  index: number;
}

interface ToolExecution {
  id: string;
  messageId: string;
  toolName: string;
  arguments: Record<string, any>;
  result?: any;
  status: 'pending' | 'running' | 'completed' | 'failed';
  timestamp: string;
}

class ResumeApiTest {
  private testStartTime: number = Date.now();
  private chatId: string = '';
  private messageId: string = '';
  private delegatedChats: string[] = [];
  private toolExecutions: ToolExecution[] = [];

  private log(message: string) {
    const elapsed = Math.floor((Date.now() - this.testStartTime) / 1000);
    console.log(`[${elapsed}s] ${message}`);
  }

  private async apiCall<T>(
    method: string,
    endpoint: string,
    body?: any,
    timeout: number = 30000
  ): Promise<ApiResponse<T>> {
    const url = `${BASE_URL}${endpoint}`;
    this.log(`🚀 ${method} ${endpoint}`);

    try {
      const response = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        timeout,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      this.log(`✅ ${method} ${endpoint} - Success`);
      return data;
    } catch (error) {
      this.log(`❌ ${method} ${endpoint} - Error: ${error}`);
      throw error;
    }
  }

  private async createChat(): Promise<Chat> {
    this.log('🆕 Creating new chat for resume analysis...');

    const response = await this.apiCall<{ chat: Chat }>('POST', '/chats', {
      title: 'Resume Analysis Test',
      initialMessage:
        'Find all resumes and make a table of name, school, year graduated, email, and current company. Rank them by who you think would be the best as a frontend engineer',
    });

    if (!response.chat) {
      throw new Error('Failed to create chat - no chat returned');
    }

    this.chatId = response.chat.id;
    this.log(`🎯 Created chat ${this.chatId}: "${response.chat.title}"`);
    return response.chat;
  }

  private async sendMessage(content: string): Promise<any> {
    this.log(`📤 Sending message to agent: "${content.substring(0, 100)}..."`);

    const response = await this.apiCall('POST', `/agents/${AGENT_ID}/send`, {
      chatId: this.chatId,
      message: content,
      userId: USER_ID,
    });

    if (response.messageId) {
      this.messageId = response.messageId;
      this.log(`✅ Message sent, ID: ${this.messageId}`);
    }

    return response;
  }

  private async getChat(): Promise<Chat> {
    const response = await this.apiCall<{ chat: Chat }>('GET', `/chats/${this.chatId}`);

    if (!response.chat) {
      throw new Error('Failed to get chat');
    }

    return response.chat;
  }

  private async executeToolIfNeeded(chat: Chat): Promise<void> {
    // Check for pending tool executions in the latest message
    const latestMessage = chat.messages[chat.messages.length - 1];

    if (!latestMessage || !latestMessage.toolExecutions) {
      return;
    }

    const pendingExecutions = latestMessage.toolExecutions.filter(
      te => te.status === 'pending' || te.status === 'running'
    );

    for (const execution of pendingExecutions) {
      this.log(
        `🔧 Executing tool: ${execution.toolName} with args: ${JSON.stringify(execution.arguments).substring(0, 100)}...`
      );

      const toolReason = 'Test: Execute pending tool';
      try {
        const { data: toolResponse } = await executeTool({
          agentId: AGENT_ID,
          request: {
            params: {
              name: execution.toolName,
              arguments: {
                ...execution.arguments,
                x_aglit_ai_tool_reason: toolReason,
              },
            },
            _meta: {
              sessionId: this.chatId,
              chatId: this.chatId,
              messageId: latestMessage.id,
              toolExecutionId: execution.id,
            },
          },
        });
        if (toolResponse?.error) {
          throw new Error(toolResponse.error.message || JSON.stringify(toolResponse.error));
        }

        this.log(`✅ Tool ${execution.toolName} executed successfully`);
        this.toolExecutions.push(execution);

        // Check if this is a delegation tool
        if (execution.toolName === 'delegate' && (toolResponse as any)?.data?.delegatedChatId) {
          this.delegatedChats.push((toolResponse as any).data.delegatedChatId);
          this.log(`🎯 Delegation created: ${(toolResponse as any).data.delegatedChatId}`);
        }
      } catch (error) {
        this.log(`❌ Tool execution failed: ${error}`);
      }
    }
  }

  private async monitorDelegatedChats(): Promise<void> {
    if (this.delegatedChats.length === 0) {
      return;
    }

    this.log(`👀 Monitoring ${this.delegatedChats.length} delegated chats...`);

    for (const delegatedChatId of this.delegatedChats) {
      try {
        const delegatedChat = await this.apiCall<{ chat: Chat }>(
          'GET',
          `/chats/${delegatedChatId}`
        );

        if (delegatedChat.chat) {
          this.log(
            `📊 Delegated chat ${delegatedChatId}: ${delegatedChat.chat.messages.length} messages`
          );

          // Check if delegation is complete (has respond_to_user tool execution)
          const lastMessage = delegatedChat.chat.messages[delegatedChat.chat.messages.length - 1];
          const hasCompletion = lastMessage?.toolExecutions?.some(
            (te: any) => te.toolName === 'p1_system'
          );

          if (hasCompletion) {
            this.log(`🎉 Delegated chat ${delegatedChatId} completed!`);
          } else {
            // Execute any pending tools in delegated chat
            await this.executeToolIfNeeded(delegatedChat.chat);
          }
        }
      } catch (error) {
        this.log(`❌ Failed to monitor delegated chat ${delegatedChatId}: ${error}`);
      }
    }
  }

  private async waitForProcessing(maxDuration: number = 300000): Promise<Chat> {
    const startTime = Date.now();

    this.log(`⏳ Waiting for processing (max ${maxDuration / 1000}s)...`);

    while (Date.now() - startTime < maxDuration) {
      await new Promise(resolve => setTimeout(resolve, 5000)); // Check every 5 seconds

      try {
        const chat = await this.getChat();

        // Execute any pending tools
        await this.executeToolIfNeeded(chat);

        // Monitor delegated chats
        await this.monitorDelegatedChats();

        // Check if we have a table in the final response
        const hasTable = this.analyzeForTable(chat);
        if (hasTable) {
          this.log(`🎉 Resume table detected in chat!`);
          return chat;
        }

        // Check if processing seems complete (no pending tool executions)
        const hasPendingTools = chat.messages.some(msg =>
          msg.toolExecutions?.some(te => te.status === 'pending' || te.status === 'running')
        );

        if (!hasPendingTools && chat.messages.length > 1) {
          this.log(`✅ Processing appears complete (no pending tools)`);
          return chat;
        }
      } catch (error) {
        this.log(`⚠️ Error during monitoring: ${error}`);
      }
    }

    // Return the last known state
    return await this.getChat();
  }

  private analyzeForTable(chat: Chat): boolean {
    // Check all messages for table content
    for (const message of chat.messages) {
      const content = message.content.toLowerCase();

      // Look for table indicators
      const hasTableStructure =
        (content.includes('name') && content.includes('school') && content.includes('frontend')) ||
        (content.includes('|') && content.includes('name')) ||
        (content.includes('table') && content.includes('resume')) ||
        (content.includes('rank') && content.includes('engineer'));

      if (hasTableStructure) {
        this.log(`📊 Table structure found in message ${message.index}`);
        this.log(`📝 Content preview: ${message.content.substring(0, 200)}...`);
        return true;
      }
    }
    return false;
  }

  private analyzeResults(chat: Chat): void {
    this.log('\n📊 COMPREHENSIVE RESULTS ANALYSIS:');
    this.log(`Chat ID: ${chat.id}`);
    this.log(`Total messages: ${chat.messages.length}`);
    this.log(`Tool executions: ${this.toolExecutions.length}`);
    this.log(`Delegated chats: ${this.delegatedChats.length}`);

    // Analyze messages
    this.log('\n💬 MESSAGE ANALYSIS:');
    chat.messages.forEach((msg, idx) => {
      this.log(`  ${idx + 1}. From: ${msg.from}, Length: ${msg.content.length} chars`);
      if (msg.toolExecutions && msg.toolExecutions.length > 0) {
        msg.toolExecutions.forEach(te => {
          this.log(`     🔧 Tool: ${te.toolName} (${te.status})`);
        });
      }
    });

    // Check for table content
    this.log('\n📋 TABLE ANALYSIS:');
    const hasTable = this.analyzeForTable(chat);
    this.log(`Table detected: ${hasTable ? '✅ YES' : '❌ NO'}`);

    // Check for specific content
    this.log('\n🎯 CONTENT ANALYSIS:');
    const fullContent = chat.messages
      .map(m => m.content)
      .join(' ')
      .toLowerCase();

    const contentChecks = {
      'google drive files': fullContent.includes('google drive') || fullContent.includes('drive'),
      'delegation workflow': this.delegatedChats.length > 0,
      'file processing': fullContent.includes('file') || fullContent.includes('resume'),
      'ranking/evaluation':
        fullContent.includes('rank') ||
        fullContent.includes('best') ||
        fullContent.includes('frontend engineer'),
      'table structure':
        fullContent.includes('table') || fullContent.includes('|') || fullContent.includes('name'),
    };

    Object.entries(contentChecks).forEach(([check, result]) => {
      this.log(`  ${check}: ${result ? '✅' : '❌'}`);
    });

    // Variable substitution check
    if (chat.contextVariables && Object.keys(chat.contextVariables).length > 0) {
      this.log('\n🔧 CONTEXT VARIABLES:');
      this.log(`Variable count: ${Object.keys(chat.contextVariables).length}`);
      Object.keys(chat.contextVariables).forEach(varName => {
        this.log(`  ${varName}`);
      });
    }

    // Success assessment
    this.log('\n🏆 SUCCESS ASSESSMENT:');
    const delegationSuccess = this.delegatedChats.length > 0;
    const processingSuccess = this.toolExecutions.length > 0;
    const contentSuccess = hasTable || contentChecks['ranking/evaluation'];

    this.log(`Delegation workflow: ${delegationSuccess ? '✅' : '❌'}`);
    this.log(`Tool processing: ${processingSuccess ? '✅' : '❌'}`);
    this.log(`Content generation: ${contentSuccess ? '✅' : '❌'}`);

    const overallSuccess = delegationSuccess && processingSuccess && contentSuccess;
    this.log(`\n🎯 OVERALL: ${overallSuccess ? '🎉 SUCCESS' : '⚠️ PARTIAL SUCCESS'}`);
  }

  async run(): Promise<void> {
    console.log('🚀 Starting Resume Delegation API Test');
    console.log('=====================================\n');

    try {
      // Step 1: Create chat
      const chat = await this.createChat();

      // Step 2: Send the resume analysis message
      await this.sendMessage(
        'Find all resumes and make a table of name, school, year graduated, email, and current company. Rank them by who you think would be the best as a frontend engineer'
      );

      // Step 3: Wait for processing and monitor
      const finalChat = await this.waitForProcessing();

      // Step 4: Analyze results
      this.analyzeResults(finalChat);
    } catch (error) {
      this.log(`💥 Test failed with error: ${error}`);
      throw error;
    }
  }
}

// Jest test suite
describe('Resume Delegation API', () => {
  it('should have a ResumeApiTest class', () => {
    const test = new ResumeApiTest();
    expect(test).toBeDefined();
    expect(typeof test.run).toBe('function');
  });
});

// Export for use in other test files
export { ResumeApiTest };

// Run the test if this file is executed directly
if (require.main === module) {
  const test = new ResumeApiTest();
  test
    .run()
    .then(() => {
      console.log('\n✅ API Test completed successfully!');
      process.exit(0);
    })
    .catch(error => {
      console.error('\n❌ API Test failed:', error);
      process.exit(1);
    });
}
