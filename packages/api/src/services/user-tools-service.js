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
exports.UserToolsService = void 0;
const fs = __importStar(require("fs"));
const tsyringe_1 = require("tsyringe");
const oauth_manager_1 = require("../tools/auth/oauth-manager");
const tool_registry_1 = require("../tools/tool-registry");
const storage_manager_1 = require("./storage-manager");
let UserToolsService = class UserToolsService {
    constructor(oauthManager, toolRegistry, storageManager) {
        this.oauthManager = oauthManager;
        this.toolRegistry = toolRegistry;
        this.storageManager = storageManager;
        // Initialize custom tools storage path using StorageManager
        this.customToolsFilePath = this.storageManager.getCustomToolsPath();
        // Initialize storage file if it doesn't exist
        if (!fs.existsSync(this.customToolsFilePath)) {
            this.saveCustomToolsStorage({});
        }
    }
    async getUserTools(userId) {
        const allTools = this.toolRegistry.getAllTools();
        const availableTools = [];
        const unavailableTools = [];
        for (const tool of allTools) {
            // Create a serializable version of the tool (remove functions and non-serializable objects)
            const serializableTool = {
                id: tool.id,
                name: tool.name,
                description: tool.description,
                category: tool.category,
                inputSchema: tool.inputSchema,
                outputSchema: tool.outputSchema,
                providerId: tool.providerId,
                requiresAuth: tool.requiresAuth,
                // Explicitly exclude functions and other non-serializable properties
            };
            if (tool.requiresAuth) {
                const connection = this.oauthManager.getConnection(userId, tool.providerId || '');
                if (connection) {
                    availableTools.push(serializableTool);
                }
                else {
                    unavailableTools.push({ ...serializableTool, reason: 'Authentication required' });
                }
            }
            else {
                availableTools.push(serializableTool);
            }
        }
        return {
            tools: availableTools, // Changed to match expected format
            unavailableTools,
            total: allTools.length,
            available: availableTools.length,
            unavailable: unavailableTools.length,
        };
    }
    async getAvailableTools(req, res) {
        try {
            const { userId } = req.params;
            const availableTools = [];
            const unavailableTools = [];
            const allTools = this.toolRegistry.getAllTools();
            for (const tool of allTools) {
                if (tool.requiresAuth) {
                    const connection = this.oauthManager.getConnection(userId, tool.providerId || '');
                    if (connection) {
                        availableTools.push(tool);
                    }
                    else {
                        unavailableTools.push({ ...tool, reason: 'Authentication required' });
                    }
                }
                else {
                    availableTools.push(tool);
                }
            }
            res.json({ availableTools, unavailableTools });
        }
        catch (error) {
            console.error('List available tools error:', error);
            res.status(500).json({ error: 'Failed to list available tools' });
        }
    }
    // Custom tool management methods
    loadCustomToolsStorage() {
        try {
            const data = fs.readFileSync(this.customToolsFilePath, 'utf8');
            return JSON.parse(data);
        }
        catch (error) {
            console.error('Failed to load custom tools storage:', error);
            return {};
        }
    }
    saveCustomToolsStorage(storage) {
        try {
            fs.writeFileSync(this.customToolsFilePath, JSON.stringify(storage, null, 2), 'utf8');
        }
        catch (error) {
            console.error('Failed to save custom tools storage:', error);
            throw new Error('Failed to save custom tools');
        }
    }
    async saveCustomTool(userId, createToolResult) {
        const storage = this.loadCustomToolsStorage();
        if (!storage[userId]) {
            storage[userId] = {};
        }
        // Generate unique tool ID
        const toolId = `custom_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        // Extract metadata from create_tool result
        const metadata = createToolResult.metadata || {};
        const customTool = {
            id: toolId,
            name: metadata.name || 'Unnamed Tool',
            description: metadata.description || 'Custom tool created via MCP',
            type: metadata.type || 'script',
            category: metadata.category || 'custom',
            toolCode: createToolResult.toolCode || '',
            integrationInstructions: createToolResult.integrationInstructions || '',
            testCases: createToolResult.testCases || [],
            metadata: {
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                maxTimeout: metadata.maxTimeout,
                language: metadata.language,
                replayMode: metadata.replayMode,
                ...metadata
            },
            inputSchema: metadata.inputSchema,
            outputSchema: metadata.outputSchema
        };
        storage[userId][toolId] = customTool;
        this.saveCustomToolsStorage(storage);
        console.log(`💾 [USER-TOOLS] Saved custom tool: ${customTool.name} (${toolId})`);
        return customTool;
    }
    async getCustomTools(userId) {
        const storage = this.loadCustomToolsStorage();
        const userTools = storage[userId] || {};
        return Object.values(userTools).sort((a, b) => new Date(b.metadata.createdAt).getTime() - new Date(a.metadata.createdAt).getTime());
    }
    async getCustomTool(userId, toolId) {
        const storage = this.loadCustomToolsStorage();
        return storage[userId]?.[toolId] || null;
    }
    async deleteCustomTool(userId, toolId) {
        const storage = this.loadCustomToolsStorage();
        if (!storage[userId]?.[toolId]) {
            return false;
        }
        const toolName = storage[userId][toolId].name;
        delete storage[userId][toolId];
        // Clean up empty user entries
        if (Object.keys(storage[userId]).length === 0) {
            delete storage[userId];
        }
        this.saveCustomToolsStorage(storage);
        console.log(`🗑️ [USER-TOOLS] Deleted custom tool: ${toolName} (${toolId})`);
        return true;
    }
    async testCustomTool(userId, toolId, testParams = {}) {
        const tool = await this.getCustomTool(userId, toolId);
        if (!tool) {
            throw new Error(`Custom tool not found: ${toolId}`);
        }
        // TODO: Implement actual tool execution based on type
        // For now, return a mock success response
        console.log(`🧪 [USER-TOOLS] Testing custom tool: ${tool.name} (${toolId})`);
        return {
            success: true,
            result: `Test execution of ${tool.name} completed successfully`,
            testParams,
            executedAt: new Date().toISOString(),
            toolType: tool.type,
            executionTime: Math.floor(Math.random() * 1000) + 100 // Mock execution time
        };
    }
};
exports.UserToolsService = UserToolsService;
exports.UserToolsService = UserToolsService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('OAuthManager')),
    __param(1, (0, tsyringe_1.inject)('ToolRegistry')),
    __param(2, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [oauth_manager_1.OAuthManager,
        tool_registry_1.ToolRegistry,
        storage_manager_1.StorageManager])
], UserToolsService);
