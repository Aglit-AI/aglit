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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OAuthManager = void 0;
const storage_manager_1 = require("../../services/storage-manager");
const crypto_1 = __importDefault(require("crypto"));
const events_1 = require("events");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const tsyringe_1 = require("tsyringe");
let OAuthManager = class OAuthManager extends events_1.EventEmitter {
    constructor(storageManager) {
        super();
        this.storageManager = storageManager;
        this.authStates = new Map();
        this.userConnections = new Map();
        this.providers = new Map();
        // Use StorageManager for auth storage directory
        this.dataDir = this.storageManager.getAuthPath();
        // Load existing connections
        this.loadConnections();
        // Clean up expired auth states every 5 minutes
        setInterval(() => this.cleanupExpiredStates(), 5 * 60 * 1000);
    }
    registerProvider(provider) {
        this.providers.set(provider.id, provider);
        console.log(`Registered OAuth provider: ${provider.name}`);
    }
    getProvider(providerId) {
        return this.providers.get(providerId);
    }
    getAllProviders() {
        return Array.from(this.providers.values());
    }
    generateAuthUrl(providerId, userId, redirectUrl) {
        const provider = this.providers.get(providerId);
        if (!provider) {
            throw new Error(`Provider ${providerId} not found`);
        }
        const state = crypto_1.default.randomUUID();
        const authState = {
            state,
            providerId,
            userId,
            redirectUrl,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
        };
        this.authStates.set(state, authState);
        return provider.getAuthUrl(state);
    }
    async handleCallback(state, code, error) {
        if (error) {
            throw new Error(`OAuth error: ${error}`);
        }
        const authState = this.authStates.get(state);
        if (!authState) {
            throw new Error('Invalid or expired auth state');
        }
        if (authState.expiresAt < new Date()) {
            this.authStates.delete(state);
            throw new Error('Auth state expired');
        }
        const provider = this.providers.get(authState.providerId);
        if (!provider) {
            throw new Error(`Provider ${authState.providerId} not found`);
        }
        try {
            const tokens = await provider.exchangeCodeForToken(code);
            const connection = {
                id: crypto_1.default.randomUUID(),
                userId: authState.userId || 'anonymous',
                providerId: authState.providerId,
                providerName: provider.name,
                tokens,
                metadata: {},
                createdAt: new Date(),
                updatedAt: new Date()
            };
            // Store the connection
            const userConnections = this.userConnections.get(connection.userId) || [];
            // Remove existing connection for this provider
            const filteredConnections = userConnections.filter(c => c.providerId !== authState.providerId);
            filteredConnections.push(connection);
            this.userConnections.set(connection.userId, filteredConnections);
            // Persist to disk
            this.saveConnections();
            // Clean up auth state
            this.authStates.delete(state);
            this.emit('connection:created', connection);
            console.log(`Created connection for user ${connection.userId} with provider ${provider.name}`);
            return connection;
        }
        catch (error) {
            this.authStates.delete(state);
            throw new Error(`Failed to exchange code for token: ${error}`);
        }
    }
    getConnection(userId, providerId) {
        const userConnections = this.userConnections.get(userId);
        if (!userConnections)
            return undefined;
        return userConnections.find(c => c.providerId === providerId);
    }
    getConnections(userId) {
        return this.userConnections.get(userId) || [];
    }
    async revokeConnection(userId, providerId) {
        const userConnections = this.userConnections.get(userId);
        if (!userConnections)
            return false;
        const connection = userConnections.find(c => c.providerId === providerId);
        if (!connection)
            return false;
        try {
            const provider = this.providers.get(providerId);
            if (provider && provider.revokeToken && connection.tokens.refreshToken) {
                await provider.revokeToken(connection.tokens.refreshToken);
            }
            // Remove the connection
            const filteredConnections = userConnections.filter(c => c.providerId !== providerId);
            this.userConnections.set(userId, filteredConnections);
            // Persist to disk
            this.saveConnections();
            this.emit('connection:revoked', connection);
            console.log(`Revoked connection for user ${userId} with provider ${providerId}`);
            return true;
        }
        catch (error) {
            console.error(`Failed to revoke connection: ${error}`);
            return false;
        }
    }
    cleanupExpiredStates() {
        const now = new Date();
        for (const [state, authState] of this.authStates) {
            if (authState.expiresAt < now) {
                this.authStates.delete(state);
            }
        }
    }
    // Helper methods for the server
    async getAuthUrl(provider, userId) {
        return this.generateAuthUrl(provider, userId);
    }
    async handleCallbackForProvider(provider, code, state) {
        return this.handleCallback(state, code);
    }
    // Persistence methods
    getCredentialsFilePath() {
        return path.join(this.dataDir, 'credentials.json');
    }
    loadConnections() {
        try {
            const filePath = this.getCredentialsFilePath();
            if (fs.existsSync(filePath)) {
                const data = fs.readFileSync(filePath, 'utf8');
                const allConnections = JSON.parse(data);
                // Convert date strings back to Date objects and load into memory
                for (const [userId, connections] of Object.entries(allConnections)) {
                    connections.forEach(conn => {
                        conn.createdAt = new Date(conn.createdAt);
                        conn.updatedAt = new Date(conn.updatedAt);
                    });
                    this.userConnections.set(userId, connections);
                }
                const totalConnections = Object.values(allConnections).reduce((sum, conns) => sum + conns.length, 0);
                console.log(`Loaded ${totalConnections} OAuth connections from credentials.json`);
            }
        }
        catch (error) {
            console.error('Failed to load OAuth connections:', error);
        }
    }
    saveConnections() {
        try {
            const filePath = this.getCredentialsFilePath();
            // Convert Map to plain object for JSON serialization
            const allConnections = {};
            for (const [userId, connections] of this.userConnections.entries()) {
                allConnections[userId] = connections;
            }
            fs.writeFileSync(filePath, JSON.stringify(allConnections, null, 2));
            console.log('OAuth connections saved to credentials.json');
        }
        catch (error) {
            console.error('Failed to save OAuth connections:', error);
        }
    }
};
exports.OAuthManager = OAuthManager;
exports.OAuthManager = OAuthManager = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [storage_manager_1.StorageManager])
], OAuthManager);
