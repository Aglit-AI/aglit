import { useChatStateStore } from '../chatStateStore';
import { useMessageStore } from '../messageStore';
import { useToolStore } from '../toolStore';
import { MessageValidation } from './messageValidation';
import { streamRouter } from './streamRouter';
import { StreamUtils } from './streamUtils';

export class MessageStreamHandler {
  static async handleStreamCompletion(
    targetChatId: string,
    myStreamId: string,
    data: {
      text: string;
      done: boolean;
      toolCalls?: any[];
      error?: string;
      message?: string;
      rawContent?: string;
    },
    get: () => any
  ): Promise<void> {
    console.log(
      '🔄 [STREAM-COMPLETION] Starting completion handler for chat:',
      targetChatId,
      'streamId:',
      myStreamId
    );

    // Clean up this stream handler from the router
    streamRouter.removeHandler(myStreamId);

    // Stop streaming using messageStore
    useMessageStore.getState().stopStream(targetChatId);

    // Mark chat with new message (will show green bubble on inactive chats only)
    const { currentChatId } = useChatStateStore.getState();
    console.log(
      '🟢 [GREEN-BUBBLE-DEBUG] Stream complete for chat:',
      targetChatId,
      'Current chat:',
      currentChatId
    );

    // Only show green bubble if user action is needed (has tool calls or not currently active)
    const shouldShowBubble = targetChatId !== currentChatId;
    const hasToolCalls = data.toolCalls && data.toolCalls.length > 0;

    // For now, only show bubble if there are tool calls (which might require approval)
    // The ToolExecutionContext will handle the final decision about whether approval is needed
    if (shouldShowBubble && hasToolCalls) {
      // Don't mark immediately - let ToolExecutionContext decide based on approval requirements
      console.log(
        '🟢 AI response with tools completed - tool execution context will handle bubble:',
        targetChatId
      );
    } else if (shouldShowBubble && !hasToolCalls) {
      // No tools means conversation is complete, no user action needed
      console.log('🟢 AI response completed without tools - no user action needed:', targetChatId);
    } else {
      console.log(
        '🟢 AI response completed - skipping new message indicator for active chat:',
        targetChatId
      );
    }

    // Don't automatically show notifications for every response - only when user action is needed
    // Notifications for actionable items will be handled by ToolExecutionContext

    // Save assistant message to backend
    await MessageStreamHandler.saveAssistantMessage(targetChatId);

    // Store raw content if provided
    if (data.rawContent) {
      MessageStreamHandler.storeRawContent(targetChatId, data.rawContent);
    }

    // Handle tool calls - from stream data first
    if (data.toolCalls && data.toolCalls.length > 0) {
      MessageStreamHandler.handleStreamToolCalls(targetChatId, data.toolCalls);
    } else {
      // Check for tool calls in AI response text using utility function
      MessageValidation.handleToolCallParsing(targetChatId);
    }

    // Final cleanup
    if (get().activeStreamId !== myStreamId) return;
    try {
      if (window.electronAPI?.removeChatStreamListener) {
        window.electronAPI.removeChatStreamListener();
      } else if (window.api?.removeChatStreamListener) {
        window.api.removeChatStreamListener();
      }
    } catch (e) {
      /* noop */
    }

    // Final processing
    await MessageStreamHandler.finalProcessing(targetChatId, data);
  }

  static async showNotificationIfNeeded(targetChatId: string): Promise<void> {
    console.log('🔔 [NOTIFICATION-DEBUG] Checking notification for chat:', targetChatId);
    try {
      if (window.electronAPI && 'showNotification' in window.electronAPI) {
        const { currentChatId } = useChatStateStore.getState();
        const isCurrentChat = currentChatId === targetChatId;
        console.log(
          '🔔 [NOTIFICATION-DEBUG] Current chat:',
          currentChatId,
          'Target chat:',
          targetChatId,
          'Is current:',
          isCurrentChat
        );

        // Only show notification if user is in a different chat
        if (!isCurrentChat) {
          const chat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
          const chatTitle = chat?.title || 'Chat';
          const lastMessage = chat?.messages[chat.messages.length - 1];
          const messagePreview = lastMessage?.content
            ? lastMessage.content.substring(0, 80) + (lastMessage.content.length > 80 ? '...' : '')
            : 'Response complete';

          await (window.electronAPI as any).showNotification({
            title: `💬 ${chatTitle}`,
            body: `🔔 New Message: ${messagePreview}`,
            silent: false,
            icon: 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDgiIGhlaWdodD0iNDgiIHZpZXdCb3g9IjAgMCA0OCA0OCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3Qgd2lkdGg9IjQ4IiBoZWlnaHQ9IjQ4IiByeD0iMTIiIGZpbGw9IiM0Rjc5QTQiLz4KPHN2ZyB3aWR0aD0iMjQiIGhlaWdodD0iMjQiIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgeD0iMTIiIHk9IjEyIj4KPHBhdGggZD0iTTIxIDExLjVBOC4zODcgOC4zODcgMCAwIDEgOS4yNiAyMEgyNFYxMS41WiIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz4KPHBhdGggZD0iTTggMTJIMTZNOCAxNkgxMk04IDIwSDE2IiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjEuNSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+Cjwvc3ZnPgo8L3N2Zz4K',
          });
          console.log('🔔 Desktop notification shown for inactive chat:', targetChatId);
        } else {
          console.log('🔔 Skipping notification for active chat:', targetChatId);
        }
      }
    } catch (error) {
      console.error('Failed to show notification:', error);
    }
  }

  static async saveAssistantMessage(targetChatId: string): Promise<void> {
    const chatsForSave = useChatStateStore.getState().chats;
    const chatForSave = chatsForSave.find(chat => chat.id === targetChatId);
    if (chatForSave) {
      const lastMessage = chatForSave.messages[chatForSave.messages.length - 1];
      if (lastMessage && lastMessage.role === 'assistant') {
        try {
          if (window.electronAPI && 'addMessage' in window.electronAPI) {
            await (window.electronAPI as any).addMessage('default-user', targetChatId, {
              role: 'assistant',
              content: lastMessage.content,
              rawContent: lastMessage.rawContent,
            });
          }
        } catch (error) {
          console.error('🔄 Failed to save assistant message to backend:', error);
        }
      }
    }
  }

  static storeRawContent(targetChatId: string, rawContent: string): void {
    const chatsForRawContent = useChatStateStore.getState().chats;
    const chatForRawContent = chatsForRawContent.find(chat => chat.id === targetChatId);
    if (chatForRawContent) {
      const updatedMessages = [...chatForRawContent.messages];
      const messageIndex = updatedMessages.length - 1;
      if (updatedMessages[messageIndex]) {
        updatedMessages[messageIndex] = {
          ...updatedMessages[messageIndex],
          rawContent: rawContent,
        };
      }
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

  static handleStreamToolCalls(targetChatId: string, toolCalls: any[]): void {
    const actions = StreamUtils.createActionProposals(toolCalls);

    // Add actions to toolStore and message
    useToolStore.getState().proposeActions(targetChatId, actions);

    const currentChats = useChatStateStore.getState().chats;
    const chatForActionUpdate = currentChats.find(chat => chat.id === targetChatId);
    if (chatForActionUpdate) {
      const updatedMessages = [...chatForActionUpdate.messages];
      const messageIndex = updatedMessages.length - 1;
      if (updatedMessages[messageIndex]) {
        // Actions are now parsed dynamically from content, no need to store separately
      }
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

  static async finalProcessing(targetChatId: string, data: any): Promise<void> {
    // Clean content and final processing
    const currentChats = useChatStateStore.getState().chats;
    const chatForToolCheck = currentChats.find(chat => chat.id === targetChatId);
    if (chatForToolCheck) {
      const lastMessage = chatForToolCheck.messages[chatForToolCheck.messages.length - 1];
      if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content.trim()) {
        console.log(`🔍 AI response completed`);

        // Emit an event for tool validation - let the frontend handle it
        const toolCallsInStream = data.toolCalls || [];
        const toolCallsInText = StreamUtils.parseToolCallsFromText(lastMessage.content);
        const totalToolCalls = toolCallsInStream.length + toolCallsInText.length;

        // Handle validation using utility function
        MessageValidation.handleResponseValidation(targetChatId, data, lastMessage);

        // Clean tool_use tags from the displayed message content
        const cleanContent = StreamUtils.cleanToolUseTags(lastMessage.content);

        const chatForContentUpdate = useChatStateStore
          .getState()
          .chats.find(chat => chat.id === targetChatId);
        if (chatForContentUpdate) {
          const updatedMessages = [...chatForContentUpdate.messages];
          const messageIndex = updatedMessages.length - 1;
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              content: cleanContent,
            };
          }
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
    }
  }
}
