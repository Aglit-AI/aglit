// Browser-compatible implementation without Node.js dependencies

export interface MCPConnection {
  id: string;
  providerId: string;
  providerName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MCPTool {
  name: string;
  description: string;
  providerId: string;
  category: string;
  requiredScopes?: string[];
}

export interface MCPProvider {
  id: string;
  name: string;
  scopes: string[];
}

export class MCPIntegrationService {
  private isConnected = false;
  private baseUrl = 'http://localhost:8080';
  private eventListeners: { [event: string]: Function[] } = {};

  constructor() {}

  // Simple event emitter implementation
  on(event: string, listener: Function) {
    if (!this.eventListeners[event]) {
      this.eventListeners[event] = [];
    }
    this.eventListeners[event].push(listener);
  }

  emit(event: string, ...args: any[]) {
    if (this.eventListeners[event]) {
      this.eventListeners[event].forEach(listener => listener(...args));
    }
  }

  async initialize(): Promise<void> {
    try {
      // In the browser, we assume the MCP server is started separately
      // Just check if it's available
      await this.checkHealth();
      this.isConnected = true;
      this.emit('connected');
    } catch (error) {
      console.error('MCP server not available:', error);
      // We'll assume it will be started externally
      this.isConnected = false;
    }
  }

  async stop(): Promise<void> {
    // Browser version doesn't manage the server process
    this.isConnected = false;
  }

  private async makeRequest(endpoint: string, options: any = {}): Promise<any> {
    const url = `${this.baseUrl}${endpoint}`;
    
    try {
      const response = await window.fetch(url, {
        headers: {
          'Content-Type': 'application/json',
          ...options.headers
        },
        ...options
      });

      const tryParse = async () => {
        try { return await response.json(); } catch { return null; }
      };

      if (!response.ok) {
        const body = await tryParse();
        const serverMsg = body && (body.error || body.message || body.technical_details);
        // Preserve the server's error message instead of wrapping it
        const err = new Error(serverMsg || `HTTP ${response.status}: ${response.statusText}`);
        (err as any).details = body || null;
        throw err;
      }

      const data = await tryParse();
      return data;
    } catch (error) {
      console.error(`MCP API request failed: ${endpoint}`, error);
      throw error;
    }
  }

  // OAuth Management
  async startAuth(providerId: string, userId: string): Promise<string> {
    // Use real server OAuth route (requires client secret for Google web app)
    const params = new window.URLSearchParams({ userId });
    return `${this.baseUrl}/auth/${providerId}?${params.toString()}`;
  }

  // Removed demo auth; real OAuth is used instead

  async getUserConnections(userId: string): Promise<MCPConnection[]> {
    const response = await this.makeRequest(`/auth/connections/${userId}`);
    return response.connections;
  }

  async revokeConnection(userId: string, providerId: string): Promise<boolean> {
    const response = await this.makeRequest(`/auth/connections/${userId}/${providerId}`, {
      method: 'DELETE'
    });
    return response.success;
  }

  // Tool Discovery
  async getAllTools(agentId?: string): Promise<MCPTool[]> {
    const path = agentId ? `/mcp/agents/${encodeURIComponent(agentId)}` : '/tools';
    const response = await this.makeRequest(path);
    return response.tools;
  }

  async setAgentTools(agentId: string, toolNames: string[], contextsByTool?: Record<string, string>): Promise<boolean> {
    const response = await this.makeRequest(`/agents/${agentId}/tools`, {
      method: 'POST',
      body: JSON.stringify({ tools: toolNames, contexts: contextsByTool || {} })
    });
    return !!response?.success;
  }

  async getAgentTools(agentId: string): Promise<string[]> {
    const response = await this.makeRequest(`/agents/${agentId}/tools`);
    return response.tools || [];
  }

  async getAgentContexts(agentId: string): Promise<Record<string, string>> {
    const response = await this.makeRequest(`/agents/${agentId}/contexts`);
    return response.contexts || {};
  }

  async getAvailableTools(userId: string): Promise<{
    available: MCPTool[];
    unavailable: Array<MCPTool & { reason: string }>;
  }> {
    const response = await this.makeRequest(`/tools/available/${userId}`);
    return {
      available: response.available,
      unavailable: response.unavailable
    };
  }

  async getToolCategories(): Promise<Array<{ category: string; count: number }>> {
    const response = await this.makeRequest('/tools/categories');
    return response.categories;
  }

  async getProviders(): Promise<MCPProvider[]> {
    const response = await this.makeRequest('/providers');
    return response.providers;
  }

  // Health Check
  async checkHealth(): Promise<{
    status: string;
    totalProviders: number;
    totalTools: number;
    activeConnections: number;
    recentExecutions: number;
  }> {
    const response = await this.makeRequest('/health');
    return response;
  }

  // Tool Execution (via HTTP endpoint)
  async executeTool(toolName: string, args: Record<string, any>, userId: string, agentId?: string, provider?: string): Promise<any> {
    const requestBody = {
      toolName,
      arguments: args,
      userId,
      agentId,
      provider
    };
    console.log(`🔍 MCP executeTool request:`, requestBody);
    
    try {
      const response = await this.makeRequest('/tools/execute', {
        method: 'POST',
        body: JSON.stringify(requestBody)
      });
      
      console.log(`🔍 MCP executeTool response:`, response);
      
      if (response.success) {
        return response.result;
      } else {
        throw new Error(response.error || 'Tool execution failed');
      }
    } catch (error: any) {
      // Check if this is a scope-related error from the server
      if (error.details && error.details.error === 'SCOPE_REQUIRED') {
        const scopeError = new Error('SCOPE_REQUIRED');
        (scopeError as any).scopeError = {
          requiredScope: error.details.requiredScope,
          providerId: error.details.providerId,
          authUrl: error.details.authUrl,
          message: error.details.message
        };
        throw scopeError;
      }
      
      // Also check if the error message itself contains SCOPE_REQUIRED
      if (error.message && error.message.startsWith('SCOPE_REQUIRED:')) {
        const requiredScope = error.message.split(':')[1];
        const scopeError = new Error('SCOPE_REQUIRED');
        (scopeError as any).scopeError = {
          requiredScope,
          providerId: 'google', // Default to google for now
          authUrl: '', // Will be generated by the frontend
          message: `This tool requires the '${requiredScope}' scope. Please re-authenticate to grant access.`
        };
        throw scopeError;
      }
      
      throw error;
    }
  }

  // Status getters
  get connected(): boolean {
    return this.isConnected;
  }

  get serverUrl(): string {
    return this.baseUrl;
  }
}

// Singleton instance
export const mcpIntegrationService = new MCPIntegrationService();
