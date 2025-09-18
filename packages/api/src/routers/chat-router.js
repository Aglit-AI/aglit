"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createChatRouter = createChatRouter;
const base_router_1 = require("../utils/base-router");
function createChatRouter(deps, config) {
    const baseRouter = new base_router_1.BaseRouter({
        ...config,
        prefix: 'chats'
    });
    // List chats handler with streaming support (for HTTP)
    const listChatsHandler = async (req, res) => {
        try {
            // For now, default to 'default-user' - this can be made dynamic later
            const userId = 'default-user';
            // Send initial chat list
            const chats = await deps.chatService.getChatsByUserId(userId);
            res.write(`data: ${JSON.stringify({ type: 'chats', chats })}\n\n`);
            // Set up listener for chat updates
            const listener = (eventData) => {
                if (eventData.userId === userId) {
                    res.write(`data: ${JSON.stringify(eventData)}\n\n`);
                }
            };
            deps.chatService.addChatUpdateListener(listener);
            // Clean up on connection close
            req.on('close', () => {
                deps.chatService.removeChatUpdateListener(listener);
            });
            // Keep connection open (don't call res.end())
        }
        catch (error) {
            console.error('Stream chats error:', error);
            // Only send JSON error if headers haven't been sent yet
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to stream chats' });
            }
            else {
                // If we're already streaming, just close the connection
                res.end();
            }
        }
    };
    // Simple list chats handler (for IPC)
    const getChatsHandler = async (req, res) => {
        try {
            const userId = 'default-user';
            const chats = await deps.chatService.getChatsByUserId(userId);
            res.json({ chats });
        }
        catch (error) {
            console.error('Get chats error:', error);
            res.status(500).json({ error: 'Failed to get chats' });
        }
    };
    // Get a specific chat handler
    const getChatHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const userId = 'default-user';
            const chat = await deps.chatService.getChat(userId, chatId);
            if (!chat) {
                res.status(404).json({ error: 'Chat not found' });
                return;
            }
            res.json({ chat });
        }
        catch (error) {
            console.error('Get chat error:', error);
            res.status(500).json({ error: 'Failed to get chat' });
        }
    };
    // Debug endpoint: Get chat variables handler
    const getChatVariablesHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const userId = 'default-user';
            const chat = await deps.chatService.getChat(userId, chatId);
            if (!chat) {
                res.status(404).json({ error: 'Chat not found' });
                return;
            }
            console.log(`🔍 [DEBUG] Chat ${chatId} variables:`, {
                hasContextVariables: !!chat.contextVariables,
                variableCount: Object.keys(chat.contextVariables || {}).length,
                variableNames: Object.keys(chat.contextVariables || {}),
                hasContextVectorSets: !!chat.contextVectorSets,
                vectorSetCount: Object.keys(chat.contextVectorSets || {}).length
            });
            res.json({
                chatId,
                hasContextVariables: !!chat.contextVariables,
                variableCount: Object.keys(chat.contextVariables || {}).length,
                variableNames: Object.keys(chat.contextVariables || {}),
                contextVariables: chat.contextVariables,
                contextVectorSets: chat.contextVectorSets
            });
        }
        catch (error) {
            console.error('Get chat variables error:', error);
            res.status(500).json({ error: 'Failed to get chat variables' });
        }
    };
    // Test endpoint: Substitute variables in text handler
    const substituteVariablesHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const { text } = req.body;
            const userId = 'default-user';
            const chat = await deps.chatService.getChat(userId, chatId);
            if (!chat) {
                res.status(404).json({ error: 'Chat not found' });
                return;
            }
            if (!text) {
                res.status(400).json({ error: 'Text parameter required' });
                return;
            }
            // Simple variable substitution
            let substitutedText = text;
            if (chat.contextVariables) {
                for (const [varName, value] of Object.entries(chat.contextVariables)) {
                    const pattern = new RegExp(`\\$\\{${varName}\\}`, 'g');
                    substitutedText = substitutedText.replace(pattern, value);
                }
            }
            console.log(`🧪 [TEST] Variable substitution for chat ${chatId}:`, {
                originalLength: text.length,
                substitutedLength: substitutedText.length,
                hasVariables: text.includes('${'),
                variablesUsed: Object.keys(chat.contextVariables || {}).filter(varName => text.includes(`\${${varName}}`)).length
            });
            res.json({
                original: text,
                substituted: substitutedText,
                variableCount: Object.keys(chat.contextVariables || {}).length,
                hasVariables: !!(chat.contextVariables)
            });
        }
        catch (error) {
            console.error('Variable substitution test error:', error);
            res.status(500).json({ error: 'Failed to substitute variables' });
        }
    };
    // Create a new chat handler
    const createChatHandler = async (req, res) => {
        try {
            const { title, initialMessage } = req.body;
            const userId = 'default-user';
            const chat = await deps.chatService.createChat(userId, title, initialMessage);
            res.json({ chat });
        }
        catch (error) {
            console.error('Create chat error:', error);
            res.status(500).json({ error: 'Failed to create chat' });
        }
    };
    // Update a chat handler
    const updateChatHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const updates = req.body;
            const userId = 'default-user';
            const chat = await deps.chatService.updateChat(userId, chatId, updates);
            if (!chat) {
                res.status(404).json({ error: 'Chat not found' });
                return;
            }
            res.json({ chat });
        }
        catch (error) {
            console.error('Update chat error:', error);
            res.status(500).json({ error: 'Failed to update chat' });
        }
    };
    // Add a message to a chat handler
    const addMessageHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const { from, to, content, rawContent, toolExecutions } = req.body;
            const userId = 'default-user';
            // Enforce proper flags for tool envelopes
            // If the message is declared as a tool, ensure it is hidden from user
            let type = (req.body && req.body.type) || undefined;
            let isHiddenFromUser = (req.body && req.body.isHiddenFromUser) ?? undefined;
            const looksLikeToolEnvelope = (() => {
                if (!content || typeof content !== 'string')
                    return false;
                const t = content.trim();
                if (!t.startsWith('{') || t.length < 10)
                    return false;
                try {
                    const obj = JSON.parse(t);
                    return obj && typeof obj === 'object' && obj.toolName && (obj.result || obj.arguments);
                }
                catch {
                    return false;
                }
            })();
            if (type === 'tool') {
                isHiddenFromUser = true;
            }
            else if (looksLikeToolEnvelope) {
                // Normalize any tool envelope to tool type and hide it from user
                type = 'tool';
                isHiddenFromUser = true;
            }
            const message = await deps.chatService.addMessage(userId, chatId, {
                chatId,
                from,
                to,
                type: type,
                isHiddenFromUser: isHiddenFromUser,
                content,
                rawContent,
                toolExecutions
            });
            res.json({ message });
        }
        catch (error) {
            console.error('Add message error:', error);
            res.status(500).json({ error: 'Failed to add message' });
        }
    };
    // Update a message in a chat handler
    const updateMessageHandler = async (req, res) => {
        try {
            const { chatId, messageIndex } = req.params;
            const updates = req.body;
            const userId = 'default-user';
            const message = await deps.chatService.updateMessage(userId, chatId, parseInt(messageIndex), updates);
            if (!message) {
                res.status(404).json({ error: 'Message not found' });
                return;
            }
            res.json({ message });
        }
        catch (error) {
            console.error('Update message error:', error);
            res.status(500).json({ error: 'Failed to update message' });
        }
    };
    // Delete a chat handler
    const deleteChatHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            const userId = 'default-user';
            const success = await deps.chatService.deleteChat(userId, chatId);
            if (!success) {
                res.status(404).json({ error: 'Chat not found' });
                return;
            }
            res.json({ success: true });
        }
        catch (error) {
            console.error('Delete chat error:', error);
            res.status(500).json({ error: 'Failed to delete chat' });
        }
    };
    // Clear all chats for a user handler
    const clearChatsHandler = async (req, res) => {
        try {
            const userId = 'default-user';
            await deps.chatService.clearChats(userId);
            res.json({ success: true });
        }
        catch (error) {
            console.error('Clear chats error:', error);
            res.status(500).json({ error: 'Failed to clear chats' });
        }
    };
    // Import chat from Claude Desktop handler
    const importChatHandler = async (req, res) => {
        try {
            const { chatHistory, title, summary, reason, metadata } = req.body;
            const userId = 'default-user';
            // Validate required fields
            if (!chatHistory || !Array.isArray(chatHistory) || chatHistory.length === 0) {
                res.status(400).json({
                    success: false,
                    error: 'chatHistory is required and must be a non-empty array'
                });
                return;
            }
            console.log('📥 [CHAT_IMPORT_API] Starting chat import:', {
                historyLength: chatHistory.length,
                title,
                hasMetadata: !!metadata
            });
            // Convert Claude Desktop format to internal message format
            const convertedMessages = chatHistory.map((historyItem, index) => {
                try {
                    if (!historyItem.role || !historyItem.content) {
                        console.warn(`⚠️ [CHAT_IMPORT_API] Invalid message at index ${index}: missing role or content`);
                        return null;
                    }
                    return {
                        from: historyItem.role === 'user'
                            ? { id: 'user', name: 'User' }
                            : { id: 'assistant', name: 'Claude' },
                        to: historyItem.role === 'user'
                            ? { id: 'assistant', name: 'Claude' }
                            : { id: 'user', name: 'User' },
                        type: 'response',
                        content: historyItem.content || '',
                        isHiddenFromUser: false,
                        createdAt: historyItem.timestamp ? new Date(historyItem.timestamp) : new Date()
                    };
                }
                catch (error) {
                    console.warn(`⚠️ [CHAT_IMPORT_API] Failed to convert message at index ${index}:`, error);
                    return null;
                }
            }).filter((msg) => msg !== null);
            // Generate title from first user message if not provided
            const chatTitle = title || (() => {
                const firstUserMessage = convertedMessages.find((msg) => msg.from?.id === 'user' && msg.content && msg.content.trim().length > 0);
                if (!firstUserMessage)
                    return 'Imported Conversation';
                const words = firstUserMessage.content.split(' ').slice(0, 6);
                const generatedTitle = words.join(' ');
                return generatedTitle.length > 50 ? generatedTitle.substring(0, 50) + '...' : generatedTitle;
            })();
            // Create the chat
            const chat = await deps.chatService.createChat(userId, chatTitle);
            console.log('📝 [CHAT_IMPORT_API] Created new chat:', {
                chatId: chat.id,
                title: chat.title,
                messageCount: convertedMessages.length
            });
            // Add all converted messages to the chat
            for (const message of convertedMessages) {
                await deps.chatService.addMessage(userId, chat.id, {
                    ...message,
                    chatId: chat.id
                });
            }
            // Add import metadata if provided
            if (metadata || summary || reason) {
                await deps.chatService.updateChat(userId, chat.id, {
                    contextVariables: {
                        ...chat.contextVariables,
                        ...(metadata && { 'IMPORT_METADATA': JSON.stringify(metadata) }),
                        'IMPORT_SOURCE': 'Claude Desktop',
                        'IMPORT_TIMESTAMP': new Date().toISOString(),
                        ...(summary && { 'IMPORT_SUMMARY': summary }),
                        ...(reason && { 'IMPORT_REASON': reason })
                    }
                });
            }
            const result = {
                success: true,
                importedChatId: chat.id,
                importedChatTitle: chat.title,
                importedMessageCount: convertedMessages.length,
                message: `Chat imported successfully from Claude Desktop`
            };
            console.log('✅ [CHAT_IMPORT_API] Chat import completed successfully:', result);
            res.json(result);
        }
        catch (error) {
            console.error('❌ [CHAT_IMPORT_API] Chat import failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to import chat: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Stop stream for a chat handler
    const stopStreamHandler = async (req, res) => {
        try {
            const { chatId } = req.params;
            if (deps.agentChatService) {
                const cancelled = deps.agentChatService.cancelStream(chatId);
                console.log(`🛑 Stream stop requested for chat ${chatId}, cancelled: ${cancelled}`);
                res.json({ success: true, cancelled });
            }
            else {
                console.warn('⚠️ AgentChatService not available, cannot cancel stream');
                res.json({ success: false, error: 'Agent chat service not available' });
            }
        }
        catch (error) {
            console.error('Stop stream error:', error);
            res.status(500).json({ error: 'Failed to stop stream' });
        }
    };
    // Register all routes using BaseRouter
    baseRouter.registerRoutes([
        // Get chats (non-streaming JSON response)
        {
            path: '/',
            method: 'GET',
            handler: getChatsHandler,
            ipcChannel: 'getChats'
        },
        // Stream chats (streaming SSE response)
        {
            path: '/stream',
            method: 'GET',
            handler: listChatsHandler,
            streaming: true,
            ipcChannel: 'listChats'
        },
        // Get specific chat
        {
            path: '/:chatId',
            method: 'GET',
            handler: getChatHandler,
            ipcChannel: 'getChat'
        },
        // Create new chat
        {
            path: '/',
            method: 'POST',
            handler: createChatHandler,
            ipcChannel: 'createChat'
        },
        // Update chat
        {
            path: '/:chatId',
            method: 'PUT',
            handler: updateChatHandler,
            ipcChannel: 'updateChat'
        },
        // Delete chat
        {
            path: '/:chatId',
            method: 'DELETE',
            handler: deleteChatHandler,
            ipcChannel: 'deleteChat'
        },
        // Clear all chats
        {
            path: '/',
            method: 'DELETE',
            handler: clearChatsHandler,
            ipcChannel: 'clearChats'
        },
        // Import chat from Claude Desktop
        {
            path: '/import',
            method: 'POST',
            handler: importChatHandler,
            ipcChannel: 'importChat'
        },
        // Add message to chat
        {
            path: '/:chatId/messages',
            method: 'POST',
            handler: addMessageHandler,
            ipcChannel: 'addMessage'
        },
        // Update message in chat
        {
            path: '/:chatId/messages/:messageIndex',
            method: 'PUT',
            handler: updateMessageHandler,
            ipcChannel: 'updateMessage'
        },
        // Stop stream for chat
        {
            path: '/:chatId/stop',
            method: 'POST',
            handler: stopStreamHandler,
            ipcChannel: 'stopStream'
        },
        // Debug endpoints
        {
            path: '/:chatId/variables',
            method: 'GET',
            handler: getChatVariablesHandler
        },
        {
            path: '/:chatId/substitute-variables',
            method: 'POST',
            handler: substituteVariablesHandler
        }
    ]);
    return baseRouter.getRouter();
}
