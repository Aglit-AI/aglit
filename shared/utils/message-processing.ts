import { Message } from '../types/message-types.js';

/**
 * Shared utility for processing messages consistently between frontend and backend
 * This ensures token calculations are accurate and consistent
 */

export interface ProcessedMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  originalMessage: Message;
}

export interface MessageProcessingOptions {
  // For variable substitution (backend only)
  chatVariables?: Record<string, string>;
  substituteVariables?: (text: string, variables: Record<string, string>) => string;
  
  // For role normalization
  agentIds?: string[];
}

/**
 * Process a message to get the content that would actually be sent to the model
 * This mimics the backend's message processing logic
 */
export function processMessageForModel(
  message: Message, 
  options: MessageProcessingOptions = {}
): ProcessedMessage {
  const { chatVariables, substituteVariables, agentIds = [] } = options;
  
  // Normalize role (same logic as backend)
  let originalRole = message.from?.id || 'user';
  let role: 'user' | 'assistant' | 'system' = 'user';
  
  if (originalRole === 'system') {
    role = 'user'; // Map system messages to user role so AI treats them as context
  } else if (originalRole.includes('assistant') || agentIds.includes(originalRole)) {
    role = 'assistant';
  } else {
    role = 'user';
  }
  
  // Handle tool messages differently - ONLY use forModel data for tools
  let content = '';
  
  if (message.type === 'tool') {
    // For tool messages, start with empty content and ONLY add forModel data
    content = '';
  } else {
    // For non-tool messages, use original content with variable substitution
    content = message.content || '';
    if (chatVariables && substituteVariables) {
      content = substituteVariables(content, chatVariables);
    }
  }
  
  // Process toolExecutions for data.forModel
  if (message.toolExecutions && Array.isArray(message.toolExecutions)) {
    for (const toolExecution of message.toolExecutions) {
      if (toolExecution.success && toolExecution.data?.forModel) {
        let forModelData = typeof toolExecution.data.forModel === 'string'
          ? toolExecution.data.forModel
          : JSON.stringify(toolExecution.data.forModel, null, 2);

        // Substitute variables if available
        if (chatVariables && substituteVariables) {
          forModelData = substituteVariables(forModelData, chatVariables);
        }

        content += `\n\nTool Execution Result:\n${forModelData}`;
      }
    }
  }
  
  // Check if the message content itself is a tool execution response
  if (message.type === 'tool' && message.content) {
    try {
      const toolResponse = JSON.parse(message.content);
      if (toolResponse.success && toolResponse.data?.forModel) {
        let forModelData = typeof toolResponse.data.forModel === 'string'
          ? toolResponse.data.forModel
          : JSON.stringify(toolResponse.data.forModel, null, 2);

        // Substitute variables if available
        if (chatVariables && substituteVariables) {
          forModelData = substituteVariables(forModelData, chatVariables);
        }

        content += `\n\nTool Execution Result:\n${forModelData}`;
      }
    } catch (error) {
      // If we can't parse the tool response, ignore it
      console.warn('Could not parse tool response for token calculation:', error);
    }
  }
  
  return {
    role,
    content,
    originalMessage: message
  };
}

/**
 * Process an array of messages and calculate accurate token count
 * This should match exactly what gets sent to the model
 */
export function processMessagesForModel(
  messages: Message[],
  options: MessageProcessingOptions = {}
): {
  processedMessages: ProcessedMessage[];
  totalContentLength: number;
  estimatedTokens: number;
} {
  const processedMessages = messages.map(msg => processMessageForModel(msg, options));
  
  const totalContentLength = processedMessages.reduce(
    (total, msg) => total + msg.content.length,
    0
  );
  
  const estimatedTokens = Math.ceil(totalContentLength / 4);
  
  return {
    processedMessages,
    totalContentLength,
    estimatedTokens
  };
}

/**
 * Calculate tokens for frontend without full processing
 * This gives a quick estimate based on forModel data extraction
 */
export function calculateEffectiveTokens(messages: Message[]): {
  totalContentLength: number;
  estimatedTokens: number;
} {
  let totalContentLength = 0;
  
  for (const message of messages) {
    if (message.type === 'tool') {
      // For tool messages, only count forModel data
      let toolContentLength = 0;
      
      // Check toolExecutions first
      if (message.toolExecutions && Array.isArray(message.toolExecutions)) {
        for (const toolExecution of message.toolExecutions) {
          if (toolExecution.success && toolExecution.data?.forModel) {
            const forModelData = typeof toolExecution.data.forModel === 'string'
              ? toolExecution.data.forModel
              : JSON.stringify(toolExecution.data.forModel, null, 2);
            toolContentLength += forModelData.length;
          }
        }
      }
      
      // Check message content for tool response
      if (message.content && toolContentLength === 0) {
        try {
          const toolResponse = JSON.parse(message.content);
          if (toolResponse.success && toolResponse.data?.forModel) {
            const forModelData = typeof toolResponse.data.forModel === 'string'
              ? toolResponse.data.forModel
              : JSON.stringify(toolResponse.data.forModel, null, 2);
            toolContentLength += forModelData.length;
          }
        } catch (error) {
          // If we can't parse, fall back to full content length
          toolContentLength = message.content?.length || 0;
        }
      }
      
      totalContentLength += toolContentLength;
    } else {
      // For non-tool messages, use full content
      totalContentLength += message.content?.length || 0;
    }
  }
  
  const estimatedTokens = Math.ceil(totalContentLength / 4);
  
  return {
    totalContentLength,
    estimatedTokens
  };
}

