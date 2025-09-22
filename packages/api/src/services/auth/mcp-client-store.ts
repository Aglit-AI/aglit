import { injectable, inject } from 'tsyringe';
import {
  OAuthRegisteredClientsStore
} from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  OAuthClientInformationFull,
  OAuthClientMetadata
} from '@modelcontextprotocol/sdk/shared/auth.js';

/**
 * MCP SDK-compatible client store that wraps our existing dynamic client registry
 */
@injectable()
export class MCPClientStore implements OAuthRegisteredClientsStore {
  constructor(
    @inject('DynamicClientRegistry') private dynamicClientRegistry: any
  ) {}

  /**
   * Get client information by client ID
   */
  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    try {
      // Use existing dynamic client registry to find the client
      const clientExists = this.dynamicClientRegistry.validateClientCredentials('*', clientId);

      if (!clientExists) {
        return undefined;
      }

      // Extract agent ID from client ID format: mcp_{agentId}_{randomPart}_{hash}
      const agentId = this.extractAgentIdFromClientId(clientId);
      if (!agentId) {
        return undefined;
      }

      // Generate client information in MCP SDK format
      return {
        client_id: clientId,
        client_name: `MCP Client for ${agentId}`,
        redirect_uris: [
          'https://claude.ai/api/mcp/auth_callback',
          'http://localhost:3000/callback'
        ],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        scope: 'mcp:read mcp:execute openid profile email',
        // Optional fields
        client_uri: `https://${agentId}.aglit.ai`,
        logo_uri: `https://${agentId}.aglit.ai/logo.png`,
        tos_uri: 'https://aglit.ai/terms',
        policy_uri: 'https://aglit.ai/privacy'
      };
    } catch (error) {
      console.error(`[MCPClientStore] Error getting client ${clientId}:`, error);
      return undefined;
    }
  }

  /**
   * Register a new client (dynamic client registration)
   */
  async registerClient(
    clientMetadata: OAuthClientMetadata,
    agentId?: string
  ): Promise<OAuthClientInformationFull> {
    if (!agentId) {
      throw new Error('Agent ID is required for client registration');
    }

    try {
      // Generate client credentials using existing logic
      const clientCredentials = this.dynamicClientRegistry.generateClientCredentials(agentId);

      const clientInformation: OAuthClientInformationFull = {
        client_id: clientCredentials.clientId,
        client_secret: clientCredentials.clientSecret,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_secret_expires_at: 0, // Never expires

        // Merge provided metadata with defaults
        redirect_uris: clientMetadata.redirect_uris,
        grant_types: clientMetadata.grant_types || ['authorization_code', 'refresh_token'],
        response_types: clientMetadata.response_types || ['code'],
        token_endpoint_auth_method: clientMetadata.token_endpoint_auth_method || 'client_secret_basic',
        scope: clientMetadata.scope || 'mcp:read mcp:execute openid profile email',
        client_name: clientMetadata.client_name || `MCP Client for ${agentId}`,
        client_uri: clientMetadata.client_uri || `https://${agentId}.aglit.ai`,
        logo_uri: clientMetadata.logo_uri,
        contacts: clientMetadata.contacts,
        tos_uri: clientMetadata.tos_uri || 'https://aglit.ai/terms',
        policy_uri: clientMetadata.policy_uri || 'https://aglit.ai/privacy',
        jwks_uri: clientMetadata.jwks_uri,
        jwks: clientMetadata.jwks,
        software_id: clientMetadata.software_id,
        software_version: clientMetadata.software_version,
        software_statement: clientMetadata.software_statement
      };

      // Store the client registration (may need to extend existing registry)
      this.dynamicClientRegistry.storeClientRegistration(agentId, clientInformation);

      console.log(`[MCPClientStore] Registered new client for agent ${agentId}: ${clientCredentials.clientId}`);

      return clientInformation;
    } catch (error) {
      console.error(`[MCPClientStore] Error registering client for agent ${agentId}:`, error);
      throw new Error('Client registration failed');
    }
  }

  /**
   * Update client information
   */
  async updateClient(
    clientId: string,
    clientMetadata: Partial<OAuthClientMetadata>
  ): Promise<OAuthClientInformationFull> {
    const existingClient = await this.getClient(clientId);
    if (!existingClient) {
      throw new Error('Client not found');
    }

    // Merge updates with existing client information
    const updatedClient: OAuthClientInformationFull = {
      ...existingClient,
      ...clientMetadata
    };

    // Update in registry (may need to extend existing registry)
    const agentId = this.extractAgentIdFromClientId(clientId);
    if (agentId) {
      this.dynamicClientRegistry.storeClientRegistration(agentId, updatedClient);
    }

    console.log(`[MCPClientStore] Updated client ${clientId}`);
    return updatedClient;
  }

  /**
   * Delete a client registration
   */
  async deleteClient(clientId: string): Promise<void> {
    const agentId = this.extractAgentIdFromClientId(clientId);
    if (agentId) {
      // Remove from registry (may need to extend existing registry)
      this.dynamicClientRegistry.removeClientRegistration(agentId, clientId);
      console.log(`[MCPClientStore] Deleted client ${clientId}`);
    }
  }

  /**
   * List all registered clients for an agent
   */
  async listClients(agentId?: string): Promise<OAuthClientInformationFull[]> {
    try {
      if (agentId) {
        // List clients for specific agent
        const client = await this.getClient(`mcp_${agentId}_`);
        return client ? [client] : [];
      }

      // List all clients (may need to extend existing registry)
      const allClients = this.dynamicClientRegistry.getAllClients();
      const mcpClients: OAuthClientInformationFull[] = [];

      for (const clientData of allClients) {
        const client = await this.getClient(clientData.clientId);
        if (client) {
          mcpClients.push(client);
        }
      }

      return mcpClients;
    } catch (error) {
      console.error('[MCPClientStore] Error listing clients:', error);
      return [];
    }
  }

  /**
   * Extract agent ID from client ID
   * Client ID format: mcp_{agentId}_{randomPart}_{hash}
   */
  private extractAgentIdFromClientId(clientId: string): string | null {
    if (!clientId.startsWith('mcp_')) {
      return null;
    }

    const parts = clientId.split('_');
    if (parts.length >= 3) {
      return parts[1]; // Extract agentId from mcp_{agentId}_{...}
    }

    return null;
  }

  /**
   * Check if a client is valid for a specific agent
   */
  async isClientValidForAgent(clientId: string, agentId: string): Promise<boolean> {
    try {
      return this.dynamicClientRegistry.validateClientCredentials(agentId, clientId);
    } catch (error) {
      console.error(`[MCPClientStore] Error validating client ${clientId} for agent ${agentId}:`, error);
      return false;
    }
  }

  /**
   * Get client secret (if available)
   */
  async getClientSecret(clientId: string): Promise<string | undefined> {
    try {
      const client = await this.getClient(clientId);
      return client?.client_secret;
    } catch (error) {
      console.error(`[MCPClientStore] Error getting client secret for ${clientId}:`, error);
      return undefined;
    }
  }
}