import { useChatStateStore } from '../chatStateStore';

export class NotificationUtils {
  // Show desktop notification for completed chat responses
  static async showChatCompletionNotification(targetChatId: string): Promise<void> {
    try {
      const currentChats = useChatStateStore.getState().chats;
      const currentChatId = useChatStateStore.getState().currentChatId;
      const completedChat = currentChats.find(chat => chat.id === targetChatId);

      // Only show notification if this is not the currently active chat
      const isCurrentChat = currentChatId === targetChatId;

      if (completedChat && !isCurrentChat) {
        console.log(`🔔 Showing desktop notification for completed chat: ${targetChatId}`);

        if (window.electronAPI?.showNotification) {
          await window.electronAPI.showNotification({
            title: 'Chat Response Ready',
            body: `Response ready in "${completedChat.title || 'Chat'}"`,
            silent: false,
          });

          console.log('✅ Desktop notification sent successfully');
        } else {
          console.warn('⚠️ Desktop notifications not available');
        }

        // Mark chat as having new messages and show green bubble
        await useChatStateStore.getState().markChatWithNewMessage(targetChatId, true);
        console.log(`✅ Marked chat ${targetChatId} with green bubble for new message`);
      } else if (isCurrentChat) {
        console.log(`ℹ️ Not showing notification for active chat: ${targetChatId}`);
      }
    } catch (error) {
      console.error('Failed to show completion notification:', error);
    }
  }

  // Update chat context for notifications
  static async updateChatContext(targetChatId: string): Promise<void> {
    try {
      const chatState = useChatStateStore.getState();
      const targetChat = chatState.chats.find(chat => chat.id === targetChatId);

      if (targetChat) {
        // Update the chat to ensure it's properly saved and marked as updated
        await chatState.updateChat(targetChatId, {
          updatedAt: new Date(),
          isStreaming: false,
        });

        console.log(`✅ Updated chat context for ${targetChatId}`);
      }
    } catch (error) {
      console.error('Failed to update chat context:', error);
    }
  }
}
