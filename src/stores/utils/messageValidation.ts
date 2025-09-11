import { useChatStateStore } from '../chatStateStore';
import { useToolStore } from '../toolStore';
import { useAgentStore } from '../agentStore';
import { useMessageStore } from '../messageStore';
import { getApiUrl } from '../../config/api';
import { StreamUtils } from './streamUtils';

export class MessageValidation {
  // Check if a response is a simple greeting/response that doesn't need tools
  static isSimpleResponse(content: string): boolean {
    const lowerContent = content.toLowerCase();
    // Only consider it simple if it's a pure greeting and very short
    const isGreeting =
      lowerContent.includes('hello') ||
      lowerContent.includes('hi') ||
      lowerContent.includes('how can i assist') ||
      lowerContent.includes('how can i help');

    return (
      isGreeting &&
      content.length < 50 &&
      !lowerContent.includes('tool') &&
      !lowerContent.includes('help')
    );
  }

  // Handle tool validation for completed responses
  static handleResponseValidation(targetChatId: string, data: any, lastMessage: any): void {
    const toolCallsInStream = data.toolCalls || [];
    const toolCallsInText = StreamUtils.parseToolCallsFromText(lastMessage.content);
    const totalToolCalls = toolCallsInStream.length + toolCallsInText.length;
    
    // Check for malformed tool calls first
    const hasMalformedToolCalls = StreamUtils.hasMalformedToolCalls(lastMessage.content);
    if (hasMalformedToolCalls) {
      console.error(`🚨 [MALFORMED-VALIDATION] Detected malformed tool calls in response for chat ${targetChatId}`);
      MessageValidation.handleMalformedToolCalls(targetChatId, lastMessage);
      return; // Don't proceed with normal validation
    }

    // Store validation info for frontend to use - only for complex requests that should have tools
    if (totalToolCalls === 0 && lastMessage.content.trim().length > 0) {
      if (!MessageValidation.isSimpleResponse(lastMessage.content)) {
        console.log(
          `⚠️ AI response completed without tool calls for complex request - need frontend validation`
        );

        // Update the message with validation info
        const chatForValidation = useChatStateStore
          .getState()
          .chats.find(chat => chat.id === targetChatId);
        if (chatForValidation) {
          const updatedMessages = [...chatForValidation.messages];
          const messageIndex = updatedMessages.length - 1;
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              needsToolValidation: true,
            };

            // Update messages directly in the chat state
            const chatState = useChatStateStore.getState();
            const chatIndex = chatState.chats.findIndex(chat => chat.id === targetChatId);
            if (chatIndex !== -1) {
              const updatedChat = {
                ...chatState.chats[chatIndex],
                messages: updatedMessages,
                updatedAt: new Date(),
              };
              const newChats = [...chatState.chats];
              newChats[chatIndex] = updatedChat;
              useChatStateStore.setState({ chats: newChats });
            }
          }
        }
      } else {
        console.log(`✅ Simple conversational response - no tool validation needed`);
      }
    }
  }

  // Handle tool call parsing and action proposals
  static handleToolCallParsing(targetChatId: string): void {
    const currentChats = useChatStateStore.getState().chats;
    const chatForToolParsing = currentChats.find(chat => chat.id === targetChatId);
    if (chatForToolParsing) {
      const lastMessage = chatForToolParsing.messages[chatForToolParsing.messages.length - 1];
      if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content.trim()) {
        const parsedToolCalls = StreamUtils.parseToolCallsFromText(lastMessage.content);

        if (parsedToolCalls.length > 0) {
          console.log(`🔍 Found ${parsedToolCalls.length} tool calls in AI response text`);
          const actions = StreamUtils.createActionProposals(parsedToolCalls);

          useToolStore.getState().proposeActions(targetChatId, actions);

          // Actions are now parsed dynamically from content; background execution
          // is handled by the stream toolCalls path to avoid duplicate runs.
        }
      }
    }
  }

  // Handle malformed tool calls by logging error (removed automatic retry to prevent message flood)
  static async handleMalformedToolCalls(targetChatId: string, lastMessage: any): Promise<void> {
    try {
      console.log(`🔄 [MALFORMED-CORRECTION] Detected malformed tool calls in chat ${targetChatId} - logging error instead of retrying to prevent message flood`);
      console.error(`❌ [MALFORMED-TOOL-CALL] Chat ${targetChatId} - Response contained malformed tool calls. Manual user intervention may be required.`);
      
      // Note: Removed automatic sendMessage retry to prevent excessive message flood
      // Tool calls should be handled by ToolExecution component instead
    } catch (error) {
      console.error(`❌ [MALFORMED-CORRECTION] Error handling malformed tool calls:`, error);
    }
  }
}
