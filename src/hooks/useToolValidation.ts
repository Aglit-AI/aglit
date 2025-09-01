import { useEffect } from 'react';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import { Message } from '../components/types';

export function useToolValidation(chatId: string) {
  const { chats, updateChat } = useChatStateStore();
  const { sendMessage } = useMessageStore();

  useEffect(() => {
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return;

    // Find the last message that needs tool validation
    const lastMessage = chat.messages[chat.messages.length - 1];
    if (!lastMessage || !lastMessage.needsToolValidation || lastMessage.role !== 'assistant') {
      return;
    }

    console.log(`🔧 Frontend handling tool validation for chat ${chatId}`);

    // Create system note message
    const systemNote: Message = {
      id: `system_note_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      role: 'system',
      content: 'Your response did not use the required tool format. Please respond using proper tool calls with the <function_calls> format to complete the user\'s request. Every response must include at least one tool call. If you have fully completed the user\'s request, use the conversation_complete tool.',
      timestamp: new Date().toISOString(),
      isSystemValidation: true
    };

    // Clear the validation flag on the last message and add system note
    const updatedMessages = [...chat.messages];
    const messageIndex = updatedMessages.length - 1;
    
    // Clear the validation flag
    updatedMessages[messageIndex] = {
      ...updatedMessages[messageIndex],
      needsToolValidation: false
    };
    
    // Add system note
    updatedMessages.push(systemNote);

    // Update the chat with both changes
    updateChat(chatId, {
      messages: updatedMessages
    });

    // Trigger a new AI response with the system note
    setTimeout(async () => {
      console.log('🔄 Frontend triggering AI response with tool validation note');
      await sendMessage('', chatId, undefined, true);
    }, 500);

  }, [chats, chatId, updateChat, sendMessage]);
}