import { generateText, streamText } from 'ai';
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

    // Create system message with tool instructions
    const systemMessage = this.createSystemMessage(availableTools);

    // Prepare messages for AI
    const aiMessages = [
      { role: 'system' as const, content: systemMessage },
      ...session.messages.map(msg => ({
        role: msg.role as 'user' | 'assistant',
        content: msg.content
      }))
    ];

              // Select model and provider
          const provider = options?.provider || 'ollama';
          const model = options?.model || this.getDefaultModel(provider);

                try {
              // Generate response with tool calling
              const modelConfig = this.getModel(provider, model);
              
              if (modelConfig.provider === 'ollama') {
                // Use custom Ollama client
                const result = await this.generateTextWithOllama(modelConfig.model, aiMessages, availableTools);
                return result;
              } else {
                // Use Vercel AI SDK for other providers
                const result = await generateText({
                  model: modelConfig,
                  messages: aiMessages,
                  tools: this.formatToolsForAI(availableTools),
                  temperature: 0.7
                });
                return result;
              }

      const assistantMessage: AgentMessage = {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        content: result.text,
        toolCalls: result.toolCalls?.map(call => ({
          name: call.toolName,
          arguments: call.args
        })),
        timestamp: new Date()
      };

      session.messages.push(assistantMessage);
      session.updatedAt = new Date();

      return {
        content: result.text,
        toolCalls: result.toolCalls?.map(call => ({
          name: call.toolName,
          arguments: (call as any).args || {}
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

    const systemMessage = this.createSystemMessage(availableTools);
    const provider = options?.provider || 'openai';
    const model = options?.model || this.getDefaultModel(provider);

    const aiMessages = [
      { role: 'system' as const, content: systemMessage },
      ...session.messages.map(msg => ({
        role: msg.role as 'user' | 'assistant',
        content: msg.content
      }))
    ];

    try {
      const result = streamText({
        model: this.getModel(provider, model),
        messages: aiMessages,
        tools: this.formatToolsForAI(availableTools),
        maxTokens: 4000,
        temperature: 0.7
      });

      return result.toUIMessageStreamResponse();
    } catch (error) {
      console.error('Streaming failed:', error);
      throw error;
    }
  }

  getSession(sessionId: string): AgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  private createSystemMessage(tools: any[]): string {
    let systemMessage = `You are an intelligent assistant that can help with various tasks.`;

    if (tools.length > 0) {
      const toolList = tools.slice(0, 5).map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
      systemMessage += `\n\nAvailable tools:\n${toolList}\n\nUse tools when appropriate to help the user.`;
    }

    return systemMessage;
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
              case 'ollama':
                // For Ollama, we'll use a simple HTTP client approach
                return { provider: 'ollama', model };
              default:
                return { provider: 'ollama', model: 'gemma3:4b' };
            }
          }
        
          private getDefaultModel(provider: string): string {
            switch (provider) {
              case 'openai':
                return 'gpt-4o';
              case 'anthropic':
                return 'claude-3-5-sonnet-20241022';
              case 'ollama':
                return 'gemma3:4b';
              default:
                return 'gemma3:4b';
            }
          }

            private async generateTextWithOllama(model: string, messages: any[], tools: any[]): Promise<any> {
            try {
              // Format messages for Ollama
              const formattedMessages = messages.map(msg => ({
                role: msg.role,
                content: msg.content
              }));

              // Add tool information to the system message
              let systemMessage = formattedMessages.find(m => m.role === 'system');
              if (!systemMessage) {
                systemMessage = { role: 'system', content: 'You are a helpful assistant.' };
                formattedMessages.unshift(systemMessage);
              }

              if (tools.length > 0) {
                const toolList = tools.slice(0, 5).map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
                systemMessage.content += `\n\nAvailable tools:\n${toolList}\n\nUse tools when appropriate to help the user.`;
              }

              // Call Ollama API
              const response = await fetch('http://localhost:11434/api/chat', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  model,
                  messages: formattedMessages,
                  stream: false,
                  options: {
                    temperature: 0.7,
                    num_predict: 2048
                  }
                })
              });

              if (!response.ok) {
                throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
              }

              const data = await response.json();
              
              // Parse tool calls from the response
              const toolCalls = this.parseToolCallsFromResponse(data.message.content, tools);
              
              return {
                text: data.message.content,
                toolCalls
              };
            } catch (error) {
              console.error('Ollama generation failed:', error);
              throw error;
            }
          }

          private parseToolCallsFromResponse(content: string, tools: any[]): any[] {
            // Simple tool call parsing - look for patterns like "I'll use the [tool_name] tool"
            const toolCalls: any[] = [];
            
            for (const tool of tools) {
              const toolPattern = new RegExp(`I'll use the ${tool.name} tool|I'll use ${tool.name}|using ${tool.name}`, 'i');
              if (toolPattern.test(content)) {
                // Extract arguments from the content
                const args = this.extractToolArguments(content, tool);
                if (Object.keys(args).length > 0) {
                  toolCalls.push({
                    toolName: tool.name,
                    args
                  });
                }
              }
            }
            
            return toolCalls;
          }

          private extractToolArguments(content: string, tool: any): Record<string, any> {
            const args: Record<string, any> = {};
            
            // Simple argument extraction based on tool type
            if (tool.name.includes('email') || tool.name.includes('send_message')) {
              // Extract email arguments
              const toMatch = content.match(/to\s+([^\s,]+@[^\s,]+)/i);
              if (toMatch) args.to = toMatch[1];
              
              const subjectMatch = content.match(/subject[:\s]+([^.\n]+)/i);
              if (subjectMatch) args.subject = subjectMatch[1].trim();
              
              const bodyMatch = content.match(/body[:\s]+([^.\n]+)/i);
              if (bodyMatch) args.body = bodyMatch[1].trim();
            }
            
            return args;
          }

          private getProviderForTool(toolName: string): string {
            const t = toolName.toLowerCase();
            if (t.startsWith('outlook_') || t.includes('outlook') || t.startsWith('onedrive_') || t.includes('onedrive') || t.includes('microsoft')) {
              return 'microsoft';
            }
            if (t.startsWith('gmail_') || t.includes('gmail') || t.startsWith('calendar_') || (t.includes('calendar') && !t.includes('outlook')) || t.startsWith('drive_') || t.includes('drive') || t.startsWith('contacts_') || t.includes('contacts') || t.includes('google')) {
              return 'google';
            }
            return 'unknown';
          }
}

export const aiAgentService = new AIAgentService();
