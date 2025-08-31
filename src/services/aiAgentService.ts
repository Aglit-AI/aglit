import { generateText, streamText } from 'ai';
import { createOllama } from 'ollama-ai-provider';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { mcpIntegrationService } from './mcpIntegrationService';

export interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolCalls?: ToolCall[];
  toolResults?: any[];
  timestamp: Date;
}

export interface AgentSession {
  id: string;
  messages: AgentMessage[];
  agentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

class AIAgentService {
  private sessions = new Map<string, AgentSession>();

  async createSession(agentId?: string): Promise<string> {
    const sessionId = `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const session: AgentSession = {
      id: sessionId,
      messages: [],
      agentId,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    this.sessions.set(sessionId, session);
    return sessionId;
  }

  async sendMessage(sessionId: string, message: string, options?: {
    provider?: 'openai' | 'anthropic' | 'ollama';
    model?: string;
    agentId?: string;
  }): Promise<{ content: string; toolCalls?: ToolCall[] }> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    // Add user message
    const userMessage: AgentMessage = {
      id: `msg_${Date.now()}`,
      role: 'user',
      content: message,
      timestamp: new Date()
    };
    session.messages.push(userMessage);

    // Get available tools for this agent
    let availableTools: any[] = [];
    try {
      availableTools = await mcpIntegrationService.getAllTools(options?.agentId || session.agentId);
    } catch (error) {
      console.warn('Failed to load tools:', error);
    }

    // Select model and provider - default to Ollama for Gemma3
    const provider = options?.provider || 'ollama';
    const model = options?.model || this.getDefaultModel(provider);

    try {
      let result;
      
      if (provider === 'ollama') {
        // Use Ollama with Vercel AI SDK for native tool calling
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        // Convert tools to Vercel AI SDK format
        const aiTools = this.formatToolsForAI(availableTools);
        
        console.log("🔧 Using Vercel AI SDK with Ollama for native tool calling");
        console.log("🔧 Tools available:", Object.keys(aiTools));

        result = await generateText({
          model: ollama(model) as any,
          messages: session.messages.map(msg => ({
            role: msg.role,
            content: msg.content
          })),
          tools: aiTools,
          temperature: 0.7
        });
      } else if (provider === 'openai') {
        // Use OpenAI with native tool calling
        console.log("🔧 Using OpenAI with native tool calling");
        console.log("🔧 Tools available:", Object.keys(this.formatToolsForAI(availableTools)));

        result = await generateText({
          model: openai(model),
          messages: session.messages.map(msg => ({
            role: msg.role,
            content: msg.content
          })),
          tools: this.formatToolsForAI(availableTools),
          temperature: 0.7
        });
      } else if (provider === 'anthropic') {
        // Use Anthropic with native tool calling
        console.log("🔧 Using Anthropic with native tool calling");
        console.log("🔧 Tools available:", Object.keys(this.formatToolsForAI(availableTools)));

        result = await generateText({
          model: anthropic(model),
          messages: session.messages.map(msg => ({
            role: msg.role,
            content: msg.content
          })),
          tools: this.formatToolsForAI(availableTools),
          temperature: 0.7
        });
      } else {
        // Unsupported provider
        throw new Error(`Provider '${provider}' is not currently supported. Supported providers: ollama, openai, anthropic`);
      }

      const assistantMessage: AgentMessage = {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        content: result.text,
        toolCalls: result.toolCalls?.map(call => ({
          name: call.toolName,
          arguments: (call as any).args || (call as any).arguments || {}
        })),
        timestamp: new Date()
      };

      session.messages.push(assistantMessage);
      session.updatedAt = new Date();

      return {
        content: result.text,
        toolCalls: result.toolCalls?.map(call => ({
          name: call.toolName,
          arguments: (call as any).args || (call as any).arguments || {}
        }))
      };

    } catch (error) {
      console.error('AI generation failed:', error);
      throw error;
    }
  }

  async executeToolCall(sessionId: string, toolCall: ToolCall): Promise<any> {
    try {
      const result = await mcpIntegrationService.executeTool(
        toolCall.name,
        toolCall.arguments,
        'default-user',
        undefined,
        this.getProviderForTool(toolCall.name)
      );

      // Add tool result to session
      const session = this.sessions.get(sessionId);
      if (session && session.messages.length > 0) {
        const lastMessage = session.messages[session.messages.length - 1];
        if (lastMessage.role === 'assistant') {
          lastMessage.toolResults = lastMessage.toolResults || [];
          lastMessage.toolResults.push({
            toolName: toolCall.name,
            result
          });
        }
      }

      return result;
    } catch (error) {
      console.error('Tool execution failed:', error);
      throw error;
    }
  }

  async streamMessage(sessionId: string, message: string, options?: {
    provider?: 'openai' | 'anthropic' | 'ollama';
    model?: string;
    agentId?: string;
  }): Promise<ReadableStream<Uint8Array>> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    // Add user message
    const userMessage: AgentMessage = {
      id: `msg_${Date.now()}`,
      role: 'user',
      content: message,
      timestamp: new Date()
    };
    session.messages.push(userMessage);

    // Get available tools
    let availableTools: any[] = [];
    try {
      availableTools = await mcpIntegrationService.getAllTools(options?.agentId || session.agentId);
    } catch (error) {
      console.warn('Failed to load tools:', error);
    }

    const provider = options?.provider || 'ollama';
    const model = options?.model || this.getDefaultModel(provider);

    const aiMessages = session.messages.map(msg => ({
      role: msg.role as 'user' | 'assistant',
      content: msg.content
    }));

    try {
      let result;
      
      if (provider === 'ollama') {
        // Use Ollama with Vercel AI SDK for streaming
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        const aiTools = this.formatToolsForAI(availableTools);
        
        result = await streamText({
          model: ollama(model) as any,
          messages: aiMessages,
          tools: aiTools,
          temperature: 0.7
        });
      } else {
        // Use other providers with Vercel AI SDK
        const modelConfig = this.getModel(provider, model);
        result = await streamText({
          model: modelConfig,
          messages: aiMessages,
          tools: this.formatToolsForAI(availableTools),
          temperature: 0.7
        });
      }

      return result;
    } catch (error) {
      console.error('AI streaming failed:', error);
      throw error;
    }
  }

  getSession(sessionId: string): AgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  private formatToolsForAI(tools: any[]): Record<string, any> {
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

  private getModel(provider: string, model: string) {
    switch (provider) {
      case 'openai':
        return openai(model);
      case 'anthropic':
        return anthropic(model);
      default:
        return openai(model);
    }
  }

  private getDefaultModel(provider: string): string {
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

  private getProviderForTool(toolName: string): string | undefined {
    // This is a simplified implementation - you might want to enhance this
    // based on your tool registry structure
    return undefined;
  }
}

export const aiAgentService = new AIAgentService();
