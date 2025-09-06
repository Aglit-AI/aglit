import { ToolExecutionResponse } from '../../../shared/types/api.js';
import { ContextManager } from '../../services/context-manager.js';
import { Chat } from '../../../shared/types/message-types.js';

/**
 * Middleware that processes tool responses for context optimization using chat-specific storage
 */
export class ContextMiddleware {
  private contextManager: ContextManager;

  constructor(contextManager: ContextManager) {
    this.contextManager = contextManager;
  }

  /**
   * Optimize response data for model context only
   * Tools can call this method to get context-optimized version for the model
   */
  async optimizeResponseData(
    data: any, 
    toolName: string,
    chat: Chat
  ): Promise<{ forUI: unknown; forModel: any }> {
    console.log(`🔧 [CONTEXT OPTIMIZATION] Starting optimization for tool ${toolName} in chat ${chat.id}`);
    console.log(`🔧 [CONTEXT OPTIMIZATION] Input data keys:`, Object.keys(data || {}));
    
    // Generic optimization - process recursively for any remaining long strings
    const forModel = await this.processDataRecursively(data, toolName, chat, 'model');
    const forUI = data; // UI gets original data unchanged
    
    console.log(`🔧 [CONTEXT OPTIMIZATION] Result - Original: ${JSON.stringify(data).length} chars, Optimized: ${JSON.stringify(forModel).length} chars`);
    
    return { forUI, forModel };
  }


  /**
   * Create a variable in the chat's context storage (public method for tools to use)
   */
  createChatVariable(value: string, chat: Chat): string {
    // Initialize contextVariables if it doesn't exist
    if (!chat.contextVariables) {
      chat.contextVariables = {};
    }

    // Check if this value already exists
    for (const [varName, existingValue] of Object.entries(chat.contextVariables)) {
      if (existingValue === value) {
        return varName;
      }
    }

    // Create new variable
    const varCounter = Object.keys(chat.contextVariables).length + 1;
    const varName = `VAR_${varCounter}`;
    chat.contextVariables[varName] = value;
    
    console.log(`📝 Created variable ${varName} for ${value.length} chars in chat ${chat.id}`);
    return varName;
  }

  /**
   * Create a vector set in the chat's context storage (public method for tools to use)
   */
  async createChatVectorSet(text: string, chat: Chat): Promise<string> {
    // Initialize contextVectorSets if it doesn't exist
    if (!chat.contextVectorSets) {
      chat.contextVectorSets = {};
    }

    const setCounter = Object.keys(chat.contextVectorSets).length + 1;
    const setId = `VEC_${setCounter}`;
    
    // Store vector set metadata (actual vectorization would happen here)
    chat.contextVectorSets[setId] = {
      originalLength: text.length,
      createdAt: new Date().toISOString(),
      // In a real implementation, we'd store the vector index path or chunks
    };
    
    console.log(`🔍 Created vector set ${setId} for ${text.length} chars in chat ${chat.id}`);
    return setId;
  }

  /**
   * Get variable value from chat context
   */
  getChatVariable(varName: string, chat: Chat): string | undefined {
    return chat.contextVariables?.[varName];
  }

  /**
   * Substitute variables in text using chat's context variables
   */
  substituteVariables(text: string, chat: Chat): string {
    if (!chat.contextVariables) return text;
    
    let result = text;
    for (const [varName, value] of Object.entries(chat.contextVariables)) {
      const pattern = new RegExp(`\\$\\{${varName}\\}`, 'g');
      result = result.replace(pattern, value);
    }
    return result;
  }

  // Process data recursively to optimize long content
  private async processDataRecursively(
    data: any, 
    toolName: string, 
    chat: any, 
    target: 'ui' | 'model'
  ): Promise<any> {
    if (!data || typeof data !== 'object') {
      return data;
    }

    if (Array.isArray(data)) {
      // For arrays, process each item
      const processedArray = await Promise.all(
        data.map(item => this.processDataRecursively(item, toolName, chat, target))
      );
      return processedArray;
    }

    // For objects, check each property
    const result: any = {};
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === 'string' && value.length > 1000) {
        // Long string - create variable for it
        const preview = value.substring(0, 200) + '...';
        const varName = this.contextManager.createVariable(value, chat.id);
        result[key] = `${preview}\${${varName}}`;
      } else if (typeof value === 'object') {
        // Recursively process nested objects
        result[key] = await this.processDataRecursively(value, toolName, chat, target);
      } else {
        result[key] = value;
      }
    }

    return result;
  }
}