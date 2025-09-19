import { Router } from 'express';
import { OAuthProxyService, AuthorizationRequest } from '../services/oauth-proxy-service';
import { AgentManagementService } from '../services/agent-management-service';
import crypto from 'crypto';

export function createOAuthRouter(oauthService: OAuthProxyService, agentManagementService?: AgentManagementService): Router {
  const router = Router();

  // OAuth Authorization endpoint
  router.get('/authorize', async (req, res) => {
    try {
      const {
        client_id,
        redirect_uri,
        scope = 'read:agents execute:tools',
        state,
        response_type = 'code',
        code_challenge,
        code_challenge_method
      } = req.query as any;

      if (!client_id || !redirect_uri) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'client_id and redirect_uri are required'
        });
      }

      const client = oauthService.getClient(client_id);
      if (!client) {
        return res.status(400).json({
          error: 'invalid_client',
          error_description: 'Invalid client_id'
        });
      }

      // For trusted clients (like Claude Desktop), auto-approve
      if (client.trusted) {
        // Generate a user ID (using default user for simplified approach)
        const userId = 'default-user';

        const authCode = await oauthService.createAuthorizationCode(
          userId,
          client_id,
          redirect_uri,
          scope.split(' '),
          code_challenge,
          code_challenge_method
        );

        const redirectUrl = new URL(redirect_uri);
        redirectUrl.searchParams.set('code', authCode);
        if (state) {
          redirectUrl.searchParams.set('state', state);
        }

        return res.redirect(redirectUrl.toString());
      }

      // For non-trusted clients, show consent screen
      res.render('oauth-consent', {
        client,
        scope: scope.split(' '),
        redirect_uri,
        state,
        client_id,
        code_challenge,
        code_challenge_method
      });
    } catch (error) {
      console.error('❌ [OAuth] Authorization error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  // OAuth Consent handling
  router.post('/consent', async (req, res) => {
    try {
      const {
        client_id,
        redirect_uri,
        scope,
        state,
        code_challenge,
        code_challenge_method,
        user_consent
      } = req.body;

      if (user_consent !== 'allow') {
        const redirectUrl = new URL(redirect_uri);
        redirectUrl.searchParams.set('error', 'access_denied');
        if (state) {
          redirectUrl.searchParams.set('state', state);
        }
        return res.redirect(redirectUrl.toString());
      }

      // Generate a user ID (using default user for simplified approach)
      const userId = 'default-user';

      const authCode = await oauthService.createAuthorizationCode(
        userId,
        client_id,
        redirect_uri,
        scope.split(' '),
        code_challenge,
        code_challenge_method
      );

      const redirectUrl = new URL(redirect_uri);
      redirectUrl.searchParams.set('code', authCode);
      if (state) {
        redirectUrl.searchParams.set('state', state);
      }

      res.redirect(redirectUrl.toString());
    } catch (error) {
      console.error('❌ [OAuth] Consent error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Internal server error'
      });
    }
  });

  // OAuth Token endpoint
  router.post('/token', async (req, res) => {
    try {
      const {
        grant_type,
        code,
        client_id,
        client_secret,
        redirect_uri,
        code_verifier,
        refresh_token
      } = req.body;

      if (grant_type === 'authorization_code') {
        if (!code || !client_id || !redirect_uri) {
          return res.status(400).json({
            error: 'invalid_request',
            error_description: 'code, client_id, and redirect_uri are required'
          });
        }

        const token = await oauthService.exchangeCodeForToken(
          code,
          client_id,
          client_secret,
          redirect_uri,
          code_verifier
        );

        res.json({
          access_token: token.accessToken,
          token_type: 'Bearer',
          expires_in: Math.floor((token.expiresAt.getTime() - Date.now()) / 1000),
          refresh_token: token.refreshToken,
          scope: token.scopes.join(' ')
        });
      } else if (grant_type === 'refresh_token') {
        if (!refresh_token) {
          return res.status(400).json({
            error: 'invalid_request',
            error_description: 'refresh_token is required'
          });
        }

        const token = await oauthService.refreshToken(refresh_token);

        res.json({
          access_token: token.accessToken,
          token_type: 'Bearer',
          expires_in: Math.floor((token.expiresAt.getTime() - Date.now()) / 1000),
          refresh_token: token.refreshToken,
          scope: token.scopes.join(' ')
        });
      } else {
        res.status(400).json({
          error: 'unsupported_grant_type',
          error_description: 'Only authorization_code and refresh_token grant types are supported'
        });
      }
    } catch (error) {
      console.error('❌ [OAuth] Token error:', error);
      res.status(400).json({
        error: 'invalid_grant',
        error_description: error instanceof Error ? error.message : 'Token exchange failed'
      });
    }
  });

  // Token revocation endpoint
  router.post('/revoke', async (req, res) => {
    try {
      const { token, token_type_hint } = req.body;

      if (!token) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'token is required'
        });
      }

      const revoked = await oauthService.revokeToken(token);

      res.json({ revoked });
    } catch (error) {
      console.error('❌ [OAuth] Revocation error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Token revocation failed'
      });
    }
  });

  // Token introspection endpoint (RFC 7662)
  router.post('/introspect', async (req, res) => {
    try {
      const { token } = req.body;

      if (!token) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'token is required'
        });
      }

      const tokenInfo = await oauthService.validateToken(token);

      if (!tokenInfo) {
        return res.json({ active: false });
      }

      res.json({
        active: true,
        client_id: tokenInfo.clientId,
        username: tokenInfo.userId,
        scope: tokenInfo.scopes.join(' '),
        exp: Math.floor(tokenInfo.expiresAt.getTime() / 1000),
        iat: Math.floor((tokenInfo.expiresAt.getTime() - 3600000) / 1000), // Approximate issued time
        sub: tokenInfo.userId,
        aud: tokenInfo.clientId
      });
    } catch (error) {
      console.error('❌ [OAuth] Introspection error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Token introspection failed'
      });
    }
  });

  // User token management endpoints
  router.get('/user/:userId/tokens', async (req, res) => {
    try {
      const { userId } = req.params;
      const tokens = oauthService.getTokensForUser(userId);

      res.json({
        tokens: tokens.map(token => ({
          clientId: token.clientId,
          scopes: token.scopes,
          expiresAt: token.expiresAt,
          // Don't include actual token values for security
        }))
      });
    } catch (error) {
      console.error('❌ [OAuth] User tokens error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Failed to retrieve user tokens'
      });
    }
  });

  router.delete('/user/:userId/tokens', async (req, res) => {
    try {
      const { userId } = req.params;
      const revokedCount = await oauthService.revokeAllTokensForUser(userId);

      res.json({
        revoked: revokedCount,
        message: `Revoked ${revokedCount} tokens for user ${userId}`
      });
    } catch (error) {
      console.error('❌ [OAuth] Revoke all tokens error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Failed to revoke user tokens'
      });
    }
  });

  // OAuth client information endpoint
  router.get('/clients', async (req, res) => {
    try {
      const clients = oauthService.getClients();

      res.json({
        clients: clients.map(client => ({
          id: client.id,
          name: client.name,
          scopes: client.scopes,
          trusted: client.trusted
          // Don't include secret or redirect URIs for security
        }))
      });
    } catch (error) {
      console.error('❌ [OAuth] Clients error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Failed to retrieve clients'
      });
    }
  });

  // OAuth stats endpoint
  router.get('/stats', async (req, res) => {
    try {
      const stats = oauthService.getStats();
      res.json(stats);
    } catch (error) {
      console.error('❌ [OAuth] Stats error:', error);
      res.status(500).json({
        error: 'server_error',
        error_description: 'Failed to retrieve OAuth stats'
      });
    }
  });

  // Health check
  router.get('/health', (req, res) => {
    res.json({
      status: 'healthy',
      service: 'oauth-router',
      timestamp: new Date().toISOString()
    });
  });

  // OAuth callback endpoint (for testing)
  router.get('/callback', (req, res) => {
    const { code, state, error, error_description } = req.query;

    if (error) {
      return res.status(400).json({
        error,
        error_description,
        message: 'OAuth authorization failed'
      });
    }

    res.json({
      success: true,
      code,
      state,
      message: 'OAuth authorization successful',
      next_steps: [
        '1. Exchange the authorization code for an access token',
        '2. Use the access token to make API requests',
        '3. Store the refresh token for token renewal'
      ]
    });
  });

  return router;
}

// Middleware to validate OAuth tokens with access control
export function createOAuthMiddleware(oauthService: OAuthProxyService) {
  return async (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'unauthorized',
        error_description: 'Bearer token required'
      });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix
    const tokenInfo = await oauthService.validateToken(token);

    if (!tokenInfo) {
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Token is invalid or expired'
      });
    }

    // Check access control if agent is specified
    const agentId = req.params.agentId || extractAgentFromPath(req.path);
    if (agentId) {
      const accessAllowed = await checkAgentAccessControl(agentId, tokenInfo.userEmail);
      if (!accessAllowed) {
        return res.status(403).json({
          error: 'access_denied',
          error_description: 'Your email address is not authorized to access this agent'
        });
      }
    }

    // Add token info to request for use in route handlers
    req.oauth = {
      token: tokenInfo,
      userId: tokenInfo.userId,
      clientId: tokenInfo.clientId,
      scopes: tokenInfo.scopes,
      userEmail: tokenInfo.userEmail
    };

    next();
  };
}

// Helper function to extract agent ID from URL path
function extractAgentFromPath(path: string): string | null {
  // Extract from paths like /agents/agent-id/... or /external/agent-id/...
  const agentMatch = path.match(/\/(agents|external)\/([^\/]+)/);
  return agentMatch ? agentMatch[2] : null;
}

// Helper function to check agent access control
async function checkAgentAccessControl(agentId: string, userEmail: string | undefined): Promise<boolean> {
  if (!userEmail) {
    return false; // No email provided in token
  }

  try {
    // Call the access control API to get agent configuration
    const response = await fetch(`http://localhost:8081/agents/${agentId}/access-control`);
    if (!response.ok) {
      console.warn(`Failed to get access control for agent ${agentId}`);
      return true; // Default to allow if configuration cannot be retrieved
    }

    const accessControl = await response.json();

    // If no restrictions are configured, allow access
    if (accessControl.allowedEmails.length === 0 && accessControl.allowedDomains.length === 0) {
      return true; // No restrictions configured, allow access
    }

    // Check email whitelist
    if (accessControl.allowedEmails.includes(userEmail)) {
      return true;
    }

    // Check domain whitelist
    const emailDomain = userEmail.split('@')[1];
    if (emailDomain && accessControl.allowedDomains.includes(emailDomain)) {
      return true;
    }

    return false; // Not in whitelist
  } catch (error) {
    console.error('Error checking access control:', error);
    return true; // Default to allow on error to prevent service disruption
  }
}

// Middleware to check specific scopes
export function requireScopes(requiredScopes: string[]) {
  return (req: any, res: any, next: any) => {
    if (!req.oauth) {
      return res.status(401).json({
        error: 'unauthorized',
        error_description: 'OAuth authentication required'
      });
    }

    const hasRequiredScopes = requiredScopes.every(scope =>
      req.oauth.scopes.includes(scope)
    );

    if (!hasRequiredScopes) {
      return res.status(403).json({
        error: 'insufficient_scope',
        error_description: `Required scopes: ${requiredScopes.join(', ')}`,
        provided_scopes: req.oauth.scopes
      });
    }

    next();
  };
}