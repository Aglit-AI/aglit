"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OAuthProxyService = void 0;
const events_1 = __importDefault(require("events"));
const crypto_1 = __importDefault(require("crypto"));
class OAuthProxyService extends events_1.default {
    constructor() {
        super();
        this.tokens = new Map();
        this.authCodes = new Map();
        this.clients = new Map();
        this.initializeDefaultClients();
        // Clean up expired tokens and codes every hour
        setInterval(() => this.cleanupExpired(), 3600000);
    }
    initializeDefaultClients() {
        // Claude Desktop client
        this.clients.set('claude-desktop', {
            id: 'claude-desktop',
            secret: process.env.CLAUDE_DESKTOP_CLIENT_SECRET || crypto_1.default.randomBytes(32).toString('hex'),
            name: 'Claude Desktop',
            redirectUris: [
                'claude://oauth/callback',
                'http://localhost:8081/oauth/callback'
            ],
            scopes: ['read:agents', 'execute:tools', 'manage:tunnels'],
            trusted: true
        });
        // OpenAI/ChatGPT client
        this.clients.set('openai-chatgpt', {
            id: 'openai-chatgpt',
            secret: process.env.OPENAI_CLIENT_SECRET || crypto_1.default.randomBytes(32).toString('hex'),
            name: 'ChatGPT',
            redirectUris: [
                'https://chat.openai.com/aip/oauth/callback',
                'http://localhost:8081/oauth/callback'
            ],
            scopes: ['read:agents', 'execute:tools'],
            trusted: true
        });
        // Aglit.ai enterprise client
        this.clients.set('aglit-enterprise', {
            id: 'aglit-enterprise',
            secret: process.env.AGLIT_ENTERPRISE_SECRET || crypto_1.default.randomBytes(32).toString('hex'),
            name: 'Aglit.ai Enterprise',
            redirectUris: [
                'https://aglit.ai/oauth/callback',
                'https://api.aglit.ai/oauth/callback',
                'http://localhost:8081/oauth/callback'
            ],
            scopes: ['read:agents', 'execute:tools', 'manage:tunnels', 'admin:users'],
            trusted: true
        });
        console.log('🔑 [OAuth] Initialized default OAuth clients');
        console.log(`📋 [OAuth] Registered clients: ${Array.from(this.clients.keys()).join(', ')}`);
    }
    async generateAuthorizationUrl(request) {
        // Validate client
        const client = this.clients.get(request.clientId);
        if (!client) {
            throw new Error(`Invalid client_id: ${request.clientId}`);
        }
        // Validate redirect URI
        if (!client.redirectUris.includes(request.redirectUri)) {
            throw new Error(`Invalid redirect_uri for client ${request.clientId}`);
        }
        // Validate scopes
        const requestedScopes = request.scope.split(' ');
        const invalidScopes = requestedScopes.filter(scope => !client.scopes.includes(scope));
        if (invalidScopes.length > 0) {
            throw new Error(`Invalid scopes: ${invalidScopes.join(', ')}`);
        }
        // Generate authorization URL
        const params = new URLSearchParams({
            client_id: request.clientId,
            redirect_uri: request.redirectUri,
            scope: request.scope,
            state: request.state,
            response_type: request.responseType
        });
        if (request.codeChallenge) {
            params.append('code_challenge', request.codeChallenge);
            params.append('code_challenge_method', request.codeChallengeMethod || 'S256');
        }
        const baseUrl = process.env.AGLIT_API_URL || 'https://api.aglit.ai';
        return `${baseUrl}/oauth/authorize?${params.toString()}`;
    }
    async createAuthorizationCode(userId, clientId, redirectUri, scopes, codeChallenge, codeChallengeMethod) {
        const code = crypto_1.default.randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
        const authCode = {
            code,
            clientId,
            userId,
            redirectUri,
            scopes,
            expiresAt,
            codeChallenge,
            codeChallengeMethod
        };
        this.authCodes.set(code, authCode);
        console.log(`🔑 [OAuth] Created authorization code for user ${userId}, client ${clientId}`);
        this.emit('authorization-code-created', { userId, clientId, scopes });
        return code;
    }
    async exchangeCodeForToken(code, clientId, clientSecret, redirectUri, codeVerifier) {
        const authCode = this.authCodes.get(code);
        if (!authCode) {
            throw new Error('Invalid or expired authorization code');
        }
        if (authCode.clientId !== clientId) {
            throw new Error('Client ID mismatch');
        }
        if (authCode.redirectUri !== redirectUri) {
            throw new Error('Redirect URI mismatch');
        }
        if (authCode.expiresAt < new Date()) {
            this.authCodes.delete(code);
            throw new Error('Authorization code expired');
        }
        // Validate client secret
        const client = this.clients.get(clientId);
        if (!client || client.secret !== clientSecret) {
            throw new Error('Invalid client credentials');
        }
        // Validate PKCE if code challenge was provided
        if (authCode.codeChallenge) {
            if (!codeVerifier) {
                throw new Error('Code verifier required for PKCE');
            }
            const challengeMethod = authCode.codeChallengeMethod || 'S256';
            let computedChallenge;
            if (challengeMethod === 'S256') {
                computedChallenge = crypto_1.default.createHash('sha256')
                    .update(codeVerifier)
                    .digest('base64url');
            }
            else if (challengeMethod === 'plain') {
                computedChallenge = codeVerifier;
            }
            else {
                throw new Error(`Unsupported code challenge method: ${challengeMethod}`);
            }
            if (computedChallenge !== authCode.codeChallenge) {
                throw new Error('Invalid code verifier');
            }
        }
        // Create access token
        const accessToken = crypto_1.default.randomBytes(32).toString('base64url');
        const refreshToken = crypto_1.default.randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + 3600 * 1000); // 1 hour
        const token = {
            accessToken,
            refreshToken,
            expiresAt,
            scopes: authCode.scopes,
            userId: authCode.userId,
            clientId
        };
        this.tokens.set(accessToken, token);
        this.authCodes.delete(code);
        console.log(`🔑 [OAuth] Issued access token for user ${authCode.userId}, client ${clientId}`);
        this.emit('token-issued', { userId: authCode.userId, clientId, scopes: authCode.scopes });
        return token;
    }
    async validateToken(accessToken) {
        const token = this.tokens.get(accessToken);
        if (!token) {
            return null;
        }
        if (token.expiresAt < new Date()) {
            this.tokens.delete(accessToken);
            this.emit('token-expired', { userId: token.userId, clientId: token.clientId });
            return null;
        }
        return token;
    }
    async refreshToken(refreshToken) {
        // Find token by refresh token
        const existingToken = Array.from(this.tokens.values())
            .find(token => token.refreshToken === refreshToken);
        if (!existingToken) {
            throw new Error('Invalid refresh token');
        }
        // Remove old token
        const oldAccessToken = Array.from(this.tokens.entries())
            .find(([, token]) => token.refreshToken === refreshToken)?.[0];
        if (oldAccessToken) {
            this.tokens.delete(oldAccessToken);
        }
        // Create new token
        const accessToken = crypto_1.default.randomBytes(32).toString('base64url');
        const newRefreshToken = crypto_1.default.randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + 3600 * 1000); // 1 hour
        const newToken = {
            accessToken,
            refreshToken: newRefreshToken,
            expiresAt,
            scopes: existingToken.scopes,
            userId: existingToken.userId,
            clientId: existingToken.clientId
        };
        this.tokens.set(accessToken, newToken);
        console.log(`🔑 [OAuth] Refreshed token for user ${newToken.userId}, client ${newToken.clientId}`);
        this.emit('token-refreshed', { userId: newToken.userId, clientId: newToken.clientId });
        return newToken;
    }
    async revokeToken(accessToken) {
        const token = this.tokens.get(accessToken);
        if (!token) {
            return false;
        }
        this.tokens.delete(accessToken);
        console.log(`🔑 [OAuth] Revoked token for user ${token.userId}, client ${token.clientId}`);
        this.emit('token-revoked', { userId: token.userId, clientId: token.clientId });
        return true;
    }
    async revokeAllTokensForUser(userId) {
        let revokedCount = 0;
        for (const [accessToken, token] of this.tokens.entries()) {
            if (token.userId === userId) {
                this.tokens.delete(accessToken);
                revokedCount++;
            }
        }
        if (revokedCount > 0) {
            console.log(`🔑 [OAuth] Revoked ${revokedCount} tokens for user ${userId}`);
            this.emit('all-tokens-revoked', { userId, count: revokedCount });
        }
        return revokedCount;
    }
    getTokensForUser(userId) {
        return Array.from(this.tokens.values())
            .filter(token => token.userId === userId);
    }
    getClients() {
        return Array.from(this.clients.values());
    }
    getClient(clientId) {
        return this.clients.get(clientId);
    }
    cleanupExpired() {
        let expiredTokens = 0;
        let expiredCodes = 0;
        const now = new Date();
        // Clean up expired tokens
        for (const [accessToken, token] of this.tokens.entries()) {
            if (token.expiresAt < now) {
                this.tokens.delete(accessToken);
                expiredTokens++;
            }
        }
        // Clean up expired authorization codes
        for (const [code, authCode] of this.authCodes.entries()) {
            if (authCode.expiresAt < now) {
                this.authCodes.delete(code);
                expiredCodes++;
            }
        }
        if (expiredTokens > 0 || expiredCodes > 0) {
            console.log(`🧹 [OAuth] Cleaned up ${expiredTokens} expired tokens and ${expiredCodes} expired codes`);
        }
    }
    // Statistics and monitoring
    getStats() {
        return {
            activeTokens: this.tokens.size,
            pendingCodes: this.authCodes.size,
            registeredClients: this.clients.size,
            tokensByClient: this.getTokensByClient(),
            tokensByUser: this.getTokensByUser()
        };
    }
    getTokensByClient() {
        const counts = {};
        for (const token of this.tokens.values()) {
            counts[token.clientId] = (counts[token.clientId] || 0) + 1;
        }
        return counts;
    }
    getTokensByUser() {
        const counts = {};
        for (const token of this.tokens.values()) {
            counts[token.userId] = (counts[token.userId] || 0) + 1;
        }
        return counts;
    }
}
exports.OAuthProxyService = OAuthProxyService;
