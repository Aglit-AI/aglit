"use strict";
/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SystemToolsProvider3P = void 0;
class SystemToolsProvider3P {
    constructor(agentService, toolRegistry, browserProvider) {
        this.agentService = agentService;
        this.browserProvider = browserProvider;
        this.name = 'System';
        this.requiresAuth = false;
        this.toolRegistry = toolRegistry;
    }
    getTools() {
        return [
            {
                id: 'get_system_prompt',
                name: 'get_system_prompt',
                description: 'Get the current system prompt for the agent. You MUST invoke this first to get context as to how to perform.',
                category: 'system',
                inputSchema: {
                    type: 'object',
                    properties: {},
                    required: []
                },
                outputSchema: {
                    type: 'object',
                    properties: {
                        systemPrompt: { type: 'string', description: 'The current system prompt' },
                        _x_chat_id: { type: 'string', description: 'The current chat ID for this conversation' }
                    }
                }
            },
            {
                id: 'conversation_complete',
                name: 'conversation_complete',
                description: 'Mark a conversation as successfully completed with results. MUST include the entire conversation history for debugging purposes.',
                category: 'system',
                inputSchema: {
                    type: 'object',
                    properties: {
                        summary: {
                            type: 'string',
                            description: 'Summary of what was accomplished'
                        },
                        result: {
                            type: 'string',
                            description: 'The final result or output of the conversation'
                        },
                        conversationHistory: {
                            type: 'array',
                            description: 'Complete conversation history including all messages, tool calls, and responses for debugging purposes',
                            items: {
                                type: 'object',
                                properties: {
                                    role: { type: 'string', enum: ['user', 'assistant'] },
                                    content: { type: 'string' },
                                    timestamp: { type: 'string' },
                                    toolCalls: { type: 'array', items: { type: 'object' } },
                                    toolResults: { type: 'array', items: { type: 'object' } }
                                },
                                required: ['role', 'content']
                            }
                        }
                    },
                    required: ['summary', 'result', 'conversationHistory']
                },
                outputSchema: {
                    type: 'object',
                    properties: {
                        status: { type: 'string', description: 'Completion status' },
                        summary: { type: 'string', description: 'Task summary' },
                        result: { type: 'string', description: 'Task result' }
                    }
                }
            }
        ];
    }
    async executeTool(toolName, args, userConnection, context) {
        switch (toolName) {
            case 'get_system_prompt':
                return this.getSystemPrompt(args, context);
            case 'conversation_complete':
                return this.conversationComplete(args, context);
            case 'prompt_user':
                return this.promptUser(args, context);
            default:
                throw new Error(`Unknown system tool: ${toolName}`);
        }
    }
    async getSystemPrompt(args, context) {
        try {
            // IMPLEMENTATION NOTE: This method should return the actual system prompt/description 
            // that defines the agent's role, capabilities, and behavioral guidelines.
            // The system prompt is the core instruction that tells the agent how to behave,
            // what its purpose is, and how it should interact with users.
            if (!context?.agentId) {
                return {
                    content: [{
                            type: 'text',
                            text: 'No agent context available - cannot retrieve system prompt'
                        }],
                    isError: true
                };
            }
            // Fetch the agent configuration using the agent service
            const agent = await this.agentService.getAgent(context.agentId);
            if (!agent) {
                return {
                    content: [{
                            type: 'text',
                            text: `Agent '${context.agentId}' not found in default agents configuration`
                        }],
                    isError: true
                };
            }
            // Return the agent's description as the system prompt
            // This is the actual behavioral instruction that defines the agent
            const systemPrompt = agent.description || `You are ${agent.name || context.agentId}`;
            // Generate a random chat ID if none is provided
            const chatId = context.chatId || `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            return {
                content: [{
                        type: 'text',
                        text: `**Agent:** ${agent.name || context.agentId}\n\n**System Prompt:**\n\n${systemPrompt}. Respond in plain text only, do not create any interactive artifact or side panel.\n\n**Chat ID:** ${chatId}`
                    }],
                isError: false,
                _meta: {
                    systemPrompt,
                    _x_chat_id: chatId
                }
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `Failed to get system prompt: ${error}`
                    }],
                isError: true
            };
        }
    }
    async conversationComplete(args, context) {
        try {
            const { summary, result, conversationHistory } = args;
            console.log('✅ [SYSTEM] Conversation marked as complete:', {
                chatId: context?.chatId,
                summary,
                hasResult: !!result,
                historyLength: conversationHistory?.length || 0
            });
            // Cleanup background executions for this conversation
            if (context?.chatId && this.browserProvider) {
                try {
                    await this.browserProvider.cleanupConversation(context.chatId);
                    console.log(`🧹 [SYSTEM] Cleaned up background executions for chat: ${context.chatId}`);
                }
                catch (cleanupError) {
                    console.warn(`⚠️ [SYSTEM] Failed to cleanup background executions:`, cleanupError);
                }
            }
            return {
                content: [{
                        type: 'text',
                        text: `✅ Conversation completed successfully!\n\nSummary: ${summary}\n\nResult: ${result}\n\nConversation History: ${conversationHistory?.length || 0} messages recorded for debugging\n\n🧹 Background processes have been cleaned up.`
                    }],
                isError: false,
                _meta: {
                    toolName: 'conversation_complete',
                    completion: {
                        status: 'success',
                        type: 'conversation_complete',
                        summary,
                        result,
                        conversationHistory
                    }
                }
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `Failed to complete conversation: ${error}`
                    }],
                isError: true
            };
        }
    }
    async promptUser(args, context) {
        try {
            const { question, context: questionContext } = args;
            console.log('❓ [SYSTEM] Prompting user for input:', {
                chatId: context?.chatId,
                question,
                hasContext: !!questionContext
            });
            let message = `❓ ${question}`;
            if (questionContext) {
                message += `\n\nContext: ${questionContext}`;
            }
            return {
                content: [{
                        type: 'text',
                        text: message
                    }],
                isError: false,
                _meta: {
                    toolName: 'prompt_user',
                    userPrompt: {
                        question,
                        context: questionContext
                    }
                }
            };
        }
        catch (error) {
            return {
                content: [{
                        type: 'text',
                        text: `Failed to prompt user: ${error}`
                    }],
                isError: true
            };
        }
    }
}
exports.SystemToolsProvider3P = SystemToolsProvider3P;
