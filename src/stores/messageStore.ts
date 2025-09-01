import { create } from 'zustand';
import { Message } from '../components/types';
import { ProposedAction } from '../components/chat/ActionProposal';
import { useChatStateStore } from './chatStateStore';
import { useToolStore } from './toolStore';
import { useModelStore } from './modelStore';
import { useAgentStore } from './agentStore';
import { StreamUtils } from './utils/streamUtils';

interface MessageState {
  // Streaming state (deprecated - now managed per-chat in chatStateStore)
  activeStreamId: string | null;
  
  // Actions
  sendMessage: (content: string, chatId?: string, agentId?: string, isHiddenFromUser?: boolean) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  cancelActiveStream: (chatId?: string) => void;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  // State
  activeStreamId: null,
  
  // Actions
  sendMessage: async (content: string, chatId?: string, agentId?: string, isHiddenFromUser?: boolean) => {
    // DEBUG: Log all messages being sent
    console.log(`📤 [MESSAGE-DEBUG] Sending message:`, {
      content: content.substring(0, 100) + (content.length > 100 ? '...' : ''),
      chatId,
      agentId,
      isHiddenFromUser,
      timestamp: new Date().toISOString(),
      stackTrace: new Error().stack?.split('\n').slice(1, 4).join(' | ')
    });
    
    const { currentChatId, chats } = useChatStateStore.getState();
    const targetChatId = chatId || currentChatId;
    
    if (!targetChatId) {
      console.error('No target chat ID provided');
      return;
    }

    const newMessage: Message = { role: "user", content, isHiddenFromUser };
    
    // Check if the message already exists in the chat (to avoid duplication)
    const currentChat = chats.find(chat => chat.id === targetChatId);
    if (!currentChat) return;
    
    // Check if this exact message already exists
    const messageExists = currentChat.messages.some(msg => 
      msg.role === 'user' && msg.content === content
    );
    
    if (!messageExists) {
      // Add the new message to the chat
      await useChatStateStore.getState().addMessageToChat(targetChatId, newMessage);
    } else {
      console.log('🔄 Message already exists, skipping duplicate but continuing with AI response');
    }

    // Cancel any in-flight stream before starting a new one
    get().cancelActiveStream();

    console.log('🔄 Starting AI response for message:', content, 'in chat:', targetChatId);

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

      // Get all messages including the new one
      const allMessages = targetChat.messages;
      
      // Create a new stream session id and start streaming for the specific chat
      const myStreamId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      set({ activeStreamId: myStreamId });
      useChatStateStore.getState().startStreaming(targetChatId);

      // Remove any existing listeners first
      try {
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) {
        console.warn('Failed to remove chat stream listeners:', e);
      }
      
      // Set up streaming listener with buffer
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

      const streamHandler = async (data: { text: string, done: boolean, toolCalls?: any[], error?: string, message?: string, rawContent?: string }) => {
        // Ignore updates from stale streams
        if (get().activeStreamId !== myStreamId) return;
        
        // Check for error responses that require regeneration
        if (data.error === 'INVALID_TOOL_FORMAT') {
          console.log('🔄 Tool format error detected, requesting regeneration');
          
          // Add error message to chat
          const currentChats = useChatStateStore.getState().chats;
          const chatForError = currentChats.find(chat => chat.id === targetChatId);
          if (chatForError) {
            const updatedMessages = [...chatForError.messages];
            const lastMessageIndex = updatedMessages.length - 1;
            if (updatedMessages[lastMessageIndex]) {
              updatedMessages[lastMessageIndex] = {
                ...updatedMessages[lastMessageIndex],
                content: data.message || 'Please regenerate your response using the correct tool format.',
                role: 'assistant'
              };
            }
            useChatStateStore.getState().updateChat(targetChatId, {
              messages: updatedMessages,
              updatedAt: new Date()
            });
          }
          
          // Request regeneration
          setTimeout(() => {
            const currentChats = useChatStateStore.getState().chats;
            const chatForRegeneration = currentChats.find(chat => chat.id === targetChatId);
            if (chatForRegeneration) {
              const lastUserMessage = chatForRegeneration.messages[chatForRegeneration.messages.length - 2];
              if (lastUserMessage && lastUserMessage.role === 'user') {
                get().sendMessage(lastUserMessage.content, targetChatId, undefined);
              }
            }
          }, 1000);
          return;
        }
        
        // Buffer short fragments to reduce flicker
        streamBuffer += data.text || '';
        const shouldFlush = data.done || streamBuffer.length >= 48 || /[.!?\n]/.test(streamBuffer);
        if (shouldFlush) {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          flush();
        } else if (!flushTimer) {
          flushTimer = setTimeout(() => { flush(); flushTimer = null; }, 200);
        }

        // When streaming is done
        if (data.done) {
          console.log('🔄 Streaming completed, saving assistant message to backend...');
          
          // Stop streaming for this specific chat and mark as having new messages if not current
          useChatStateStore.getState().stopStreaming(targetChatId);
          useChatStateStore.getState().markChatWithNewMessage(targetChatId);
          
          // Show notification for completed message
          try {
            if (window.electronAPI && 'showNotification' in window.electronAPI) {
              const { currentChatId } = useChatStateStore.getState();
              const isCurrentChat = currentChatId === targetChatId;
              
              if (!isCurrentChat) {
                // Only show notification if this is not the currently viewed chat
                await (window.electronAPI as any).showNotification({
                  title: 'Enterprise Desktop',
                  body: 'New message received',
                  silent: false
                });
                console.log('🔔 Notification shown for completed message');
              }
            }
          } catch (error) {
            console.error('Failed to show notification:', error);
          }
          
          // Save assistant message to backend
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
                    proposedActions: lastMessage.proposedActions
                  });
                  console.log('🔄 Assistant message saved to backend successfully');
                }
              } catch (error) {
                console.error('🔄 Failed to save assistant message to backend:', error);
              }
            }
          }
          
          // Store raw content if provided
          if (data.rawContent) {
            const chatsForRawContent = useChatStateStore.getState().chats;
            const chatForRawContent = chatsForRawContent.find(chat => chat.id === targetChatId);
            if (chatForRawContent) {
              const updatedMessages = [...chatForRawContent.messages];
              const messageIndex = updatedMessages.length - 1;
              if (updatedMessages[messageIndex]) {
                updatedMessages[messageIndex] = {
                  ...updatedMessages[messageIndex],
                  rawContent: data.rawContent
                };
              }
              useChatStateStore.getState().updateChat(targetChatId, {
                messages: updatedMessages,
                updatedAt: new Date()
              });
            }
          }
          
          // Handle tool calls - from stream data first
          if (data.toolCalls && data.toolCalls.length > 0) {
            console.log(`🔍 Found ${data.toolCalls.length} tool calls in stream data`);
            const actions = StreamUtils.createActionProposals(data.toolCalls);
            
            // Add actions to toolStore and message
            useToolStore.getState().proposeActions(targetChatId, actions);
            
            const currentChats = useChatStateStore.getState().chats;
            const chatForActionUpdate = currentChats.find(chat => chat.id === targetChatId);
            if (chatForActionUpdate) {
              const updatedMessages = [...chatForActionUpdate.messages];
              const messageIndex = updatedMessages.length - 1;
              if (updatedMessages[messageIndex]) {
                updatedMessages[messageIndex] = {
                  ...updatedMessages[messageIndex],
                  proposedActions: actions
                };
              }
              useChatStateStore.getState().updateChat(targetChatId, {
                messages: updatedMessages,
                updatedAt: new Date()
              });
            }
          } else {
            // Check for tool calls in AI response text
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
                  
                  const updatedMessages = [...chatForToolParsing.messages];
                  const messageIndex = updatedMessages.length - 1;
                  if (updatedMessages[messageIndex]) {
                    updatedMessages[messageIndex] = {
                      ...updatedMessages[messageIndex],
                      proposedActions: actions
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
          
          // Final cleanup
          if (get().activeStreamId !== myStreamId) return;
          try {
            if (window.electronAPI?.removeChatStreamListener) {
              window.electronAPI.removeChatStreamListener();
            } else if (window.api?.removeChatStreamListener) {
              window.api.removeChatStreamListener();
            }
          } catch (e) { /* noop */ }
          
          // Flush any remaining buffer
          try { 
            if (flushTimer) { 
              clearTimeout(flushTimer); 
              flushTimer = null; 
            } 
            flush(); 
          } catch (e) { void e; }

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
              
              // Store validation info for frontend to use
              if (totalToolCalls === 0 && lastMessage.content.trim().length > 0) {
                console.log(`⚠️ AI response completed without any tool calls - need frontend validation`);
                
                // Update the message with validation info
                const chatForValidation = useChatStateStore.getState().chats.find(chat => chat.id === targetChatId);
                if (chatForValidation) {
                  const updatedMessages = [...chatForValidation.messages];
                  const messageIndex = updatedMessages.length - 1;
                  if (updatedMessages[messageIndex]) {
                    updatedMessages[messageIndex] = {
                      ...updatedMessages[messageIndex],
                      needsToolValidation: true
                    };
                    
                    useChatStateStore.getState().updateChat(targetChatId, {
                      messages: updatedMessages
                    });
                  }
                }
              }
              
              // Clean tool_use tags from the displayed message content
              const cleanContent = StreamUtils.cleanToolUseTags(lastMessage.content);
              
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

      // Send message to backend
      try {
        if (window.electronAPI?.sendChatMessage) {
          // Get model configuration
          let provider = 'ollama';
          let model = 'qwen3:latest';
          const defaultAgentId = agentId || 'executive-assistant-default';
          const userId = 'default-user';
          
          if (defaultAgentId) {
            const currentAgent = useAgentStore.getState().agents.find(a => a.id === defaultAgentId);
            if (currentAgent?.model) {
              model = currentAgent.model;
              console.log('🔧 Using agent configured model:', model);
            } else {
              const currentModel = useModelStore.getState().getCurrentModel();
              provider = currentModel?.provider?.id || 'ollama';
              model = currentModel?.model?.id || 'qwen3:latest';
              console.log('🔧 Using global model store fallback:', { provider, model });
            }
          } else {
            const currentModel = useModelStore.getState().getCurrentModel();
            provider = currentModel?.provider?.id || 'ollama';
            model = currentModel?.model?.id || 'qwen3:latest';
            console.log('🔧 Using global model store (no agent):', { provider, model });
          }
          
          // Get system prompt
          let systemPrompt = '';
          if (defaultAgentId) {
            const currentAgent = useAgentStore.getState().agents.find(a => a.id === defaultAgentId);
            systemPrompt = currentAgent?.systemPrompt || '';
          }
          if (!systemPrompt) {
            systemPrompt = localStorage.getItem('systemPrompt') || '';
          }
          
          const params = {
            messages: allMessages,
            provider,
            model,
            systemPrompt,
            agentId: defaultAgentId,
            userId
          };
          
          console.log('🔧 Sending chat message with params:', params);
          const result = await window.electronAPI.sendChatMessage(params);
          
          // For streaming responses, wait for completion
          if (result.streaming) {
            console.log('🔧 Waiting for streaming to complete...');
            return new Promise<void>((resolve) => {
              const checkStreamingComplete = () => {
                const currentChat = useChatStateStore.getState().chats.find(chat => chat.id === targetChatId);
                if (currentChat) {
                  const lastMessage = currentChat.messages[currentChat.messages.length - 1];
                  if (lastMessage && lastMessage.role === 'assistant' && !lastMessage.isLoading) {
                    console.log('🔧 Streaming completed, resolving promise');
                    resolve();
                    return;
                  }
                }
                setTimeout(checkStreamingComplete, 100);
              };
              checkStreamingComplete();
            });
          }
        } else {
          // Fallback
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
      
      // Clear active stream and stop streaming for the chat
      set({ activeStreamId: null });
      useChatStateStore.getState().stopStreaming(targetChatId);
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

  cancelActiveStream: (chatId?: string) => {
    console.log('🔄 [MESSAGE-STREAM] Canceling active stream for chat:', chatId);
    const { activeStreamId } = get();
    if (activeStreamId) {
      try {
        console.log('🔄 [MESSAGE-STREAM] Removing stream listeners...');
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) {
        console.warn('🔄 [MESSAGE-STREAM] Failed to remove chat stream listeners:', e);
      }
      set({ activeStreamId: null });
      
      // Stop streaming for specific chat or current chat
      try {
        const { currentChatId } = useChatStateStore.getState();
        const targetChatId = chatId || currentChatId;
        if (targetChatId) {
          console.log('🔄 [MESSAGE-STREAM] Stopping streaming for chat:', targetChatId);
          useChatStateStore.getState().stopStreaming(targetChatId);
        }
      } catch (error) {
        console.error('🔄 [MESSAGE-STREAM] CRASH in cancelActiveStream:', error);
      }
    }
  }
}));