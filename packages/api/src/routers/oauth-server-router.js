"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOAuthServerRouter = createOAuthServerRouter;
const express_1 = require("express");
const tsyringe_1 = require("tsyringe");
const crypto = __importStar(require("crypto"));
const oauth_credential_service_1 = require("../services/oauth-credential-service");
// In-memory stores (consider Redis for production)
const authorizationCodes = new Map();
const accessTokens = new Map();
function createOAuthServerRouter() {
    const router = (0, express_1.Router)();
    const oauthCredService = tsyringe_1.container.resolve(oauth_credential_service_1.OAuthCredentialService);
    // OAuth Discovery Metadata Endpoint
    router.get('/:agentId/.well-known/oauth-authorization-server', (req, res) => {
        const { agentId } = req.params;
        const baseUrl = process.env.OAUTH_BASE_URL || `${req.protocol}://${req.get('host')}`;
        const metadata = {
            issuer: `${baseUrl}/external/${agentId}`,
            authorization_endpoint: `${baseUrl}/external/${agentId}/oauth/authorize`,
            token_endpoint: `${baseUrl}/external/${agentId}/oauth/token`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256', 'plain'],
            token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
            scopes_supported: ['mcp:read', 'mcp:execute'],
            claims_supported: ['sub', 'email', 'agent_id']
        };
        res.json(metadata);
    });
    // OAuth Authorization Endpoint
    router.get('/:agentId/oauth/authorize', async (req, res) => {
        try {
            const { agentId } = req.params;
            const { client_id, redirect_uri, response_type, scope, state, code_challenge, code_challenge_method } = req.query;
            // Validate parameters
            if (!client_id || !response_type) {
                return res.status(400).json({
                    error: 'invalid_request',
                    error_description: 'Missing required parameters'
                });
            }
            if (response_type !== 'code') {
                return res.status(400).json({
                    error: 'unsupported_response_type',
                    error_description: 'Only authorization code flow is supported'
                });
            }
            // Validate client credentials
            const credentials = oauthCredService.getCredentials(agentId);
            if (!credentials || credentials.clientId !== client_id) {
                return res.status(400).json({
                    error: 'invalid_client',
                    error_description: 'Invalid client ID'
                });
            }
            // Check if remote access is enabled
            const remoteConfig = oauthCredService.getRemoteAccessConfig(agentId);
            if (!remoteConfig.enabled) {
                return res.status(403).json({
                    error: 'access_denied',
                    error_description: 'Remote access is not enabled for this agent'
                });
            }
            console.log(`🔐 [OAUTH-SERVER] Authorization request for agent ${agentId} from client ${client_id}`);
            // Render authorization page
            const authorizationPageHtml = generateAuthorizationPage({
                agentId: agentId,
                clientId: client_id,
                redirectUri: redirect_uri,
                scope: scope,
                state: state,
                codeChallenge: code_challenge,
                codeChallengeMethod: code_challenge_method
            });
            res.setHeader('Content-Type', 'text/html');
            res.send(authorizationPageHtml);
        }
        catch (error) {
            console.error(`❌ [OAUTH-SERVER] Authorization error for agent ${req.params.agentId}:`, error);
            res.status(500).json({
                error: 'server_error',
                error_description: 'Internal server error'
            });
        }
    });
    // OAuth Authorization Decision Endpoint (POST from authorization page)
    router.post('/:agentId/oauth/authorize', async (req, res) => {
        try {
            const { agentId } = req.params;
            const { client_id, redirect_uri, scope, state, code_challenge, code_challenge_method, user_email, decision } = req.body;
            if (decision !== 'allow') {
                const errorUrl = new URL(redirect_uri);
                errorUrl.searchParams.set('error', 'access_denied');
                errorUrl.searchParams.set('error_description', 'User denied access');
                if (state)
                    errorUrl.searchParams.set('state', state);
                return res.redirect(errorUrl.toString());
            }
            // Validate user is allowed
            if (!user_email || !oauthCredService.isUserAllowed(agentId, user_email)) {
                const errorUrl = new URL(redirect_uri);
                errorUrl.searchParams.set('error', 'access_denied');
                errorUrl.searchParams.set('error_description', 'User not authorized for this agent');
                if (state)
                    errorUrl.searchParams.set('state', state);
                return res.redirect(errorUrl.toString());
            }
            // Generate authorization code
            const authCode = crypto.randomBytes(16).toString('hex');
            const codeData = {
                code: authCode,
                agentId: agentId,
                clientId: client_id,
                redirectUri: redirect_uri,
                codeChallenge: code_challenge,
                codeChallengeMethod: code_challenge_method,
                expiresAt: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
            };
            authorizationCodes.set(authCode, codeData);
            // Clean up expired codes
            cleanupExpiredCodes();
            console.log(`✅ [OAUTH-SERVER] Generated authorization code for ${user_email} -> agent ${agentId}`);
            // Redirect back to client with authorization code
            const successUrl = new URL(redirect_uri);
            successUrl.searchParams.set('code', authCode);
            if (state)
                successUrl.searchParams.set('state', state);
            res.redirect(successUrl.toString());
        }
        catch (error) {
            console.error(`❌ [OAUTH-SERVER] Authorization decision error for agent ${req.params.agentId}:`, error);
            const errorUrl = new URL(req.body.redirect_uri);
            errorUrl.searchParams.set('error', 'server_error');
            errorUrl.searchParams.set('error_description', 'Internal server error');
            res.redirect(errorUrl.toString());
        }
    });
    // OAuth Token Endpoint
    router.post('/:agentId/oauth/token', async (req, res) => {
        try {
            const { agentId } = req.params;
            const { grant_type, code, client_id, client_secret, redirect_uri, code_verifier } = req.body;
            if (grant_type !== 'authorization_code') {
                return res.status(400).json({
                    error: 'unsupported_grant_type',
                    error_description: 'Only authorization code grant is supported'
                });
            }
            // Validate client credentials
            if (!oauthCredService.validateClientCredentials(agentId, client_id, client_secret)) {
                return res.status(401).json({
                    error: 'invalid_client',
                    error_description: 'Invalid client credentials'
                });
            }
            // Validate authorization code
            const codeData = authorizationCodes.get(code);
            if (!codeData || codeData.expiresAt < new Date()) {
                authorizationCodes.delete(code);
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'Invalid or expired authorization code'
                });
            }
            // Validate code belongs to this agent and client
            if (codeData.agentId !== agentId || codeData.clientId !== client_id) {
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'Authorization code mismatch'
                });
            }
            // Validate PKCE if present
            if (codeData.codeChallenge) {
                if (!code_verifier) {
                    return res.status(400).json({
                        error: 'invalid_request',
                        error_description: 'Code verifier required for PKCE'
                    });
                }
                const challenge = codeData.codeChallengeMethod === 'S256'
                    ? crypto.createHash('sha256').update(code_verifier).digest('base64url')
                    : code_verifier;
                if (challenge !== codeData.codeChallenge) {
                    return res.status(400).json({
                        error: 'invalid_grant',
                        error_description: 'Invalid code verifier'
                    });
                }
            }
            // Generate access token
            const accessToken = crypto.randomBytes(32).toString('hex');
            const refreshToken = crypto.randomBytes(32).toString('hex');
            const tokenData = {
                token: accessToken,
                agentId: agentId,
                clientId: client_id,
                expiresAt: new Date(Date.now() + 60 * 60 * 1000) // 1 hour
            };
            accessTokens.set(accessToken, tokenData);
            // Remove used authorization code
            authorizationCodes.delete(code);
            // Update last used timestamp
            oauthCredService.updateLastUsed(agentId);
            console.log(`🎫 [OAUTH-SERVER] Issued access token for client ${client_id} -> agent ${agentId}`);
            res.json({
                access_token: accessToken,
                token_type: 'Bearer',
                expires_in: 3600,
                refresh_token: refreshToken,
                scope: 'mcp:read mcp:execute'
            });
        }
        catch (error) {
            console.error(`❌ [OAUTH-SERVER] Token error for agent ${req.params.agentId}:`, error);
            res.status(500).json({
                error: 'server_error',
                error_description: 'Internal server error'
            });
        }
    });
    // Token validation middleware for other routes
    router.use('/:agentId/mcp/*', (req, res, next) => {
        const authHeader = req.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({
                error: 'invalid_token',
                error_description: 'Missing or invalid access token'
            });
        }
        const token = authHeader.substring(7);
        const tokenData = accessTokens.get(token);
        if (!tokenData || tokenData.expiresAt < new Date()) {
            accessTokens.delete(token);
            return res.status(401).json({
                error: 'invalid_token',
                error_description: 'Expired or invalid access token'
            });
        }
        if (tokenData.agentId !== req.params.agentId) {
            return res.status(403).json({
                error: 'insufficient_scope',
                error_description: 'Token not valid for this agent'
            });
        }
        req.agentId = tokenData.agentId;
        next();
    });
    return router;
}
/**
 * Generate HTML for the OAuth authorization page
 */
function generateAuthorizationPage(params) {
    return `
<!DOCTYPE html>
<html>
<head>
    <title>Authorize Access to ${params.agentId}</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; padding: 20px; background: #f5f5f5; }
        .container { max-width: 500px; margin: 0 auto; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
        h1 { color: #333; margin-bottom: 20px; }
        .agent-info { background: #f8f9fa; padding: 15px; border-radius: 4px; margin-bottom: 20px; }
        .scope-list { list-style: none; padding: 0; }
        .scope-list li { padding: 5px 0; }
        .scope-list li:before { content: "✓ "; color: #28a745; font-weight: bold; }
        .form-group { margin-bottom: 15px; }
        label { display: block; margin-bottom: 5px; font-weight: 500; }
        input[type="email"] { width: 100%; padding: 8px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px; }
        .button-group { display: flex; gap: 10px; margin-top: 20px; }
        .btn { padding: 10px 20px; border: none; border-radius: 4px; cursor: pointer; font-size: 14px; }
        .btn-primary { background: #007bff; color: white; }
        .btn-secondary { background: #6c757d; color: white; }
        .btn:hover { opacity: 0.9; }
        .warning { color: #dc3545; font-size: 12px; margin-top: 5px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>🔐 Authorization Request</h1>

        <div class="agent-info">
            <strong>Agent:</strong> ${params.agentId}<br>
            <strong>Client:</strong> ${params.clientId}<br>
            <strong>Redirect:</strong> ${params.redirectUri}
        </div>

        <p>This application is requesting access to your <strong>${params.agentId}</strong> agent with the following permissions:</p>

        <ul class="scope-list">
            <li>Read available tools and resources</li>
            <li>Execute tools on your behalf</li>
        </ul>

        <form method="POST" action="/external/${params.agentId}/oauth/authorize">
            <input type="hidden" name="client_id" value="${params.clientId}">
            <input type="hidden" name="redirect_uri" value="${params.redirectUri}">
            <input type="hidden" name="scope" value="${params.scope}">
            <input type="hidden" name="state" value="${params.state}">
            <input type="hidden" name="code_challenge" value="${params.codeChallenge}">
            <input type="hidden" name="code_challenge_method" value="${params.codeChallengeMethod}">

            <div class="form-group">
                <label for="user_email">Your Email Address:</label>
                <input type="email" id="user_email" name="user_email" required
                       placeholder="Enter your email to verify access">
                <div class="warning">Only authorized email addresses can access this agent.</div>
            </div>

            <div class="button-group">
                <button type="submit" name="decision" value="allow" class="btn btn-primary">
                    ✅ Allow Access
                </button>
                <button type="submit" name="decision" value="deny" class="btn btn-secondary">
                    ❌ Deny Access
                </button>
            </div>
        </form>
    </div>
</body>
</html>
  `;
}
/**
 * Clean up expired authorization codes and access tokens
 */
function cleanupExpiredCodes() {
    const now = new Date();
    for (const [code, data] of authorizationCodes.entries()) {
        if (data.expiresAt < now) {
            authorizationCodes.delete(code);
        }
    }
    for (const [token, data] of accessTokens.entries()) {
        if (data.expiresAt < now) {
            accessTokens.delete(token);
        }
    }
}
// Clean up expired tokens every 5 minutes
setInterval(cleanupExpiredCodes, 5 * 60 * 1000);
