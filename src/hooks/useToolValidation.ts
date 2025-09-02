import { useEffect, useRef } from 'react';

import { Message } from '../components/types';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import { useStreamingStore } from '../stores/streamingStore';
import { StreamUtils } from '../stores/utils/streamUtils';

export function useToolValidation(chatId: string) {
  const { chats, updateChat } = useChatStateStore();
  const { sendMessage } = useMessageStore();
  const processedMessagesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return;

    // Find the last message that needs tool validation
    const lastMessage = chat.messages[chat.messages.length - 1];
    if (!lastMessage || !lastMessage.needsToolValidation || lastMessage.role !== 'assistant') {
      return;
    }

    // Parse tool calls from the message content
    const rawContent = lastMessage.rawContent || lastMessage.content;
    const toolCalls = StreamUtils.parseToolCallsFromText(rawContent);
    const tools = StreamUtils.createActionProposals(toolCalls);

    // Check if this is a terminal state
    let isTerminalState = false;
    let terminalReason = '';

    if (tools.length > 0) {
      // Check if any tools are conversation_complete or prompt_user
      const hasConversationComplete = tools.some(tool => tool.tool === 'conversation_complete');
      const hasPromptUser = tools.some(tool => tool.tool === 'prompt_user');

      if (hasConversationComplete) {
        isTerminalState = true;
        terminalReason = 'has conversation_complete tool';
      } else if (hasPromptUser) {
        isTerminalState = true;
        terminalReason = 'has prompt_user tool';
      } else {
        // Check if any tools are in pending status (waiting for approval)
        const hasPendingTools = tools.some(tool => {
          // Look up the tool status in the message metadata
          const toolStatus = (lastMessage as any)[`_tool_${tool.id}`]?.status || tool.status;
          return toolStatus === 'pending' || !toolStatus; // No status means pending
        });

        if (hasPendingTools) {
          isTerminalState = true;
          terminalReason = 'has pending tools awaiting approval';
        }
      }
    }

    if (isTerminalState) {
      console.log(
        `🔧 Skipping tool validation - message is in terminal state (${terminalReason}) in chat ${chatId}`
      );
      // Clear the flag since this is a terminal state
      const updatedMessages = [...chat.messages];
      const messageIdx = updatedMessages.length - 1;
      updatedMessages[messageIdx] = {
        ...updatedMessages[messageIdx],
        needsToolValidation: false,
      };
      updateChat(chatId, {
        messages: updatedMessages,
      });
      return;
    }

    // Check if we've already processed this message to avoid re-execution on navigation
    const messageKey = `${chatId}-${lastMessage.id}`;
    if (processedMessagesRef.current.has(messageKey)) {
      console.log(
        `🔧 Skipping already processed message validation for chat ${chatId}, message ${lastMessage.id}`
      );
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
      // Mark as processed and clear the validation flag without adding system note
      processedMessagesRef.current.add(messageKey);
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

    // Mark as processed to prevent re-execution
    processedMessagesRef.current.add(messageKey);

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
