import { useChatStateStore } from '../chatStateStore';
import api from '../../services/api';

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

        if (api.getEnvironmentInfo().isElectron) {
          await api.showNotification(
            'Chat Response Ready',
            `Response ready in "${completedChat.title || 'Chat'}"`,
            false
          );

          console.log('✅ Desktop notification sent successfully');
        } else {
          console.warn('⚠️ Desktop notifications not available in web environment');
        }

        // Don't mark with green bubble since this is for completed responses (no user action needed)
        console.log(`✅ Chat completion notification sent for ${targetChatId}`);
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
