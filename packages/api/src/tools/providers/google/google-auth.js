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
exports.GoogleAuthProvider = void 0;
const googleapis_1 = require("googleapis");
// Dynamic import for node-fetch (ES module)
async function getFetch() {
    const fetch = (await Promise.resolve().then(() => __importStar(require('node-fetch')))).default;
    return fetch;
}
class GoogleAuthProvider {
    constructor(clientId, clientSecret, redirectUri) {
        this.id = 'google';
        this.name = 'Google';
        this.config = {
            clientId,
            clientSecret,
            redirectUri,
            scopes: [
                'https://www.googleapis.com/auth/userinfo.profile',
                'https://www.googleapis.com/auth/userinfo.email',
                'https://www.googleapis.com/auth/gmail.readonly',
                'https://www.googleapis.com/auth/gmail.send',
                'https://www.googleapis.com/auth/gmail.modify',
                'https://www.googleapis.com/auth/calendar.readonly',
                'https://www.googleapis.com/auth/calendar.events',
                'https://www.googleapis.com/auth/drive.readonly',
                'https://www.googleapis.com/auth/drive.file',
                'https://www.googleapis.com/auth/contacts.readonly',
                'https://www.googleapis.com/auth/contacts.other.readonly',
                'https://www.googleapis.com/auth/directory.readonly',
            ],
            authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            tokenUrl: 'https://oauth2.googleapis.com/token',
        };
        this.oauth2Client = new googleapis_1.google.auth.OAuth2(clientId, clientSecret, redirectUri);
    }
    getAuthUrl(state) {
        const scopes = this.config.scopes.join(' ');
        const params = new URLSearchParams({
            client_id: this.config.clientId,
            redirect_uri: this.config.redirectUri,
            response_type: 'code',
            scope: scopes,
            state,
            access_type: 'offline',
            prompt: 'consent',
            include_granted_scopes: 'true',
        });
        return `${this.config.authUrl}?${params.toString()}`;
    }
    async exchangeCodeForToken(code) {
        try {
            const { tokens } = await this.oauth2Client.getToken(code);
            return {
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date).getTime() : undefined,
                scopes: tokens.scope?.split(' ') || [],
            };
        }
        catch (error) {
            throw new Error(`Failed to exchange code for token: ${error}`);
        }
    }
    async refreshToken(refreshToken) {
        try {
            this.oauth2Client.setCredentials({
                refresh_token: refreshToken,
            });
            const { credentials } = await this.oauth2Client.refreshAccessToken();
            return {
                accessToken: credentials.access_token,
                refreshToken: credentials.refresh_token || refreshToken,
                expiresAt: credentials.expiry_date
                    ? new Date(credentials.expiry_date).getTime()
                    : undefined,
                scopes: credentials.scope?.split(' ') || [],
            };
        }
        catch (error) {
            throw new Error(`Failed to refresh token: ${error}`);
        }
    }
    async revokeToken(refreshToken) {
        try {
            const fetch = await getFetch();
            const response = await fetch(`https://oauth2.googleapis.com/revoke?token=${refreshToken}`, {
                method: 'POST',
            });
            return response.ok;
        }
        catch (error) {
            console.error('Failed to revoke token:', error);
            return false;
        }
    }
}
exports.GoogleAuthProvider = GoogleAuthProvider;
