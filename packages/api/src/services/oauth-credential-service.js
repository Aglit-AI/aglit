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
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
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
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OAuthCredentialService = void 0;
const crypto = __importStar(require("crypto"));
const tsyringe_1 = require("tsyringe");
const storage_manager_1 = require("./storage-manager");
let OAuthCredentialService = class OAuthCredentialService {
    constructor(storageManager) {
        this.storageManager = storageManager;
        this.credentials = new Map();
        this.baseUrl = process.env.OAUTH_BASE_URL || 'https://localhost:8081';
        this.loadCredentials();
    }
    /**
     * Generate OAuth credentials for an agent
     */
    generateCredentials(agentId) {
        const randomId = crypto.randomBytes(4).toString('hex');
        const clientId = `agent-${agentId}-${randomId}`;
        const clientSecret = crypto.randomBytes(32).toString('hex');
        const credentials = {
            clientId,
            clientSecret,
            authorizationUrl: `${this.baseUrl}/external/${agentId}/oauth/authorize`,
            tokenUrl: `${this.baseUrl}/external/${agentId}/oauth/token`,
            generatedAt: new Date()
        };
        // Store credentials
        const existing = this.credentials.get(agentId) || {
            agentId,
            remoteAccess: {
                enabled: false,
                allowedUsers: []
            }
        };
        existing.remoteAccess.oauthCredentials = credentials;
        this.credentials.set(agentId, existing);
        this.saveCredentials();
        console.log(`🔐 [OAUTH-CREDS] Generated credentials for agent ${agentId}`);
        return credentials;
    }
    /**
     * Enable remote access for an agent (generates credentials if not exist)
     */
    enableRemoteAccess(agentId) {
        let config = this.credentials.get(agentId);
        if (!config) {
            config = {
                agentId,
                remoteAccess: {
                    enabled: true,
                    allowedUsers: []
                }
            };
        }
        config.remoteAccess.enabled = true;
        // Generate credentials if they don't exist
        if (!config.remoteAccess.oauthCredentials) {
            config.remoteAccess.oauthCredentials = this.generateCredentials(agentId);
        }
        this.credentials.set(agentId, config);
        this.saveCredentials();
        console.log(`✅ [OAUTH-CREDS] Enabled remote access for agent ${agentId}`);
        return config.remoteAccess.oauthCredentials;
    }
    /**
     * Disable remote access for an agent
     */
    disableRemoteAccess(agentId) {
        const config = this.credentials.get(agentId);
        if (config) {
            config.remoteAccess.enabled = false;
            this.credentials.set(agentId, config);
            this.saveCredentials();
            console.log(`🔒 [OAUTH-CREDS] Disabled remote access for agent ${agentId}`);
        }
    }
    /**
     * Regenerate OAuth credentials for an agent
     */
    regenerateCredentials(agentId) {
        const config = this.credentials.get(agentId);
        if (!config || !config.remoteAccess.enabled) {
            throw new Error(`Remote access not enabled for agent ${agentId}`);
        }
        // Generate new credentials
        const newCredentials = this.generateCredentials(agentId);
        console.log(`🔄 [OAUTH-CREDS] Regenerated credentials for agent ${agentId}`);
        return newCredentials;
    }
    /**
     * Get OAuth credentials for an agent
     */
    getCredentials(agentId) {
        const config = this.credentials.get(agentId);
        return config?.remoteAccess.oauthCredentials || null;
    }
    /**
     * Validate OAuth client credentials
     */
    validateClientCredentials(agentId, clientId, clientSecret) {
        const config = this.credentials.get(agentId);
        if (!config || !config.remoteAccess.enabled || !config.remoteAccess.oauthCredentials) {
            return false;
        }
        const creds = config.remoteAccess.oauthCredentials;
        return creds.clientId === clientId && creds.clientSecret === clientSecret;
    }
    /**
     * Get remote access configuration for an agent
     */
    getRemoteAccessConfig(agentId) {
        const config = this.credentials.get(agentId);
        return config?.remoteAccess || {
            enabled: false,
            allowedUsers: []
        };
    }
    /**
     * Add allowed user to an agent
     */
    addAllowedUser(agentId, email, description) {
        let config = this.credentials.get(agentId);
        if (!config) {
            config = {
                agentId,
                remoteAccess: {
                    enabled: false,
                    allowedUsers: []
                }
            };
        }
        // Check if user already exists
        const existingIndex = config.remoteAccess.allowedUsers.findIndex(user => user.email === email);
        if (existingIndex >= 0) {
            // Update existing user
            config.remoteAccess.allowedUsers[existingIndex] = {
                email,
                description,
                addedAt: new Date()
            };
        }
        else {
            // Add new user
            config.remoteAccess.allowedUsers.push({
                email,
                description,
                addedAt: new Date()
            });
        }
        this.credentials.set(agentId, config);
        this.saveCredentials();
        console.log(`👤 [OAUTH-CREDS] Added allowed user ${email} to agent ${agentId}`);
    }
    /**
     * Remove allowed user from an agent
     */
    removeAllowedUser(agentId, email) {
        const config = this.credentials.get(agentId);
        if (config) {
            config.remoteAccess.allowedUsers = config.remoteAccess.allowedUsers.filter(user => user.email !== email);
            this.credentials.set(agentId, config);
            this.saveCredentials();
            console.log(`🗑️ [OAUTH-CREDS] Removed allowed user ${email} from agent ${agentId}`);
        }
    }
    /**
     * Check if user is allowed to access an agent
     */
    isUserAllowed(agentId, email) {
        const config = this.credentials.get(agentId);
        if (!config || !config.remoteAccess.enabled) {
            return false;
        }
        return config.remoteAccess.allowedUsers.some(user => user.email === email);
    }
    /**
     * Update last used timestamp for credentials
     */
    updateLastUsed(agentId) {
        const config = this.credentials.get(agentId);
        if (config?.remoteAccess.oauthCredentials) {
            config.remoteAccess.oauthCredentials.lastUsed = new Date();
            this.credentials.set(agentId, config);
            this.saveCredentials();
        }
    }
    /**
     * Get all agents with remote access configuration
     */
    getAllAgentsConfig() {
        return Array.from(this.credentials.values());
    }
    /**
     * Load credentials from storage
     */
    loadCredentials() {
        try {
            const authDir = this.storageManager.getPath('auth');
            const credentialsPath = require('path').join(authDir, 'oauth-credentials.json');
            const fs = require('fs');
            if (fs.existsSync(credentialsPath)) {
                const data = fs.readFileSync(credentialsPath, 'utf8');
                const saved = JSON.parse(data);
                // Convert dates back from strings
                for (const [agentId, config] of Object.entries(saved)) {
                    const agentConfig = config;
                    if (agentConfig.remoteAccess.oauthCredentials) {
                        agentConfig.remoteAccess.oauthCredentials.generatedAt = new Date(agentConfig.remoteAccess.oauthCredentials.generatedAt);
                        if (agentConfig.remoteAccess.oauthCredentials.lastUsed) {
                            agentConfig.remoteAccess.oauthCredentials.lastUsed = new Date(agentConfig.remoteAccess.oauthCredentials.lastUsed);
                        }
                    }
                    agentConfig.remoteAccess.allowedUsers.forEach(user => {
                        user.addedAt = new Date(user.addedAt);
                    });
                    this.credentials.set(agentId, agentConfig);
                }
                console.log(`✅ [OAUTH-CREDS] Loaded ${this.credentials.size} agent OAuth configurations`);
            }
        }
        catch (error) {
            console.error('❌ [OAUTH-CREDS] Failed to load credentials:', error);
        }
    }
    /**
     * Save credentials to storage
     */
    saveCredentials() {
        try {
            const authDir = this.storageManager.getPath('auth');
            const credentialsPath = require('path').join(authDir, 'oauth-credentials.json');
            const fs = require('fs');
            // Ensure auth directory exists
            if (!fs.existsSync(authDir)) {
                fs.mkdirSync(authDir, { recursive: true });
            }
            const data = Object.fromEntries(this.credentials.entries());
            fs.writeFileSync(credentialsPath, JSON.stringify(data, null, 2));
        }
        catch (error) {
            console.error('❌ [OAUTH-CREDS] Failed to save credentials:', error);
        }
    }
    /**
     * Set base URL for OAuth endpoints (for testing or domain changes)
     */
    setBaseUrl(baseUrl) {
        this.baseUrl = baseUrl;
        // Update all existing credentials with new URLs
        for (const [agentId, config] of this.credentials.entries()) {
            if (config.remoteAccess.oauthCredentials) {
                config.remoteAccess.oauthCredentials.authorizationUrl = `${baseUrl}/external/${agentId}/oauth/authorize`;
                config.remoteAccess.oauthCredentials.tokenUrl = `${baseUrl}/external/${agentId}/oauth/token`;
            }
        }
        this.saveCredentials();
        console.log(`🔧 [OAUTH-CREDS] Updated base URL to ${baseUrl}`);
    }
};
exports.OAuthCredentialService = OAuthCredentialService;
exports.OAuthCredentialService = OAuthCredentialService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [storage_manager_1.StorageManager])
], OAuthCredentialService);
