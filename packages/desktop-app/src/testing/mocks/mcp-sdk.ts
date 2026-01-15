type RequestHandler = (...args: any[]) => any;

class MockServer {
  private handlers: Map<string, RequestHandler> = new Map();

  constructor(_options?: any) {}

  setRequestHandler(schema: any, handler: RequestHandler): void {
    const key = schema?.method || schema?.name || schema?.id || 'default';
    this.handlers.set(String(key), handler);
  }

  async connect(_transport: any): Promise<void> {}
}

class MockClient {
  constructor(_options?: any) {}
  async connect(_transport: any): Promise<void> {}
  async request(_schema: any, _params?: any): Promise<any> {
    return {};
  }
}

class MockTransport {
  constructor(_options?: any) {}
  async close(): Promise<void> {}
}

export const Server = MockServer;
export const Client = MockClient;
export const StreamableHTTPServerTransport = MockTransport;
export const StdioServerTransport = MockTransport;
export const StreamableHTTPClientTransport = MockTransport;
export const SSEClientTransport = MockTransport;
export const StdioClientTransport = MockTransport;

export const OAuthClientProvider = class {};
export const OAuthClientInformation = {};
export const OAuthClientInformationFull = {};
export const OAuthTokens = {};
export const OAuthRegisteredClientsStore = class {};
export const AuthInfo = {};

export const ListToolsRequestSchema = { method: 'tools/list' };
export const CallToolRequestSchema = { method: 'tools/call' };
export const InitializeRequestSchema = { method: 'initialize' };

export const mcpAuthRouter = async () => ({
  handle: async () => ({ headers: {}, body: {} }),
});

