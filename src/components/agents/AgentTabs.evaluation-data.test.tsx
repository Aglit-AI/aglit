/**
 * Jest test to create evaluation data for the AgentTabs evaluation tab
 * This test creates real evaluation data via API calls to test the evaluation tab functionality
 */
import fetch from 'node-fetch';

import { api } from '../../services/api';

// Mock the API for testing
jest.mock('../../services/api', () => ({
  api: {
    createChat: jest.fn(),
    addMessage: jest.fn(),
  },
}));

const mockApi = api as jest.Mocked<typeof api>;

describe('AgentTabs Evaluation Data Creation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createEvaluationTestData', () => {
    it('should create comprehensive evaluation data for different agent builder scenarios', async () => {
      // Mock successful API responses
      const mockChatResponses = [
        { chat: { id: 'eval-chat-1', title: 'Complex Agent Creation' } },
        { chat: { id: 'eval-chat-2', title: 'Tool Configuration Task' } },
        { chat: { id: 'eval-chat-3', title: 'Simple Agent Setup' } },
      ];

      mockApi.createChat
        .mockResolvedValueOnce(mockChatResponses[0])
        .mockResolvedValueOnce(mockChatResponses[1])
        .mockResolvedValueOnce(mockChatResponses[2]);

      mockApi.addMessage.mockResolvedValue({ success: true });

      // Execute the test data creation
      const result = await createAgentBuilderEvaluationData();

      // Verify the function completed successfully
      expect(result.success).toBe(true);
      expect(result.scenarios).toHaveLength(3);

      // Verify API calls were made correctly
      expect(mockApi.createChat).toHaveBeenCalledTimes(3);
      expect(mockApi.addMessage).toHaveBeenCalledTimes(6); // 3 scenarios × 2 messages each (assistant + tool)

      // Verify evaluation data covers different score ranges
      const scores = result.scenarios.map(s => s.score);
      expect(scores).toContain(0.94); // High performance
      expect(scores).toContain(0.82); // Medium performance
      expect(scores).toContain(0.71); // Lower performance
    });

    it('should handle API errors gracefully', async () => {
      mockApi.createChat.mockRejectedValue(new Error('API Error'));

      await expect(createAgentBuilderEvaluationData()).rejects.toThrow('API Error');
    });

    it('should create evaluation data with proper conversation_complete structure', async () => {
      mockApi.createChat.mockResolvedValue({
        chat: { id: 'test-chat-123', title: 'Test Scenario' },
      });
      mockApi.addMessage.mockResolvedValue({ success: true });

      await createAgentBuilderEvaluationData();

      // Verify the conversation_complete message structure
      const completionCall = mockApi.addMessage.mock.calls.find(
        call => call[1].type === 'tool' && call[1].isHiddenFromUser
      );

      expect(completionCall).toBeDefined();

      const messageContent = JSON.parse(completionCall![1].content);
      expect(messageContent.toolName).toBe('conversation_complete');
      expect(messageContent.result.structuredContent).toMatchObject({
        summary: expect.any(String),
        result: expect.any(String),
        toolsUsed: expect.any(Array),
        confidenceScore: expect.any(Number),
        feedback: expect.any(String),
        conversationHistory: expect.any(Array),
        completedAt: expect.any(String),
      });
    });
  });
});

/**
 * Creates comprehensive evaluation test data for agent builder scenarios
 */
export async function createAgentBuilderEvaluationData() {
  console.log('🧪 Creating Agent Builder evaluation test data...');

  const evaluationScenarios = [
    {
      title: 'Complex Multi-Tool Agent Creation',
      userMessage:
        'Create a sophisticated research agent that can browse websites, extract data, and generate comprehensive reports with citations.',
      assistantResponse:
        "I'll create a comprehensive research agent with multiple tools and advanced capabilities for data analysis and report generation.",
      evaluationData: {
        summary: 'Successfully created advanced research agent with multi-tool integration',
        result:
          'Created "Research Specialist" agent with 8 tools including browser automation, data extraction, PDF generation, and citation management. Agent includes custom system prompt for academic research workflows.',
        toolsUsed: [
          'Create Agent',
          'List Tool Names',
          'Get Tool Details',
          'Update Agent',
          'Execute Tool',
        ],
        confidenceScore: 0.94,
        feedback:
          'Outstanding performance! Agent created complex multi-tool integration with sophisticated system prompt. Properly configured tool contexts and validated all tool connections. Result exceeds expectations with comprehensive research capabilities.',
        taskComplexity: 'high',
        executionTime: '3 minutes 45 seconds',
        agentVersion: 'v2.1',
      },
    },
    {
      title: 'Tool Configuration and Testing',
      userMessage:
        'Configure the browser tools for my marketing agent and test the website analysis capabilities.',
      assistantResponse:
        "I'll configure and test the browser tools for your marketing agent to ensure proper website analysis functionality.",
      evaluationData: {
        summary: 'Configured and validated browser tools for marketing agent',
        result:
          'Successfully configured 5 browser tools with custom contexts for marketing analysis. Tested website crawling, content extraction, and competitor analysis workflows. All tools validated and working correctly.',
        toolsUsed: ['Get Tool Details', 'Execute Tool', 'Update Agent', 'List Agents'],
        confidenceScore: 0.82,
        feedback:
          'Good execution! Agent properly configured browser tools with marketing-specific contexts. Testing was thorough and identified optimal settings. Minor improvement needed in error handling documentation.',
        taskComplexity: 'medium',
        executionTime: '2 minutes 15 seconds',
        agentVersion: 'v2.0',
      },
    },
    {
      title: 'Basic Customer Service Agent',
      userMessage:
        'Create a simple customer service agent that can answer common questions and handle basic support requests.',
      assistantResponse:
        "I'll create a basic customer service agent with standard support capabilities and friendly interaction patterns.",
      evaluationData: {
        summary: 'Created basic customer service agent with standard capabilities',
        result:
          'Created "Customer Support Assistant" with email and conversation tools. Configured with friendly, helpful system prompt for common customer inquiries and basic escalation procedures.',
        toolsUsed: ['Create Agent', 'List Tool Names'],
        confidenceScore: 0.71,
        feedback:
          'Task completed but agent could be more comprehensive. Added basic tools but missed opportunities for FAQ integration and advanced escalation workflows. Functional but basic implementation.',
        taskComplexity: 'low',
        executionTime: '45 seconds',
        agentVersion: 'v1.5',
      },
    },
  ];

  const createdScenarios = [];

  try {
    for (const scenario of evaluationScenarios) {
      console.log(`📝 Creating scenario: ${scenario.title}`);

      // Create chat
      const chatResponse = await api.createChat(
        scenario.title,
        scenario.userMessage,
        'executive-assistant-default'
      );

      const chatId = chatResponse.chat.id;

      // Add assistant response
      await api.addMessage(chatId, {
        type: 'assistant',
        content: scenario.assistantResponse,
        timestamp: new Date().toISOString(),
      });

      // Add conversation_complete tool execution with evaluation data
      const completionTime = new Date(Date.now() - Math.random() * 1000 * 60 * 60 * 24); // Random time in last 24h

      await api.addMessage(chatId, {
        type: 'tool',
        isHiddenFromUser: true,
        content: JSON.stringify({
          toolName: 'conversation_complete',
          result: {
            structuredContent: {
              ...scenario.evaluationData,
              conversationHistory: [
                { role: 'user', content: scenario.userMessage },
                { role: 'assistant', content: scenario.assistantResponse },
              ],
              completedAt: completionTime.toISOString(),
            },
          },
        }),
        timestamp: completionTime.toISOString(),
      });

      createdScenarios.push({
        id: chatId,
        title: scenario.title,
        score: scenario.evaluationData.confidenceScore,
        complexity: scenario.evaluationData.taskComplexity,
      });

      console.log(
        `✅ Created: ${scenario.title} (${Math.round(scenario.evaluationData.confidenceScore * 100)}%)`
      );
    }

    console.log('\n🎉 Agent Builder evaluation test data created successfully!');
    console.log('\n📊 Summary of created scenarios:');
    createdScenarios.forEach(scenario => {
      console.log(
        `  • ${scenario.title}: ${Math.round(scenario.score * 100)}% (${scenario.complexity} complexity)`
      );
    });
    console.log(
      '\n🔗 Navigate to http://localhost:5173/agents and select "Executive Assistant" to see evaluation data!'
    );

    return {
      success: true,
      scenarios: createdScenarios,
      message: 'Agent Builder evaluation test data created successfully',
    };
  } catch (error) {
    console.error('❌ Error creating Agent Builder evaluation data:', error);
    throw error;
  }
}

// Simple evaluation data creation test
describe('Simple Evaluation Data Creation', () => {
  it('should create evaluation data by adding tool message to existing chat', async () => {
    const API_BASE = 'http://localhost:8081';

    console.log('🧪 Creating evaluation data...');

    try {
      // Create a simple chat
      const chatResponse = await fetch(`${API_BASE}/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Agent Builder Evaluation Test',
          initialMessage: 'Create a research agent',
          agentId: 'agent-builder',
        }),
      });

      expect(chatResponse.ok).toBe(true);
      const chat = await chatResponse.json();
      const chatId = chat.chat.id;

      // Update the first message to point to agent-builder instead of executive-assistant-default
      await fetch(`${API_BASE}/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'user',
          content: 'Create a sophisticated research agent with multiple tools',
          from: { name: 'User', id: 'user' },
          to: { name: 'Agent Builder', id: 'agent-builder' },
          timestamp: new Date().toISOString(),
        }),
      });

      // Generate random evaluation data for variety
      const scores = [0.95, 0.87, 0.73, 0.91, 0.68, 0.83, 0.79, 0.88, 0.76, 0.92];
      const randomScore = scores[Math.floor(Math.random() * scores.length)];
      const complexities = ['high', 'medium', 'low'];
      const randomComplexity = complexities[Math.floor(Math.random() * complexities.length)];
      const versions = ['v1.0', 'v1.2', 'v1.5', 'v2.0', 'v2.1'];
      const randomVersion = versions[Math.floor(Math.random() * versions.length)];

      // Add evaluation data as conversation_complete tool message
      const toolResponse = await fetch(`${API_BASE}/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'tool',
          isHiddenFromUser: true,
          content: JSON.stringify({
            toolName: 'conversation_complete',
            result: {
              structuredContent: {
                summary: `Successfully created ${randomComplexity} complexity agent with ${Math.round(randomScore * 100)}% performance`,
                result: `Created specialized agent with ${Math.floor(Math.random() * 5) + 3} tools and advanced capabilities`,
                confidenceScore: randomScore,
                normalizedScore: randomScore,
                feedback: `${randomScore > 0.9 ? 'Outstanding' : randomScore > 0.8 ? 'Good' : randomScore > 0.7 ? 'Adequate' : 'Needs improvement'} performance! Agent created with ${randomComplexity} complexity requirements.`,
                completedAt: new Date(
                  Date.now() - Math.random() * 24 * 60 * 60 * 1000
                ).toISOString(), // Random time in last 24h
                taskComplexity: randomComplexity,
                executionTime: `${Math.floor(Math.random() * 5) + 1} minutes`,
                toolsUsed: ['Create Agent', 'Update Agent', 'Test Tool'],
                agentVersion: randomVersion,
                conversationHistory: [
                  { role: 'user', content: 'Create a research agent' },
                  { role: 'assistant', content: 'I will create a research agent for you.' },
                ],
              },
            },
          }),
          timestamp: new Date().toISOString(),
        }),
      });

      expect(toolResponse.ok).toBe(true);

      console.log('✅ Evaluation data created successfully!');
      console.log('📊 Score: 94% (High performance)');
      console.log('🔗 Navigate to http://localhost:5173/agents → Agent Builder → Evaluation tab');
    } catch (error) {
      console.error('❌ Failed to create evaluation data:', error);
      throw error;
    }
  }, 10000);
});
