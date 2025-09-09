import { Router, Request, Response } from 'express';
import { ChatService } from '../services/chat-service.js';
import { AgentChatService } from './services/agent-chat-service.js';

export interface ChatRouterDependencies {
  chatService: ChatService;
  agentChatService?: AgentChatService;
}

export function createChatRouter(deps: ChatRouterDependencies) {
  const router = Router();

  // Get all chats for a user
  router.get('/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const chats = await deps.chatService.getChatsByUserId(userId);
      res.json({ chats });
    } catch (error) {
      console.error('Get chats error:', error);
      res.status(500).json({ error: 'Failed to get chats' });
    }
  });

  // Stream chats for real-time updates
  router.get('/:userId/stream', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      
      // Set up SSE headers
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Cache-Control'
      });

      // Send initial chat list
      const chats = await deps.chatService.getChatsByUserId(userId);
      res.write(`data: ${JSON.stringify({ type: 'chats', chats })}\n\n`);

      // Set up listener for chat updates
      const listener = (eventData: any) => {
        if (eventData.userId === userId) {
          res.write(`data: ${JSON.stringify(eventData)}\n\n`);
        }
      };

      deps.chatService.addChatUpdateListener(listener);

      // Clean up on connection close
      req.on('close', () => {
        deps.chatService.removeChatUpdateListener(listener);
      });

    } catch (error) {
      console.error('Stream chats error:', error);
      res.status(500).json({ error: 'Failed to stream chats' });
    }
  });

  // Get a specific chat
  router.get('/:userId/:chatId', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      const chat = await deps.chatService.getChat(userId, chatId);
      
      if (!chat) {
        res.status(404).json({ error: 'Chat not found' });
        return;
      }
      
      res.json({ chat });
    } catch (error) {
      console.error('Get chat error:', error);
      res.status(500).json({ error: 'Failed to get chat' });
    }
  });

  // Debug endpoint: Get chat variables
  router.get('/:userId/:chatId/variables', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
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
    } catch (error) {
      console.error('Get chat variables error:', error);
      res.status(500).json({ error: 'Failed to get chat variables' });
    }
  });

  // Test endpoint: Substitute variables in text
  router.post('/:userId/:chatId/substitute-variables', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      const { text } = req.body;
      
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
        variablesUsed: Object.keys(chat.contextVariables || {}).filter(varName => 
          text.includes(`\${${varName}}`)).length
      });
      
      res.json({ 
        original: text,
        substituted: substitutedText,
        variableCount: Object.keys(chat.contextVariables || {}).length,
        hasVariables: !!(chat.contextVariables)
      });
    } catch (error) {
      console.error('Variable substitution test error:', error);
      res.status(500).json({ error: 'Failed to substitute variables' });
    }
  });

  // Create a new chat
  router.post('/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const { title, initialMessage } = req.body;
      
      const chat = await deps.chatService.createChat(userId, title, initialMessage);
      res.json({ chat });
    } catch (error) {
      console.error('Create chat error:', error);
      res.status(500).json({ error: 'Failed to create chat' });
    }
  });

  // Update a chat
  router.put('/:userId/:chatId', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      const updates = req.body;
      
      const chat = await deps.chatService.updateChat(userId, chatId, updates);
      
      if (!chat) {
        res.status(404).json({ error: 'Chat not found' });
        return;
      }
      
      res.json({ chat });
    } catch (error) {
      console.error('Update chat error:', error);
      res.status(500).json({ error: 'Failed to update chat' });
    }
  });

  // Add a message to a chat
  router.post('/:userId/:chatId/messages', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      const { from, to, content, rawContent, toolExecutions } = req.body;
      
      const message = await deps.chatService.addMessage(userId, chatId, {
        chatId,
        from,
        to,
        content,
        rawContent,
        toolExecutions
      });
      
      res.json({ message });
    } catch (error) {
      console.error('Add message error:', error);
      res.status(500).json({ error: 'Failed to add message' });
    }
  });

  // Update a message in a chat
  router.put('/:userId/:chatId/messages/:messageIndex', async (req: Request, res: Response) => {
    try {
      const { userId, chatId, messageIndex } = req.params;
      const updates = req.body;
      
      const message = await deps.chatService.updateMessage(userId, chatId, parseInt(messageIndex), updates);
      
      if (!message) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }
      
      res.json({ message });
    } catch (error) {
      console.error('Update message error:', error);
      res.status(500).json({ error: 'Failed to update message' });
    }
  });

  // Delete a chat
  router.delete('/:userId/:chatId', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      const success = await deps.chatService.deleteChat(userId, chatId);
      
      if (!success) {
        res.status(404).json({ error: 'Chat not found' });
        return;
      }
      
      res.json({ success: true });
    } catch (error) {
      console.error('Delete chat error:', error);
      res.status(500).json({ error: 'Failed to delete chat' });
    }
  });

  // Clear all chats for a user
  router.delete('/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      await deps.chatService.clearChats(userId);
      res.json({ success: true });
    } catch (error) {
      console.error('Clear chats error:', error);
      res.status(500).json({ error: 'Failed to clear chats' });
    }
  });


  return router;
}
