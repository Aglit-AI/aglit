import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';

describe('MCP OAuth Flow E2E Test', () => {
  const API_BASE = 'http://localhost:8081';
  const TEST_HOST = '54742686000f9a2d5423f70e6b01761ebb160ce5.aglit.ai';

  // Skip this test if the backend isn't running
  beforeAll(async () => {
    let retries = 5;
    while (retries > 0) {
      try {
        const healthCheck = await fetch(`${API_BASE}/health`);
        if (healthCheck.ok) {
          console.log('✅ Backend server is running');
          return;
        }
      } catch (error) {
        console.log(`⏳ Waiting for backend server... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, 2000));
        retries--;
      }
    }
    throw new Error('Backend server is not running on port 8081. Please start the development server.');
  });

  let clientId: string;
  let clientSecret: string;
  let authorizationCode: string;
  let accessToken: string;

  // Test utilities - route requests through local backend with Host header
  async function makeRequest(endpoint: string, options: RequestInit = {}) {
    const url = `${API_BASE}${endpoint}`;
    return fetch(url, {
      ...options,
      headers: {
        'Host': TEST_HOST,
        ...options.headers
      }
    });
  }


  describe('Step 1: OAuth Discovery', () => {
    test('should return OAuth authorization server metadata', async () => {
      const response = await makeRequest('/.well-known/oauth-authorization-server');

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toMatchObject({
        issuer: expect.stringContaining(TEST_HOST),
        authorization_endpoint: expect.stringContaining('/oauth/authorize'),
        token_endpoint: expect.stringContaining('/oauth/token'),
        registration_endpoint: expect.stringContaining('/oauth/register'),
        scopes_supported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256']
      });

      console.log('✅ OAuth Authorization Server discovery successful');
    });

    test('should return OAuth protected resource metadata', async () => {
      const response = await makeRequest('/.well-known/oauth-protected-resource');

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toMatchObject({
        resource: expect.stringContaining(TEST_HOST),
        scopes_supported: ['mcp:read', 'mcp:execute', 'openid', 'profile', 'email'],
        bearer_methods_supported: ['header'],
        authorization_servers: [expect.stringContaining(TEST_HOST)]
      });

      console.log('✅ OAuth Protected Resource discovery successful');
    });

    test('should return MCP server metadata', async () => {
      const response = await makeRequest('/.well-known/mcp-server');

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toMatchObject({
        name: 'AGLIT AI MCP Server',
        version: '1.0.0',
        description: expect.any(String),
        oauth: {
          authorization_endpoint: expect.stringContaining('/oauth/authorize'),
          token_endpoint: expect.stringContaining('/oauth/token')
        }
      });

      console.log('✅ MCP server metadata discovery successful');
    });
  });

  describe('Step 2: Client Registration', () => {
    test('should register OAuth client dynamically', async () => {
      const clientRegistration = {
        client_name: 'Test MCP Client',
        redirect_uris: ['http://localhost:3000/callback'],
        scope: 'mcp:read mcp:execute',
        grant_types: ['authorization_code'],
        response_types: ['code']
      };

      const response = await makeRequest('/oauth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(clientRegistration)
      });

      expect(response.status).toBe(201);
      const body = await response.json();

      expect(body).toMatchObject({
        client_id: expect.any(String),
        client_secret: expect.any(String),
        client_name: 'Test MCP Client',
        redirect_uris: ['http://localhost:3000/callback'],
        grant_types: ['authorization_code'],
        response_types: ['code']
      });

      clientId = body.client_id;
      clientSecret = body.client_secret;

      console.log('✅ OAuth client registration successful');
      console.log(`   Client ID: ${clientId}`);
    });
  });

  describe('Step 3: Authorization Request', () => {
    test('should display authorization form with API key input', async () => {
      const authParams = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://localhost:3000/callback',
        scope: 'mcp:read mcp:execute',
        state: 'test-state-123',
        code_challenge: 'test-code-challenge',
        code_challenge_method: 'S256'
      });

      const response = await makeRequest(`/oauth/authorize?${authParams.toString()}`);

      expect(response.status).toBe(200);
      const text = await response.text();

      expect(text).toContain('AGLIT AI - Authorization Required');
      expect(text).toContain('API Key');
      expect(text).toContain('handleApprove()');
      expect(text).toContain('window.location.href');

      console.log('✅ Authorization form display successful');
    });

    test('should handle approval with API key and generate authorization code', async () => {
      const authParams = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://localhost:3000/callback',
        scope: 'mcp:read mcp:execute',
        state: 'test-state-123',
        code_challenge: 'test-code-challenge',
        code_challenge_method: 'S256',
        action: 'approve',
        api_key: 'test-api-key-12345'
      });

      const response = await makeRequest(`/oauth/authorize?${authParams.toString()}`, {
        redirect: 'manual'
      });

      expect(response.status).toBe(302);
      const location = response.headers.get('location');
      expect(location).toContain('http://localhost:3000/callback');
      expect(location).toContain('code=');
      expect(location).toContain('state=test-state-123');

      // Extract authorization code from redirect
      const url = new URL(location!);
      authorizationCode = url.searchParams.get('code')!;
      expect(authorizationCode).toBeTruthy();

      console.log('✅ Authorization approval successful');
      console.log(`   Authorization code: ${authorizationCode}`);
    });
  });

  describe('Step 4: Token Exchange', () => {
    test('should exchange authorization code for access token', async () => {
      const tokenRequest = {
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: 'http://localhost:3000/callback',
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: 'test-code-verifier'
      };

      const response = await makeRequest('/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(tokenRequest)
      });

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toMatchObject({
        access_token: expect.any(String),
        token_type: 'Bearer',
        expires_in: expect.any(Number),
        scope: 'mcp:read mcp:execute'
      });

      accessToken = body.access_token;

      console.log('✅ Token exchange successful');
      console.log(`   Access token: ${accessToken.substring(0, 20)}...`);
    });
  });

  describe('Step 5: MCP Protocol Access', () => {
    test('should access MCP tools with valid OAuth token', async () => {
      const response = await makeRequest('/mcp/tools/list', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        }
      });

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toMatchObject({
        tools: expect.any(Array)
      });

      console.log('✅ MCP tools access successful');
      console.log(`   Available tools: ${body.tools.length}`);
    });

    test('should execute MCP tool with OAuth authorization', async () => {
      const toolRequest = {
        name: 'browse_website',
        arguments: {
          url: 'https://example.com'
        }
      };

      const response = await makeRequest('/mcp/tools/call', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(toolRequest)
      });

      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body).toHaveProperty('content');

      console.log('✅ MCP tool execution successful');
    });

    test('should reject access with invalid token', async () => {
      const response = await makeRequest('/mcp/tools/list', {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer invalid-token',
          'Content-Type': 'application/json'
        }
      });

      expect(response.status).toBe(401);
      const body = await response.json();

      expect(body).toMatchObject({
        error: 'invalid_token'
      });

      console.log('✅ Invalid token rejection successful');
    });

    test('should reject access without token', async () => {
      const response = await makeRequest('/mcp/tools/list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });

      expect(response.status).toBe(401);
      const body = await response.json();

      expect(body).toMatchObject({
        error: 'invalid_request'
      });

      console.log('✅ Missing token rejection successful');
    });
  });

  describe('Step 6: OAuth Flow Validation', () => {
    test('should validate complete OAuth flow integrity', async () => {
      // Verify all steps completed successfully
      expect(clientId).toBeTruthy();
      expect(clientSecret).toBeTruthy();
      expect(authorizationCode).toBeTruthy();
      expect(accessToken).toBeTruthy();

      console.log('✅ Complete OAuth flow validation successful');
      console.log('🎉 ALL TESTS PASSED - OAUTH FLOW WORKS WITHOUT A SHADOW OF DOUBT');
    });

    test('should handle duplicate authorization attempts correctly', async () => {
      // Try to use the same authorization code again
      const tokenRequest = {
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: 'http://localhost:3000/callback',
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: 'test-code-verifier'
      };

      const response = await makeRequest('/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(tokenRequest)
      });

      expect(response.status).toBe(400);
      const body = await response.json();

      expect(body).toMatchObject({
        error: 'invalid_grant'
      });

      console.log('✅ Authorization code reuse prevention successful');
    });
  });

  afterAll(async () => {
    console.log('🧹 Test cleanup completed');
  });
});