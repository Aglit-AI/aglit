import { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import * as crypto from 'crypto';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Dynamic Client Registration Service
 * Implements RFC 7591 - OAuth 2.0 Dynamic Client Registration Protocol
 * for OpenAI MCP connector compatibility
 */

export interface ClientRegistrationRequest {
  // Required by RFC 7591
  redirect_uris: string[];

  // Optional but commonly used
  client_name?: string;
  client_uri?: string;
  logo_uri?: string;
  scope?: string;
  contacts?: string[];
  tos_uri?: string;
  policy_uri?: string;
  jwks_uri?: string;
  jwks?: object;
  software_id?: string;
  software_version?: string;

  // Grant types and response types
  grant_types?: string[];
  response_types?: string[];

  // Token endpoint authentication
  token_endpoint_auth_method?: string;
  token_endpoint_auth_signing_alg?: string;

  // MCP-specific metadata
  application_type?: 'web' | 'native';
  subject_type?: 'public' | 'pairwise';

  // Resource indicators (RFC 8707)
  resource?: string[];
}

export interface ClientRegistrationResponse {
  // Standard OAuth client info
  client_id: string;
  client_secret?: string;
  client_id_issued_at?: number;
  client_secret_expires_at?: number;

  // Registration metadata
  registration_access_token?: string;
  registration_client_uri?: string;

  // Echoed back from request
  redirect_uris: string[];
  client_name?: string;
  client_uri?: string;
  logo_uri?: string;
  scope?: string;
  contacts?: string[];
  tos_uri?: string;
  policy_uri?: string;
  jwks_uri?: string;
  jwks?: object;
  software_id?: string;
  software_version?: string;
  grant_types?: string[];
  response_types?: string[];
  token_endpoint_auth_method?: string;
  token_endpoint_auth_signing_alg?: string;
  application_type?: string;
  subject_type?: string;

  // MCP-specific additions
  resource?: string[];
}

export interface RegisteredClient {
  clientId: string;
  clientSecret: string;
  agentId: string;
  registrationMetadata: ClientRegistrationRequest;
  registrationAccessToken: string;
  createdAt: Date;
  lastUsed?: Date;
  issuedAt: number;
  expiresAt?: number;
}

@singleton()
export class DynamicClientRegistry {
  private registeredClients = new Map<string, RegisteredClient>();
  private clientsByAgent = new Map<string, Set<string>>();
  private readonly DATABASE_NAME = 'oauth-clients';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    console.log('🔑 [DCR] Initialized OAuth dynamic client registry with persistence');
    // Load persisted clients asynchronously to avoid blocking constructor
    this.loadPersistedClients().catch(error => {
      console.error('🔑 [DCR] Failed to load persisted clients during initialization:', error);
    });
  }

  /**
   * Register a new OAuth client for an agent (RFC 7591)
   */
  async registerClient(
    agentId: string,
    registrationRequest: ClientRegistrationRequest
  ): Promise<ClientRegistrationResponse> {
    try {
      // Validate registration request
      this.validateRegistrationRequest(registrationRequest);

      // Generate client credentials
      const clientId = this.generateClientId(agentId);
      const clientSecret = this.generateClientSecret();
      const registrationAccessToken = this.generateRegistrationAccessToken();
      const issuedAt = Math.floor(Date.now() / 1000);

      // Default values per RFC 7591
      const grantTypes = registrationRequest.grant_types || ['authorization_code'];
      const responseTypes = registrationRequest.response_types || ['code'];
      const tokenEndpointAuthMethod =
        registrationRequest.token_endpoint_auth_method || 'client_secret_basic';
      const applicationType = registrationRequest.application_type || 'web';
      const subjectType = registrationRequest.subject_type || 'public';

      // Store registered client
      const registeredClient: RegisteredClient = {
        clientId,
        clientSecret,
        agentId,
        registrationMetadata: registrationRequest,
        registrationAccessToken,
        createdAt: new Date(),
        issuedAt,
        expiresAt: undefined, // Clients don't expire by default
      };

      this.registeredClients.set(clientId, registeredClient);

      // Track clients by agent
      if (!this.clientsByAgent.has(agentId)) {
        this.clientsByAgent.set(agentId, new Set());
      }
      this.clientsByAgent.get(agentId)!.add(clientId);

      // Save to persistent storage
      await this.saveClientToPersistentStorage(registeredClient);

      console.log(`✅ [DCR] Registered client ${clientId} for agent ${agentId}`);

      // Build response per RFC 7591
      const response: ClientRegistrationResponse = {
        client_id: clientId,
        client_secret: clientSecret,
        client_id_issued_at: issuedAt,
        client_secret_expires_at: 0, // 0 means no expiration
        registration_access_token: registrationAccessToken,
        registration_client_uri: this.buildRegistrationClientUri(clientId),

        // Echo back the registration metadata
        redirect_uris: registrationRequest.redirect_uris,
        client_name: registrationRequest.client_name,
        client_uri: registrationRequest.client_uri,
        logo_uri: registrationRequest.logo_uri,
        scope: registrationRequest.scope,
        contacts: registrationRequest.contacts,
        tos_uri: registrationRequest.tos_uri,
        policy_uri: registrationRequest.policy_uri,
        jwks_uri: registrationRequest.jwks_uri,
        jwks: registrationRequest.jwks,
        software_id: registrationRequest.software_id,
        software_version: registrationRequest.software_version,
        grant_types: grantTypes,
        response_types: responseTypes,
        token_endpoint_auth_method: tokenEndpointAuthMethod,
        token_endpoint_auth_signing_alg: registrationRequest.token_endpoint_auth_signing_alg,
        application_type: applicationType,
        subject_type: subjectType,
        resource: registrationRequest.resource,
      };

      return response;
    } catch (error) {
      console.error(`❌ [DCR] Registration failed for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Retrieve client configuration (RFC 7591 Section 3.1)
   */
  async getClientConfiguration(
    clientId: string,
    registrationAccessToken: string
  ): Promise<ClientRegistrationResponse> {
    const client = this.registeredClients.get(clientId);

    if (!client) {
      throw new Error('Client not found');
    }

    if (client.registrationAccessToken !== registrationAccessToken) {
      throw new Error('Invalid registration access token');
    }

    // Return the same format as registration response
    return this.buildClientConfigurationResponse(client);
  }

  /**
   * Update client configuration (RFC 7591 Section 3.2)
   */
  async updateClientConfiguration(
    clientId: string,
    registrationAccessToken: string,
    updateRequest: Partial<ClientRegistrationRequest>
  ): Promise<ClientRegistrationResponse> {
    const client = this.registeredClients.get(clientId);

    if (!client) {
      throw new Error('Client not found');
    }

    if (client.registrationAccessToken !== registrationAccessToken) {
      throw new Error('Invalid registration access token');
    }

    // Validate update request
    // if (updateRequest.redirect_uris) {
    //   this.validateRedirectUris(updateRequest.redirect_uris);
    // }

    // Update client metadata
    client.registrationMetadata = { ...client.registrationMetadata, ...updateRequest };

    console.log(`✅ [DCR] Updated client ${clientId} configuration`);

    return this.buildClientConfigurationResponse(client);
  }

  /**
   * Delete client registration (RFC 7591 Section 3.3)
   */
  async deleteClient(clientId: string, registrationAccessToken: string): Promise<void> {
    const client = this.registeredClients.get(clientId);

    if (!client) {
      throw new Error('Client not found');
    }

    if (client.registrationAccessToken !== registrationAccessToken) {
      throw new Error('Invalid registration access token');
    }

    // Remove from maps
    this.registeredClients.delete(clientId);
    this.clientsByAgent.get(client.agentId)?.delete(clientId);

    // Remove from persistent storage
    await this.deleteClientFromPersistentStorage(clientId);

    console.log(`✅ [DCR] Deleted client ${clientId} for agent ${client.agentId}`);
  }

  /**
   * Validate client credentials for OAuth flows
   */
  validateClientCredentials(agentId: string, clientId: string, clientSecret?: string): boolean {
    const client = this.registeredClients.get(clientId);

    if (!client || client.agentId !== agentId) {
      return false;
    }

    // For client_secret_basic or client_secret_post
    if (clientSecret && client.clientSecret !== clientSecret) {
      return false;
    }

    // Update last used timestamp
    client.lastUsed = new Date();

    return true;
  }

  /**
   * Get all clients for an agent
   */
  getClientsForAgent(agentId: string): RegisteredClient[] {
    const clientIds = this.clientsByAgent.get(agentId) || new Set();
    return Array.from(clientIds)
      .map(id => this.registeredClients.get(id))
      .filter((client): client is RegisteredClient => client !== undefined);
  }

  /**
   * Bridge: return OAuthClientInformationFull for a given clientId,
   * used by ApiKeyOAuthProvider.clientsStore.getClient(...)
   */
  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    const client = this.registeredClients.get(clientId);
    if (!client) {
      return undefined;
    }

    const metadata = client.registrationMetadata;

    const oauthClient: OAuthClientInformationFull = {
      client_id: client.clientId,
      client_name: metadata.client_name || 'MCP Client',
      redirect_uris: metadata.redirect_uris || [],
      scope: metadata.scope || 'mcp:read mcp:execute',
      grant_types: metadata.grant_types || ['authorization_code', 'refresh_token'],
      response_types: metadata.response_types || ['code'],
      token_endpoint_auth_method: metadata.token_endpoint_auth_method || 'none',
    };

    return oauthClient;
  }

  /**
   * Bridge: save OAuthClientInformationFull into this registry,
   * used by ApiKeyOAuthProvider.clientsStore.registerClient/saveClient(...)
   *
   * This is where we effectively support "dynamic/anything":
   * whatever redirect_uris the MCP client provides will be stored and
   * later returned by getClient(), so redirect_uri validation passes.
   */
  async saveClient(clientInfo: OAuthClientInformationFull): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const clientId = clientInfo.client_id || this.generateClientId('mcp');
    const existing = this.registeredClients.get(clientId);

    const registrationMetadata: ClientRegistrationRequest = {
      redirect_uris: clientInfo.redirect_uris || [],
      client_name: clientInfo.client_name,
      scope: clientInfo.scope,
      grant_types: clientInfo.grant_types,
      response_types: clientInfo.response_types,
      token_endpoint_auth_method: clientInfo.token_endpoint_auth_method,
      // all other fields are optional/unknown here
    };

    const agentId = existing?.agentId || 'mcp_dynamic';

    const registeredClient: RegisteredClient = {
      clientId,
      clientSecret: existing?.clientSecret || this.generateClientSecret(),
      agentId,
      registrationMetadata,
      registrationAccessToken:
        existing?.registrationAccessToken || this.generateRegistrationAccessToken(),
      createdAt: existing?.createdAt || new Date(),
      lastUsed: new Date(),
      issuedAt: existing?.issuedAt || now,
      expiresAt: existing?.expiresAt,
    };

    this.registeredClients.set(clientId, registeredClient);

    if (!this.clientsByAgent.has(agentId)) {
      this.clientsByAgent.set(agentId, new Set());
    }
    this.clientsByAgent.get(agentId)!.add(clientId);

    await this.saveClientToPersistentStorage(registeredClient);

    console.log(
      `💾 [DCR] Saved client ${clientId} via saveClient() with redirect_uris:`,
      registrationMetadata.redirect_uris
    );
  }

  /**
   * Validate registration request per RFC 7591
   */
  private validateRegistrationRequest(request: ClientRegistrationRequest): void {
    // You’ve intentionally relaxed redirect_uris validation to allow dynamic callbacks.
    // Keep or re-enable this if you want stricter checks.

    // if (!request.redirect_uris || !Array.isArray(request.redirect_uris) || request.redirect_uris.length === 0) {
    //   throw new Error('redirect_uris is required and must be a non-empty array');
    // }

    // this.validateRedirectUris(request.redirect_uris);

    // Validate grant types
    if (request.grant_types) {
      const supportedGrantTypes = ['authorization_code', 'refresh_token'];
      for (const grantType of request.grant_types) {
        if (!supportedGrantTypes.includes(grantType)) {
          throw new Error(`Unsupported grant type: ${grantType}`);
        }
      }
    }

    // Validate response types
    if (request.response_types) {
      const supportedResponseTypes = ['code'];
      for (const responseType of request.response_types) {
        if (!supportedResponseTypes.includes(responseType)) {
          throw new Error(`Unsupported response type: ${responseType}`);
        }
      }
    }

    // Validate token endpoint auth method
    if (request.token_endpoint_auth_method) {
      const supportedMethods = ['client_secret_basic', 'client_secret_post', 'none'];
      if (!supportedMethods.includes(request.token_endpoint_auth_method)) {
        throw new Error(
          `Unsupported token endpoint auth method: ${request.token_endpoint_auth_method}`
        );
      }
    }
  }

  /**
   * Validate redirect URIs
   */
  private validateRedirectUris(redirectUris: string[]): void {
    for (const uri of redirectUris) {
      try {
        const url = new URL(uri);

        // Must be absolute URI
        if (!url.protocol || !url.host) {
          throw new Error(`Invalid redirect URI: ${uri}`);
        }

        // Security: Disallow localhost for production (except specific cases)
        if (url.hostname === 'localhost' && process.env.NODE_ENV === 'production') {
          throw new Error(`Localhost redirect URIs not allowed in production: ${uri}`);
        }
      } catch (error) {
        throw new Error(`Invalid redirect URI format: ${uri}`);
      }
    }
  }

  /**
   * Generate unique client ID
   */
  private generateClientId(agentId: string): string {
    const timestamp = Date.now().toString(36);
    const random = crypto.randomBytes(8).toString('hex');
    return `mcp_${agentId}_${timestamp}_${random}`;
  }

  /**
   * Generate secure client secret
   */
  private generateClientSecret(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  /**
   * Generate registration access token
   */
  private generateRegistrationAccessToken(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  /**
   * Build registration client URI for management
   */
  private buildRegistrationClientUri(clientId: string): string {
    const baseUrl = process.env.OAUTH_BASE_URL || 'https://localhost:8081';
    return `${baseUrl}/register/${clientId}`;
  }

  /**
   * Build client configuration response
   */
  private buildClientConfigurationResponse(client: RegisteredClient): ClientRegistrationResponse {
    const metadata = client.registrationMetadata;

    return {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      client_id_issued_at: client.issuedAt,
      client_secret_expires_at: client.expiresAt || 0,
      registration_access_token: client.registrationAccessToken,
      registration_client_uri: this.buildRegistrationClientUri(client.clientId),

      redirect_uris: metadata.redirect_uris,
      client_name: metadata.client_name,
      client_uri: metadata.client_uri,
      logo_uri: metadata.logo_uri,
      scope: metadata.scope,
      contacts: metadata.contacts,
      tos_uri: metadata.tos_uri,
      policy_uri: metadata.policy_uri,
      jwks_uri: metadata.jwks_uri,
      jwks: metadata.jwks,
      software_id: metadata.software_id,
      software_version: metadata.software_version,
      grant_types: metadata.grant_types,
      response_types: metadata.response_types,
      token_endpoint_auth_method: metadata.token_endpoint_auth_method,
      token_endpoint_auth_signing_alg: metadata.token_endpoint_auth_signing_alg,
      application_type: metadata.application_type,
      subject_type: metadata.subject_type,
      resource: metadata.resource,
    };
  }

  /**
   * Load persisted clients from storage
   */
  private async loadPersistedClients(): Promise<void> {
    try {
      // Load client index to know which clients exist
      const clientIndex =
        (await this.storageManager.get<string[]>(this.DATABASE_NAME, 'client-index')) || [];

      for (const clientId of clientIndex) {
        try {
          const client = await this.storageManager.get<RegisteredClient>(
            this.DATABASE_NAME,
            clientId
          );
          if (client) {
            // Restore client to memory
            this.registeredClients.set(clientId, client);

            // Update agent index
            if (!this.clientsByAgent.has(client.agentId)) {
              this.clientsByAgent.set(client.agentId, new Set());
            }
            this.clientsByAgent.get(client.agentId)!.add(clientId);
          }
        } catch (error) {
          console.warn(`⚠️ [DCR] Failed to load client ${clientId}:`, error);
        }
      }

      const clientCount = this.registeredClients.size;
      console.log(`🔑 [DCR] Loaded ${clientCount} persisted OAuth clients`);
    } catch (error) {
      console.log(`⚠️ [DCR] Failed to load persisted clients:`, error);
    }
  }

  /**
   * Save client to persistent storage
   */
  private async saveClientToPersistentStorage(client: RegisteredClient): Promise<void> {
    try {
      // Save the client
      await this.storageManager.put(this.DATABASE_NAME, client.clientId, client);

      // Update client index
      const clientIndex =
        (await this.storageManager.get<string[]>(this.DATABASE_NAME, 'client-index')) || [];
      if (!clientIndex.includes(client.clientId)) {
        clientIndex.push(client.clientId);
        await this.storageManager.put(this.DATABASE_NAME, 'client-index', clientIndex);
      }

      console.log(`💾 [DCR] Saved client ${client.clientId} to persistent storage`);
    } catch (error) {
      console.error(`❌ [DCR] Failed to save client ${client.clientId}:`, error);
    }
  }

  /**
   * Delete client from persistent storage
   */
  private async deleteClientFromPersistentStorage(clientId: string): Promise<void> {
    try {
      // Remove client data
      await this.storageManager.delete(this.DATABASE_NAME, clientId);

      // Update client index
      const clientIndex =
        (await this.storageManager.get<string[]>(this.DATABASE_NAME, 'client-index')) || [];
      const updatedIndex = clientIndex.filter(id => id !== clientId);
      await this.storageManager.put(this.DATABASE_NAME, 'client-index', updatedIndex);

      console.log(`🗑️ [DCR] Deleted client ${clientId} from persistent storage`);
    } catch (error) {
      console.error(`❌ [DCR] Failed to delete client ${clientId}:`, error);
    }
  }
}
