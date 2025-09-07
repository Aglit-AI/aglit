import { Message } from '../types/message-types.js';
import jsonic from 'jsonic';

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
          const toolResponse = jsonic(message.content);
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

