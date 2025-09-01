import { create } from 'zustand';
import { Message } from '../components/types';
import { ProposedAction } from '../components/chat/ActionProposal';
import { useChatStateStore } from './chatStateStore';
import { useToolStore } from './toolStore'; // DEPRECATED: migrate to ActionExecutionProvider context
import { useModelStore } from './modelStore';
import { useAgentStore } from './agentStore';

interface MessageState {
  // Streaming state
  activeStreamId: string | null;
  
  // Actions
  sendMessage: (content: string, chatId?: string, agentId?: string, isHiddenFromUser?: boolean) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  cancelActiveStream: () => void;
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
                // Send the same user message again to trigger regeneration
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

        // When streaming is done, check for tool calls in AI response and store rawContent
        if (data.done) {
          console.log('🔄 Streaming completed, saving assistant message to backend...');
          
          // Get the final assistant message content
          const chatsForSave = useChatStateStore.getState().chats;
          const chatForSave = chatsForSave.find(chat => chat.id === targetChatId);
          if (chatForSave) {
            const lastMessage = chatForSave.messages[chatForSave.messages.length - 1];
            if (lastMessage && lastMessage.role === 'assistant') {
              // Save the assistant message to backend
              try {
                if (window.electronAPI && 'addMessage' in window.electronAPI) {
                  await (window.electronAPI as any).addMessage('default-user', targetChatId, {
                    role: 'assistant',
                    content: lastMessage.content,
                    rawContent: lastMessage.rawContent,
                    proposedActions: lastMessage.proposedActions
                  });
                  console.log('🔄 Assistant message saved to backend successfully');
                } else {
                  // Fallback to direct HTTP call
                  const response = await fetch(`http://localhost:8080/chats/default-user/${targetChatId}/messages`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      role: 'assistant',
                      content: lastMessage.content,
                      rawContent: lastMessage.rawContent,
                      proposedActions: lastMessage.proposedActions
                    })
                  });
                  if (response.ok) {
                    console.log('🔄 Assistant message saved to backend via HTTP successfully');
                  } else {
                    console.log('🔄 Failed to save assistant message via HTTP:', response.status);
                  }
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
          // Check if we have tool calls in the stream data (only process once per stream)
          if (data.toolCalls && data.toolCalls.length > 0 && data.done) {
            // Reduced logging - only log essential info
            console.log(`🔍 Found ${data.toolCalls.length} tool calls in stream data`);
            
            const actions: ProposedAction[] = [];
            
            // Create action proposals from the tool calls
            for (const toolCall of data.toolCalls) {
              const action = {
                id: `${toolCall.name}_${Math.random().toString(36).substr(2, 6)}`,
                tool: toolCall.name,
                arguments: toolCall.arguments || {},
                description: `Execute ${toolCall.name} with arguments: ${JSON.stringify(toolCall.arguments || {})}`
              };
              
              actions.push(action);
              
              // DISABLED: ToolStore is deprecated - ActionExecutionProvider handles all tool execution
              // useToolStore.getState().setActionStatus(action.id, 'pending');
            }
            
            // DEPRECATED: Add all actions to the toolStore - migrate to ActionExecutionProvider
            useToolStore.getState().proposeActions(targetChatId, actions);
            
            // Add actions to the message (replace any existing ones to prevent duplicates)
            const currentChats = useChatStateStore.getState().chats;
            const chatForActionUpdate = currentChats.find(chat => chat.id === targetChatId);
            if (chatForActionUpdate) {
              const updatedMessages = [...chatForActionUpdate.messages];
              const messageIndex = updatedMessages.length - 1;
              if (updatedMessages[messageIndex]) {
                updatedMessages[messageIndex] = {
                  ...updatedMessages[messageIndex],
                  proposedActions: actions // Replace instead of append to prevent duplicates
                };
              }
              useChatStateStore.getState().updateChat(targetChatId, {
                messages: updatedMessages,
                updatedAt: new Date()
              });
              // Reduced logging - only log essential info
              console.log(`🔍 Added ${actions.length} action proposals to message and toolStore`);
            }
          } else {
            // Also check for tool calls in the AI response text if not in stream data
            const currentChats = useChatStateStore.getState().chats;
            const chatForToolParsing = currentChats.find(chat => chat.id === targetChatId);
            if (chatForToolParsing) {
              const lastMessage = chatForToolParsing.messages[chatForToolParsing.messages.length - 1];
              if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content.trim()) {
                // Parse tool calls from the AI response
                const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
                let match;
                const parsedToolCalls: any[] = [];
                
                while ((match = toolCallPattern.exec(lastMessage.content)) !== null) {
                  try {
                    const toolCall = JSON.parse(match[1].trim());
                    if (toolCall.name && toolCall.arguments) {
                      parsedToolCalls.push({
                        name: toolCall.name,
                        arguments: toolCall.arguments
                      });
                    }
                  } catch (e) {
                    console.log('Failed to parse tool call from message:', match[1]);
                  }
                }
                
                // Create actions from parsed tool calls
                if (parsedToolCalls.length > 0) {
                  // Reduced logging - only log essential info
                  console.log(`🔍 Found ${parsedToolCalls.length} tool calls in AI response text`);
                  
                  const actions: ProposedAction[] = [];
                  
                  for (const toolCall of parsedToolCalls) {
                    const action = {
                      id: `${toolCall.name}_${Math.random().toString(36).substr(2, 6)}`,
                      tool: toolCall.name,
                      arguments: toolCall.arguments || {},
                      description: `Execute ${toolCall.name} with arguments: ${JSON.stringify(toolCall.arguments || {})}`
                    };
                    
                    actions.push(action);
                    // DISABLED: ToolStore is deprecated - ActionExecutionProvider handles all tool execution
                    // useToolStore.getState().setActionStatus(action.id, 'pending');
                  }
                  
                  // DEPRECATED: Add actions to toolStore - migrate to ActionExecutionProvider
                  useToolStore.getState().proposeActions(targetChatId, actions);
                  
                  // Add actions to the message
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
                  // Reduced logging - only log essential info
                  console.log(`🔍 Added ${actions.length} action proposals from AI response text`);
                }
              }
            }
          }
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
              // Reduced logging - only log essential info
              console.log(`🔍 AI response completed, checking for tools`);
              
              // Tool calls are handled by the backend via Vercel AI SDK
              // No need to manually parse and execute tools
              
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
          // Get the model from the current agent, fallback to global model store
          let provider = 'ollama';
          let model = 'qwen3:latest';
          const agentId = 'executive-assistant-default'; // Default agent
          const userId = 'default-user'; // Default user
          
          if (agentId) {
            const currentAgent = useAgentStore.getState().agents.find(a => a.id === agentId);
            if (currentAgent?.model) {
              // Use agent's configured model
              model = currentAgent.model;
              console.log('🔧 Using agent configured model:', model);
            } else {
              // Fallback to global model store
              const currentModel = useModelStore.getState().getCurrentModel();
              provider = currentModel?.provider?.id || 'ollama';
              model = currentModel?.model?.id || 'qwen3:latest';
              console.log('🔧 Using global model store fallback:', { provider, model });
            }
          } else {
            // No agent specified, use global model store
            const currentModel = useModelStore.getState().getCurrentModel();
            provider = currentModel?.provider?.id || 'ollama';
            model = currentModel?.model?.id || 'qwen3:latest';
            console.log('🔧 Using global model store (no agent):', { provider, model });
          }
          
          // Reduced logging - only log essential info
          console.log('🔧 Sending chat message with model:', model);
          
          // Get system prompt from current agent or frontend settings
          let systemPrompt = '';
          if (agentId) {
            const currentAgent = useAgentStore.getState().agents.find(a => a.id === agentId);
            systemPrompt = currentAgent?.systemPrompt || '';
          }
          if (!systemPrompt) {
            systemPrompt = localStorage.getItem('systemPrompt') || '';
          }
          
          // Send the message and wait for streaming to complete
          const params = {
            messages: allMessages,
            provider,
            model,
            systemPrompt,
            agentId,
            userId
          };
          
          console.log('🔧 Sending chat message with params:', params);
          const result = await window.electronAPI.sendChatMessage(params);
          
          // For streaming responses, we need to wait for the done event
          if (result.streaming) {
            console.log('🔧 Waiting for streaming to complete...');
            // Wait for the streaming to complete by checking if the last message is no longer loading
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
                // Check again in 100ms
                setTimeout(checkStreamingComplete, 100);
              };
              checkStreamingComplete();
            });
          }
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
