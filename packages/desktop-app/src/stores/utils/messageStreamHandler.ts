import { AgentToolContext, ToolName } from '../../../shared/types/agent-types';
import { getApiUrl } from '../../config/api';
import api from '../../services/api';
import { useAgentStore } from '../agentStore';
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

    // Mark stream complete without marking chat as user-stopped
    useMessageStore.getState().stopStream(targetChatId, false);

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
    // Stream listener cleanup is now handled by the EventSource mechanism
    // No direct cleanup needed as connections are managed automatically
    try {
      console.log('🧹 Stream cleanup completed for:', myStreamId);
    } catch (e) {
      /* noop */
    }

    // Final processing
    await MessageStreamHandler.finalProcessing(targetChatId, data);
  }

  static async showNotificationIfNeeded(targetChatId: string): Promise<void> {
    console.log('🔔 [NOTIFICATION-DEBUG] Checking notification for chat:', targetChatId);
    try {
      if (api.getEnvironmentInfo().isElectron) {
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

          await api.showNotification(`💬 ${chatTitle}`, `🔔 New Message: ${messagePreview}`, false);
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
          if (api.getEnvironmentInfo().isElectron) {
            await api.addMessage(targetChatId, {
              chatId: targetChatId,
              from: { name: 'Assistant', id: 'assistant' },
              to: { name: 'User', id: 'user' },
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

    // Add actions to toolStore (for UI visibility when applicable)
    useToolStore.getState().proposeActions(targetChatId, actions);

    // Background auto-execution for delegated chats (headless), so they can continue without being opened
    (async () => {
      try {
        const chatState = useChatStateStore.getState();
        const chat = chatState.getChat(targetChatId);
        if (!chat) return;

        // Get agent config for auto-exec flags
        const agentId = chat.agentId || 'executive-assistant-default';
        const agent = useAgentStore.getState().agents.find(a => a.id === agentId);
        if (!agent) return;

        for (const action of actions) {
          // Always auto-run prompt_user to surface questions; otherwise use agent auto-exec flag
          const toolContext = agent.agentSpecificToolContext?.[action.tool as ToolName] as
            | AgentToolContext
            | undefined;
          const shouldAuto = action.tool === 'prompt_user' || toolContext?.autoExecute === true;
          if (!shouldAuto) continue;

          // Dedupe: skip if an identical hidden tool result already exists
          const toolKey = `${action.tool}:${JSON.stringify(action.arguments || {})}`;
          if (useMessageStore.getState().hasInFlightTool(targetChatId, toolKey)) {
            continue;
          }
          const exists = chat.messages.some(m => {
            if (m.type !== 'tool' || !m.isHiddenFromUser) return false;
            try {
              const parsed = JSON.parse(m.content);
              return (
                parsed &&
                parsed.toolName === action.tool &&
                JSON.stringify(parsed.arguments || {}) === JSON.stringify(action.arguments || {})
              );
            } catch {
              return false;
            }
          });
          if (exists) continue;

          // Execute via backend agent endpoint (non-streaming)
          try {
            useMessageStore.getState().addInFlightTool(targetChatId, toolKey);
            const body = {
              jsonrpc: '2.0',
              id: Date.now(),
              method: 'tools/call',
              params: {
                name: action.tool,
                arguments: action.arguments || {},
              },
              userId: 'default-user',
              chatId: targetChatId,
              agentId,
            };
            const res = await fetch(getApiUrl(`/agents/${agentId}/tools/execute`), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            });
            if (!res.ok) {
              console.warn('Headless tool execution failed:', res.status, res.statusText);
              useMessageStore.getState().removeInFlightTool(targetChatId, toolKey);
              continue;
            }
            const data = await res.json();
            const mcpResult = data?.result || data; // normalize

            // Envelope the hidden tool message
            const hiddenEnvelope = JSON.stringify(
              {
                toolName: action.tool,
                arguments: action.arguments || {},
                result: mcpResult?.result ? mcpResult.result : mcpResult,
              },
              null,
              2
            );

            await useMessageStore.getState().sendMessage({
              chatId: targetChatId,
              from: { name: 'System', id: 'system' },
              to: { name: 'Assistant', id: 'assistant' },
              type: 'tool',
              isHiddenFromUser: true,
              content: hiddenEnvelope,
            });

            // If this was a prompt_user, surface a visible question to the user
            if (action.tool === 'prompt_user') {
              try {
                const res = mcpResult?.result ? mcpResult.result : mcpResult;
                const question = res?.question || '';
                const context = res?.context ? `\n\nContext: ${res.context}` : '';
                const reason = res?.reason ? `\n\nReason: ${res.reason}` : '';
                const message = question || 'Assistant needs clarification to proceed.';
                await useMessageStore.getState().sendMessage({
                  chatId: targetChatId,
                  from: { name: 'Assistant', id: 'assistant' },
                  to: { name: 'User', id: 'user' },
                  type: 'response',
                  isHiddenFromUser: false,
                  content: `${message}${context}${reason}`.trim(),
                });
              } catch (e) {
                console.warn('Failed to surface prompt_user question:', e);
              }
              useMessageStore.getState().removeInFlightTool(targetChatId, toolKey);
              // Do not auto-continue after prompt_user
              continue;
            }

            // Do not auto-continue after delegate; it manages child flow
            if (action.tool === 'delegate') {
              useMessageStore.getState().removeInFlightTool(targetChatId, toolKey);
              continue;
            }

            // Continue the chat immediately for other tools
            await useMessageStore.getState().triggerAssistantContinue(targetChatId);
            useMessageStore.getState().removeInFlightTool(targetChatId, toolKey);
          } catch (e) {
            console.warn('Headless auto-execution encountered an error:', e);
            try {
              useMessageStore.getState().removeInFlightTool(targetChatId, toolKey);
            } catch {}
          }
        }
      } catch (e) {
        console.warn('Headless auto-execution setup failed:', e);
      }
    })();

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
