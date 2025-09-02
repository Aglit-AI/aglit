import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { useAgentTools } from '../../src/hooks/useTools';

// Mock the makeRequest function
const mockMakeRequest = jest.fn();
jest.mock('../../src/hooks/useTools', () => {
  const originalModule = jest.requireActual('../../src/hooks/useTools');
  return {
    ...originalModule,
    makeRequest: mockMakeRequest,
  };
});

describe('useAgentTools', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMakeRequest.mockClear();
  });

  describe('getUserTools', () => {
    it('should fetch user tools successfully', async () => {
      const mockResponse = {
        availableTools: [{ name: 'tool1', requiresAuth: false }],
        unavailableTools: [{ name: 'tool2', requiresAuth: true, reason: 'Auth required' }],
        total: 2,
        available: 1,
        unavailable: 1,
      };

      mockMakeRequest.mockResolvedValue(mockResponse);

      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.getUserTools('user123');
      });

      expect(mockMakeRequest).toHaveBeenCalledWith('/agents/users/tools?userId=user123');
      expect(response).toEqual(mockResponse);
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    });

    it('should handle errors in getUserTools', async () => {
      const mockError = new Error('Network error');
      mockMakeRequest.mockRejectedValue(mockError);

      const { result } = renderHook(() => useAgentTools());

      await expect(
        act(async () => {
          await result.current.getUserTools('user123');
        })
      ).rejects.toThrow('Network error');

      expect(result.current.error).toBe('Network error');
      expect(result.current.loading).toBe(false);
    });
  });

  describe('getAgentToolsById', () => {
    it('should fetch agent tools successfully', async () => {
      const mockResponse = {
        tools: [{ name: 'tool1', description: 'Tool 1' }],
        contexts: { tool1: 'context1' },
        total: 1,
        agentId: 'agent123',
      };

      mockMakeRequest.mockResolvedValue(mockResponse);

      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.getAgentToolsById('agent123');
      });

      expect(mockMakeRequest).toHaveBeenCalledWith('/agents/agents/agent123/tools');
      expect(response).toEqual(mockResponse);
      expect(result.current.agentTools).toEqual(mockResponse.tools);
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    });

    it('should handle errors in getAgentToolsById', async () => {
      const mockError = new Error('Agent not found');
      mockMakeRequest.mockRejectedValue(mockError);

      const { result } = renderHook(() => useAgentTools());

      await expect(
        act(async () => {
          await result.current.getAgentToolsById('agent123');
        })
      ).rejects.toThrow('Agent not found');

      expect(result.current.error).toBe('Agent not found');
      expect(result.current.loading).toBe(false);
    });
  });

  describe('executeAgentTool', () => {
    it('should execute agent tool successfully', async () => {
      const mockResponse = {
        success: true,
        result: { data: 'execution result' },
        agentId: 'agent123',
        toolName: 'tool1',
        executedWith: { param1: 'value1' },
      };

      mockMakeRequest.mockResolvedValue(mockResponse);

      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.executeAgentTool(
          'agent123',
          'tool1',
          { param1: 'value1' },
          'user123'
        );
      });

      expect(mockMakeRequest).toHaveBeenCalledWith('/agents/agents/agent123/execute', {
        method: 'POST',
        body: JSON.stringify({
          toolName: 'tool1',
          arguments: { param1: 'value1' },
          userId: 'user123',
        }),
      });
      expect(response).toEqual(mockResponse);
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    });

    it('should handle errors in executeAgentTool', async () => {
      const mockError = new Error('Tool execution failed');
      mockMakeRequest.mockRejectedValue(mockError);

      const { result } = renderHook(() => useAgentTools());

      await expect(
        act(async () => {
          await result.current.executeAgentTool(
            'agent123',
            'tool1',
            {},
            'user123'
          );
        })
      ).rejects.toThrow('Tool execution failed');

      expect(result.current.error).toBe('Tool execution failed');
      expect(result.current.loading).toBe(false);
    });
  });

  describe('getAgentTools (legacy)', () => {
    it('should fetch agent tools using legacy endpoint', async () => {
      const mockResponse = {
        tools: [{ name: 'tool1', description: 'Tool 1' }],
      };

      mockMakeRequest.mockResolvedValue(mockResponse);

      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.getAgentTools('agent123');
      });

      expect(mockMakeRequest).toHaveBeenCalledWith('/agents/tools/agent/agent123');
      expect(response).toEqual(mockResponse.tools);
      expect(result.current.agentTools).toEqual(mockResponse.tools);
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    });
  });

  describe('getAgentContexts', () => {
    it('should return empty contexts for now', async () => {
      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.getAgentContexts('agent123');
      });

      expect(response).toEqual({});
      expect(result.current.agentContexts).toEqual({});
      expect(result.current.error).toBeNull();
    });
  });

  describe('updateAgentTools', () => {
    it('should update agent tools successfully', async () => {
      const mockResponse = { success: true };
      mockMakeRequest.mockResolvedValue(mockResponse);

      const { result } = renderHook(() => useAgentTools());

      let response;
      await act(async () => {
        response = await result.current.updateAgentTools(
          'agent123',
          ['tool1', 'tool2'],
          { tool1: 'context1' }
        );
      });

      expect(mockMakeRequest).toHaveBeenCalledWith('/agents/agent123/tools', {
        method: 'PUT',
        body: JSON.stringify({
          toolIds: ['tool1', 'tool2'],
          contexts: { tool1: 'context1' },
        }),
      });
      expect(response).toBe(true);
      expect(result.current.error).toBeNull();
    });

    it('should handle errors in updateAgentTools', async () => {
      const mockError = new Error('Update failed');
      mockMakeRequest.mockRejectedValue(mockError);

      const { result } = renderHook(() => useAgentTools());

      await expect(
        act(async () => {
          await result.current.updateAgentTools('agent123', ['tool1'], {});
        })
      ).rejects.toThrow('Update failed');

      expect(result.current.error).toBe('Update failed');
    });
  });

  describe('loading and error states', () => {
    it('should manage loading state correctly', async () => {
      let resolveRequest: (value: any) => void;
      const pendingRequest = new Promise((resolve) => {
        resolveRequest = resolve;
      });

      mockMakeRequest.mockReturnValue(pendingRequest);

      const { result } = renderHook(() => useAgentTools());

      expect(result.current.loading).toBe(false);

      act(() => {
        result.current.getUserTools('user123');
      });

      expect(result.current.loading).toBe(true);

      await act(async () => {
        resolveRequest({ availableTools: [] });
      });

      expect(result.current.loading).toBe(false);
    });

    it('should clear error when starting new request', async () => {
      const { result } = renderHook(() => useAgentTools());

      // Set an error first
      act(() => {
        result.current.getUserTools('user123').catch(() => { });
      });

      // Simulate error
      mockMakeRequest.mockRejectedValueOnce(new Error('First error'));
      await act(async () => {
        try {
          await result.current.getUserTools('user123');
        } catch { }
      });

      expect(result.current.error).toBe('First error');

      // Start new request - should clear error
      mockMakeRequest.mockResolvedValueOnce({ availableTools: [] });
      act(() => {
        result.current.getUserTools('user123');
      });

      expect(result.current.error).toBeNull();
    });
  });
});
