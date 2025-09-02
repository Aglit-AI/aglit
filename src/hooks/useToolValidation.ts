import { useEffect } from 'react';

import { Message } from '../components/types';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';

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

    // Check if this is a simple greeting/response that doesn't need tools
    const content = lastMessage.content?.toLowerCase() || '';
    const isGreeting =
      content.includes('hello') ||
      content.includes('hi') ||
      content.includes('how can i assist') ||
      content.includes('how can i help');

    // Only skip validation for pure greetings, not for task-oriented responses
    if (
      isGreeting &&
      content.length < 50 &&
      !content.includes('tool') &&
      !content.includes('help')
    ) {
      console.log(`🔧 Skipping tool validation for greeting in chat ${chatId}`);
      // Just clear the validation flag without adding system note
      const updatedMessages = [...chat.messages];
      const messageIndex = updatedMessages.length - 1;
      updatedMessages[messageIndex] = {
        ...updatedMessages[messageIndex],
        needsToolValidation: false,
      };
      updateChat(chatId, {
        messages: updatedMessages,
      });
      return;
    }

    console.log(`🔧 Frontend handling tool validation for chat ${chatId}`);

    // Create system note message only for complex responses that should have tools
    const systemNote: Message = {
      id: `system_note_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      role: 'system',
      content:
        "Your response appears incomplete. Please provide tool calls to complete the user's request using the proper format, or use the conversation_complete tool if you have fully addressed their request.",
      timestamp: new Date().toISOString(),
      isSystemValidation: true,
    };

    // Clear the validation flag on the last message and add system note
    const updatedMessages = [...chat.messages];
    const messageIndex = updatedMessages.length - 1;

    // Clear the validation flag
    updatedMessages[messageIndex] = {
      ...updatedMessages[messageIndex],
      needsToolValidation: false,
    };

    // Add system note
    updatedMessages.push(systemNote);

    // Update the chat with both changes
    updateChat(chatId, {
      messages: updatedMessages,
    });

    // Trigger a new AI response with the system note
    const triggerValidationResponse = async () => {
      console.log('🔄 Frontend triggering AI response with tool validation note');
      await sendMessage('', chatId, undefined, true);
    };

    // Use a microtask to ensure UI updates complete first
    Promise.resolve().then(triggerValidationResponse);
  }, [chats, chatId, updateChat, sendMessage]);
}
