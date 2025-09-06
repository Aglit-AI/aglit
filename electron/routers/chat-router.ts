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

  // Get the raw model request for a chat
  router.get('/:userId/:chatId/raw-model-request', async (req: Request, res: Response) => {
    try {
      const { userId, chatId } = req.params;
      
      if (!deps.agentChatService) {
        res.status(500).json({ error: 'Agent chat service not available' });
        return;
      }

      // Get the chat to find the agent ID
      const chat = await deps.chatService.getChat(userId, chatId);
      if (!chat) {
        res.status(404).json({ error: 'Chat not found' });
        return;
      }

      const agentId = chat.agentId || 'executive-assistant-default';
      const rawModelRequest = await deps.agentChatService.getRawModelRequest(chatId, agentId);
      
      res.json({ rawModelRequest });
    } catch (error) {
      console.error('Get raw model request error:', error);
      res.status(500).json({ 
        error: 'Failed to get raw model request', 
        details: error instanceof Error ? error.message : String(error) 
      });
    }
  });

  return router;
}
