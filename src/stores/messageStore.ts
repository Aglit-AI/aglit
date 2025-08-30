import { create } from 'zustand';
import { Message } from '../components/types';
import { useChatStateStore } from './chatStateStore';
import { useToolStore } from './toolStore';

interface MessageState {
  // Streaming state
  activeStreamId: string | null;
  
  // Actions
  sendMessage: (content: string, chatId?: string) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  cancelActiveStream: () => void;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  // State
  activeStreamId: null,
  
  // Actions
  sendMessage: async (content: string, chatId?: string) => {
    const { currentChatId, chats } = useChatStateStore.getState();
    const targetChatId = chatId || currentChatId;
    
    if (!targetChatId) {
      console.error('No target chat ID provided');
      return;
    }

    const newMessage: Message = { role: "user", content };
    
    // Check if the message is already in the chat
    const currentChat = chats.find(chat => chat.id === targetChatId);
    if (!currentChat) return;
    
    const messageAlreadyExists = currentChat.messages.some(m => m.role === 'user' && m.content === content);
    
    if (!messageAlreadyExists) {
      // Update chat with new message
      const currentChat = chats.find(chat => chat.id === targetChatId);
      if (currentChat) {
        const updatedMessages = [...currentChat.messages, newMessage];
        useChatStateStore.getState().updateChat(targetChatId, {
          messages: updatedMessages,
          updatedAt: new Date()
        });
      }
    }

    // Cancel any in-flight stream before starting a new one
    get().cancelActiveStream();

    // Add empty assistant message for streaming with loading state
    const assistantMessage: Message = { role: "assistant", content: "", isLoading: true };
    const chatForAssistantMessage = useChatStateStore.getState().chats.find(chat => chat.id === targetChatId);
    if (chatForAssistantMessage) {
      const updatedMessages = [...chatForAssistantMessage.messages, assistantMessage];
      useChatStateStore.getState().updateChat(targetChatId, {
        messages: updatedMessages,
        updatedAt: new Date()
      });
    }

    try {
      const updatedChats = useChatStateStore.getState().chats;
      const targetChat = updatedChats.find(chat => chat.id === targetChatId);
      if (!targetChat) return;

      // Get all messages including the new one (if it wasn't already added)
      const allMessages = messageAlreadyExists ? targetChat.messages : [...targetChat.messages, newMessage];
      
      // Create a new stream session id and store it
      const myStreamId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      set({ activeStreamId: myStreamId });

      // Remove any existing listeners first (guard in case preload isn't available)
      try {
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) {
        console.warn('Failed to remove chat stream listeners:', e);
      }
      
      // Set up streaming listener with small buffer to avoid flicker of short fragments
      let streamBuffer = '';
      let flushTimer: any = null;
      const flush = () => {
        if (!streamBuffer) return;
        const chunk = streamBuffer;
        streamBuffer = '';
        const chatForUpdate = useChatStateStore.getState().chats.find(chat => chat.id === targetChatId);
        if (chatForUpdate) {
          const updatedMessages = [...chatForUpdate.messages];
          const lastMessage = updatedMessages[updatedMessages.length - 1];
          if (lastMessage && lastMessage.role === 'assistant') {
            updatedMessages[updatedMessages.length - 1] = {
              ...lastMessage,
              content: lastMessage.content + chunk,
              isLoading: false // Remove loading state when first content arrives
            };
          }
          useChatStateStore.getState().updateChat(targetChatId, {
            messages: updatedMessages,
            updatedAt: new Date()
          });
        }
      };

      const streamHandler = async (data: { text: string, done: boolean }) => {
        // Ignore updates from stale streams
        if (get().activeStreamId !== myStreamId) return;
        

        // Buffer short fragments to reduce flicker
        streamBuffer += data.text || '';
        const shouldFlush = data.done || streamBuffer.length >= 48 || /[.!?\n]/.test(streamBuffer);
        if (shouldFlush) {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          flush();
        } else if (!flushTimer) {
          flushTimer = setTimeout(() => { flush(); flushTimer = null; }, 200);
        }

        // When streaming is done, check for tool calls in AI response
        if (data.done) {
          if (get().activeStreamId !== myStreamId) return;
          try {
            if (window.electronAPI?.removeChatStreamListener) {
              window.electronAPI.removeChatStreamListener();
            } else if (window.api?.removeChatStreamListener) {
              window.api.removeChatStreamListener();
            }
          } catch (e) { /* noop */ }
          
          // Flush any remaining buffer
          try { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } flush(); } catch (e) { void e; }

          // Get the AI response and check for proper tool calls
          const currentChats = useChatStateStore.getState().chats;
          const chatForToolCheck = currentChats.find(chat => chat.id === targetChatId);
          if (chatForToolCheck) {
            const lastMessage = chatForToolCheck.messages[chatForToolCheck.messages.length - 1];
            if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content.trim()) {
              console.log('🔍 AI response completed, checking for tools in:', lastMessage.content);
              console.log('🔍 Full AI response:', JSON.stringify(lastMessage.content, null, 2));
              
              // Execute tools in the AI response
              try {
                await useToolStore.getState().executeToolsInMessage(targetChatId, chatForToolCheck.messages.length - 1, lastMessage.content);
              } catch (error) {
                console.error('Error executing tools:', error);
              }
              
              // Clean tool_use tags from the displayed message content
              const cleanContent = lastMessage.content.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '').trim();
              
              // Update the message with cleaned content
              const chatForContentUpdate = useChatStateStore.getState().chats.find(chat => chat.id === targetChatId);
              if (chatForContentUpdate) {
                const updatedMessages = [...chatForContentUpdate.messages];
                const messageIndex = updatedMessages.length - 1;
                if (updatedMessages[messageIndex]) {
                  updatedMessages[messageIndex] = {
                    ...updatedMessages[messageIndex],
                    content: cleanContent
                  };
                }
                useChatStateStore.getState().updateChat(targetChatId, {
                  messages: updatedMessages,
                  updatedAt: new Date()
                });
              }
            }
          }
        }
      };

      // Set up the stream listener
      try {
        if (window.electronAPI?.onChatStream) {
          window.electronAPI.onChatStream(streamHandler);
        } else if (window.api?.onChatStream) {
          window.api.onChatStream(streamHandler);
        }
      } catch (e) {
        console.warn('Failed to set up chat stream listener:', e);
      }

            // Send the message to the backend via Electron IPC
      try {
        if (window.electronAPI?.sendChatMessage) {
          await window.electronAPI.sendChatMessage({
            messages: allMessages,
            provider: useChatStateStore.getState().provider,
            model: useChatStateStore.getState().selectedModel
          });
        } else {
          // Fallback: simulate a response
          setTimeout(() => {
            if (get().activeStreamId === myStreamId) {
              streamHandler({ text: "I'm sorry, but I'm not connected to a backend service. Please check your configuration.", done: true });
            }
          }, 1000);
        }
      } catch (error) {
        console.error('Failed to send message:', error);
        if (get().activeStreamId === myStreamId) {
          streamHandler({ text: "Sorry, I encountered an error while processing your request. Please try again.", done: true });
        }
      }

    } catch (error) {
      console.error('Error in sendMessage:', error);
      
      // Update assistant message with error
      useChatStateStore.setState(state => ({
        chats: state.chats.map(chat => {
          if (chat.id === targetChatId) {
            const updatedMessages = [...chat.messages];
            const lastMessage = updatedMessages[updatedMessages.length - 1];
            if (lastMessage && lastMessage.role === 'assistant') {
              updatedMessages[updatedMessages.length - 1] = {
                ...lastMessage,
                content: 'Sorry, I encountered an error while processing your request. Please try again.',
                isLoading: false
              };
            }
            return { ...chat, messages: updatedMessages, updatedAt: new Date() };
          }
          return chat;
        })
      }));
      
      // Clear active stream
      set({ activeStreamId: null });
    }
  },

  updateMessageContent: (chatId: string, messageIndex: number, content: string) => {
    useChatStateStore.setState(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === chatId) {
          const updatedMessages = [...chat.messages];
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              content
            };
          }
          return { ...chat, messages: updatedMessages };
        }
        return chat;
      })
    }));
  },

  cancelActiveStream: () => {
    const { activeStreamId } = get();
    if (activeStreamId) {
      try {
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) {
        console.warn('Failed to remove chat stream listeners:', e);
      }
      set({ activeStreamId: null });
    }
  }
}));
