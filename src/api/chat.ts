import { streamText } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { mcpIntegrationService } from '../services/mcpIntegrationService';

export interface ChatRequest {
  messages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
  }>;
  agentId?: string;
  provider?: 'openai' | 'anthropic';
  model?: string;
}

export interface ChatResponse {
  success: boolean;
  content?: string;
  toolCalls?: Array<{
    name: string;
    arguments: Record<string, any>;
  }>;
  error?: string;
}

export async function handleChatRequest(request: ChatRequest): Promise<ChatResponse> {
  try {
    // Get available tools for this agent
    let availableTools: any[] = [];
    try {
      availableTools = await mcpIntegrationService.getAllTools(request.agentId);
    } catch (error) {
      console.warn('Failed to load tools:', error);
    }

    // Create system message with tool instructions
    const systemMessage = createSystemMessage(availableTools);

    // Prepare messages for AI
    const aiMessages = [
      { role: 'system' as const, content: systemMessage },
      ...request.messages
    ];

    // Select model and provider
    const provider = request.provider || 'openai';
    const model = request.model || getDefaultModel(provider);

    // Generate response with tool calling
    const result = await streamText({
      model: getModel(provider, model),
      messages: aiMessages,
      tools: formatToolsForAI(availableTools),
      maxTokens: 4000,
      temperature: 0.7
    });

    // Convert stream to response
    const response = await result.toUIMessageStreamResponse();
    
    // For now, we'll return a simple response
    // In a real implementation, you'd handle the streaming properly
    return {
      success: true,
      content: 'Response generated successfully',
      toolCalls: result.toolCalls?.map(call => ({
        name: call.toolName,
        arguments: call.args
      }))
    };

  } catch (error) {
    console.error('Chat request failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

function createSystemMessage(tools: any[]): string {
  let systemMessage = `You are an intelligent assistant that can help with various tasks.`;

  if (tools.length > 0) {
    const toolList = tools.slice(0, 5).map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
    systemMessage += `\n\nAvailable tools:\n${toolList}\n\nUse tools when appropriate to help the user.`;
  }

  return systemMessage;
}

function formatToolsForAI(tools: any[]): any[] {
  return tools.map(tool => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema || {}
  }));
}

function getModel(provider: string, model: string) {
  switch (provider) {
    case 'openai':
      return openai(model);
    case 'anthropic':
      return anthropic(model);
    default:
      return openai(model);
  }
}

function getDefaultModel(provider: string): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4o';
    case 'anthropic':
      return 'claude-3-5-sonnet-20241022';
    default:
      return 'gpt-4o';
  }
}
