import { Request, Response } from 'express';
import { createAgentRouter } from '../../../electron/routers/agent-router';
import { container } from 'tsyringe';

// Mock the DI container
jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(),
  },
}));

const mockContainer = container as jest.Mocked<typeof container>;

// Mock dependencies
const mockOAuthManager = {
  getConnection: jest.fn(),
};

const mockToolRegistry = {
  getAllTools: jest.fn(),
  executeTool: jest.fn(),
  getProviders: jest.fn(),
};

const mockAgentManagementService = {
  getAllAgents: jest.fn(),
  setAgentTools: jest.fn(),
  getAgentTools: jest.fn(),
  setAgentContext: jest.fn(),
  getAgentContext: jest.fn(),
  removeAgentTools: jest.fn(),
};

const mockAgentChatService = {
  sendMessage: jest.fn(),
  cancelStream: jest.fn(),
};

const mockDeps = {
  oauthManager: mockOAuthManager,
  toolRegistry: mockToolRegistry,
  agentManagementService: mockAgentManagementService,
};

describe('Agent Router', () => {
  let router: any;
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let mockJson: jest.Mock;
  let mockStatus: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();

    // Set up container mock to return our mocked services
    mockContainer.resolve.mockImplementation((token: any) => {
      if (token.name === 'AgentChatService') {
        return mockAgentChatService;
      }
      return {};
    });

    router = createAgentRouter(mockDeps as any);
    
    mockJson = jest.fn();
    mockStatus = jest.fn().mockReturnValue({ json: mockJson });
    
    mockRes = {
      json: mockJson,
      status: mockStatus,
    };
  });

  describe('GET /users/tools', () => {
    it('should return all tools for a user with authentication status', async () => {
      const mockTools = [
        { name: 'tool1', requiresAuth: false, providerId: 'provider1' },
        { name: 'tool2', requiresAuth: true, providerId: 'provider2' },
        { name: 'tool3', requiresAuth: true, providerId: 'provider3' },
      ];

      mockToolRegistry.getAllTools.mockReturnValue(mockTools);
      mockOAuthManager.getConnection
        .mockReturnValueOnce(null) // provider2 - no connection
        .mockReturnValueOnce({ id: 'conn1' }); // provider3 - has connection

      mockReq = {
        query: { userId: 'user123' },
      };

      // Find the route handler
      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/users/tools' && layer.route?.methods?.get
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockJson).toHaveBeenCalledWith({
          availableTools: [
            { name: 'tool1', requiresAuth: false, providerId: 'provider1' },
            { name: 'tool3', requiresAuth: true, providerId: 'provider3' },
          ],
          unavailableTools: [
            { name: 'tool2', requiresAuth: true, providerId: 'provider2', reason: 'Authentication required' },
          ],
          total: 3,
          available: 2,
          unavailable: 1,
        });
      }
    });

    it('should return 400 if userId is missing', async () => {
      mockReq = {
        query: {},
      };

      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/users/tools' && layer.route?.methods?.get
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockStatus).toHaveBeenCalledWith(400);
        expect(mockJson).toHaveBeenCalledWith({ error: 'userId query parameter is required' });
      }
    });
  });

  describe('GET /agents/:agentId/tools', () => {
    it('should return tools registered for a specific agent', async () => {
      const mockTools = [
        { name: 'tool1', description: 'Tool 1' },
        { name: 'tool2', description: 'Tool 2' },
      ];

      mockToolRegistry.getAllTools.mockReturnValue(mockTools);

      mockReq = {
        params: { agentId: 'agent123' },
      };

      // Set up agent tools in the router's internal state
      (router as any).setAgentTools('agent123', ['tool1', 'tool2']);
      (router as any).setAgentContext('agent123', { tool1: 'context1' });

      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/agents/:agentId/tools' && layer.route?.methods?.get
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockJson).toHaveBeenCalledWith({
          tools: mockTools,
          contexts: { tool1: 'context1' },
          total: 2,
          agentId: 'agent123',
        });
      }
    });
  });

  describe('POST /agents/:agentId/execute', () => {
    it('should execute a tool for an agent with merged configuration', async () => {
      const mockResult = { success: true, data: 'result' };
      
      mockToolRegistry.executeTool.mockResolvedValue(mockResult);

      mockReq = {
        params: { agentId: 'agent123' },
        body: {
          toolName: 'tool1',
          arguments: { arg1: 'value1' },
          userId: 'user123',
        },
      };

      // Set up agent tools and context
      (router as any).setAgentTools('agent123', ['tool1']);
      (router as any).setAgentContext('agent123', { tool1: { staticParam: 'staticValue' } });

      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/agents/:agentId/execute' && layer.route?.methods?.post
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockToolRegistry.executeTool).toHaveBeenCalledWith(
          'tool1',
          { staticParam: 'staticValue', arg1: 'value1' },
          'user123'
        );
        
        expect(mockJson).toHaveBeenCalledWith({
          success: true,
          result: mockResult,
          agentId: 'agent123',
          toolName: 'tool1',
          executedWith: { staticParam: 'staticValue', arg1: 'value1' },
        });
      }
    });

    it('should return 403 if agent does not have access to tool', async () => {
      mockReq = {
        params: { agentId: 'agent123' },
        body: {
          toolName: 'unauthorizedTool',
          arguments: {},
          userId: 'user123',
        },
      };

      // Set up agent with different tools
      (router as any).setAgentTools('agent123', ['tool1']);

      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/agents/:agentId/execute' && layer.route?.methods?.post
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockStatus).toHaveBeenCalledWith(403);
        expect(mockJson).toHaveBeenCalledWith({
          error: 'Agent agent123 does not have access to tool: unauthorizedTool',
          availableTools: ['tool1'],
        });
      }
    });

    it('should return 400 if required fields are missing', async () => {
      mockReq = {
        params: { agentId: 'agent123' },
        body: {
          toolName: 'tool1',
          // Missing userId
        },
      };

      const route = router.stack.find((layer: any) => 
        layer.route?.path === '/agents/:agentId/execute' && layer.route?.methods?.post
      );
      
      if (route) {
        await route.route.stack[0].handle(mockReq as Request, mockRes as Response);
        
        expect(mockStatus).toHaveBeenCalledWith(400);
        expect(mockJson).toHaveBeenCalledWith({ error: 'toolName and userId are required' });
      }
    });
  });

  describe('Agent management methods', () => {
    it('should set and get agent tools', () => {
      const agentId = 'test-agent';
      const tools = ['tool1', 'tool2'];
      
      (router as any).setAgentTools(agentId, tools);
      const retrievedTools = (router as any).getAgentTools(agentId);
      
      expect(retrievedTools).toEqual(tools);
    });

    it('should set and get agent contexts', () => {
      const agentId = 'test-agent';
      const contexts = { tool1: 'context1', tool2: 'context2' };
      
      (router as any).setAgentContext(agentId, contexts);
      const retrievedContexts = (router as any).getAgentContext(agentId);
      
      expect(retrievedContexts).toEqual(contexts);
    });

    it('should remove agent tools', () => {
      const agentId = 'test-agent';
      const tools = ['tool1'];
      
      (router as any).setAgentTools(agentId, tools);
      expect((router as any).getAgentTools(agentId)).toEqual(tools);
      
      const success = (router as any).removeAgentTools(agentId);
      expect(success).toBe(true);
      expect((router as any).getAgentTools(agentId)).toEqual([]);
    });
  });
});
