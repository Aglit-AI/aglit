import { Router, Request, Response } from 'express';
import { ChatService } from '../services/chat-service.js';
import { AgentChatService } from './services/agent-chat-service.js';

export interface ChatRouterDependencies {
  chatService: ChatService;
  agentChatService?: AgentChatService;
}

export function createChatRouter(deps: ChatRouterDependencies) {
  const router = Router();

  // List chats for a user (always streaming for real-time updates)
  router.get('/', async (req: Request, res: Response) => {
    try {
      // For now, default to 'default-user' - this can be made dynamic later
      const userId = 'default-user';
      
      // Set up SSE headers BEFORE any other response operations
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Cache-Control');
      
      // Send 200 status
      res.status(200);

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

      // Keep connection open (don't call res.end())

    } catch (error) {
      console.error('Stream chats error:', error);
      // Only send JSON error if headers haven't been sent yet
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream chats' });
      } else {
        // If we're already streaming, just close the connection
        res.end();
      }
    }
  });

  // Get a specific chat
  router.get('/:chatId', async (req: Request, res: Response) => {
    try {
      const { chatId } = req.params;
      const userId = 'default-user';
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
  router.get('/:chatId/variables', async (req: Request, res: Response) => {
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
    } catch (error) {
      console.error('Get chat variables error:', error);
      res.status(500).json({ error: 'Failed to get chat variables' });
    }
  });

  // Test endpoint: Substitute variables in text
  router.post('/:chatId/substitute-variables', async (req: Request, res: Response) => {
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
  router.post('/', async (req: Request, res: Response) => {
    try {
      const { title, initialMessage } = req.body;
      const userId = 'default-user';
      
      const chat = await deps.chatService.createChat(userId, title, initialMessage);
      res.json({ chat });
    } catch (error) {
      console.error('Create chat error:', error);
      res.status(500).json({ error: 'Failed to create chat' });
    }
  });

  // Update a chat
  router.put('/:chatId', async (req: Request, res: Response) => {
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
    } catch (error) {
      console.error('Update chat error:', error);
      res.status(500).json({ error: 'Failed to update chat' });
    }
  });

  // Add a message to a chat
  router.post('/:chatId/messages', async (req: Request, res: Response) => {
    try {
      const { chatId } = req.params;
      const { from, to, content, rawContent, toolExecutions } = req.body;
      const userId = 'default-user';
      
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
  router.put('/:chatId/messages/:messageIndex', async (req: Request, res: Response) => {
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
    } catch (error) {
      console.error('Update message error:', error);
      res.status(500).json({ error: 'Failed to update message' });
    }
  });

  // Delete a chat
  router.delete('/:chatId', async (req: Request, res: Response) => {
    try {
      const { chatId } = req.params;
      const userId = 'default-user';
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
  router.delete('/', async (req: Request, res: Response) => {
    try {
      const userId = 'default-user';
      await deps.chatService.clearChats(userId);
      res.json({ success: true });
    } catch (error) {
      console.error('Clear chats error:', error);
      res.status(500).json({ error: 'Failed to clear chats' });
    }
  });


  return router;
}
