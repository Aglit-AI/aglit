import { streamText } from 'ai';
import { createOllama } from 'ollama-ai-provider';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { mcpIntegrationService } from '../services/mcpIntegrationService';

export interface ChatRequest {
  messages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
  }>;
  agentId?: string;
  provider?: 'openai' | 'anthropic' | 'ollama';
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

    // Select model and provider - default to Ollama for Gemma3
    const provider = request.provider || 'ollama';
    const model = request.model || getDefaultModel(provider);

    try {
      let result;
      
      if (provider === 'ollama') {
        // Use Ollama with Vercel AI SDK for native tool calling
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        // Convert tools to Vercel AI SDK format
        const aiTools = formatToolsForAI(availableTools);
        
        console.log("🔧 Using Vercel AI SDK with Ollama for native tool calling");
        console.log("🔧 Tools available:", Object.keys(aiTools));

        result = await streamText({
          model: ollama(model) as any,
          messages: request.messages,
          tools: aiTools,
          temperature: 0.7
        });
      } else if (provider === 'openai') {
        // Use OpenAI with native tool calling
        console.log("🔧 Using OpenAI with native tool calling");
        console.log("🔧 Tools available:", Object.keys(formatToolsForAI(availableTools)));

        result = await streamText({
          model: openai(model),
          messages: request.messages,
          tools: formatToolsForAI(availableTools),
          temperature: 0.7
        });
      } else if (provider === 'anthropic') {
        // Use Anthropic with native tool calling
        console.log("🔧 Using Anthropic with native tool calling");
        console.log("🔧 Tools available:", Object.keys(formatToolsForAI(availableTools)));

        result = await streamText({
          model: anthropic(model),
          messages: request.messages,
          tools: formatToolsForAI(availableTools),
          temperature: 0.7
        });
      } else {
        // Unsupported provider
        throw new Error(`Provider '${provider}' is not currently supported. Supported providers: ollama, openai, anthropic`);
      }

      // Convert stream to response
      const response = await result.toUIMessageStreamResponse();
      
      // For now, we'll return a simple response
      // In a real implementation, you'd handle the streaming properly
      return {
        success: true,
        content: 'Response generated successfully',
        toolCalls: result.toolCalls?.map(call => ({
          name: call.toolName,
          arguments: (call as any).args || (call as any).arguments || {}
        }))
      };

    } catch (error) {
      console.error('AI generation failed:', error);
      throw error;
    }

  } catch (error) {
    console.error('Chat request failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

function formatToolsForAI(tools: any[]): Record<string, any> {
  const toolSet: Record<string, any> = {};
  tools.forEach(tool => {
    toolSet[tool.name] = {
      type: 'function' as const,
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema || {}
    };
  });
  return toolSet;
}



function getDefaultModel(provider: string): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4o';
    case 'anthropic':
      return 'claude-3-5-sonnet-20241022';
    case 'ollama':
      return 'gemma3:4b-it-qat'; // Updated to use the tool-enabled Gemma3 model
    default:
              return 'gemma3:4b-it-qat';
  }
}
