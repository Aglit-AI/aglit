"use strict";
/**
 * Setup Manager Service
 * Central coordination service for standardized tool provider setup
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SetupManager = void 0;
const tsyringe_1 = require("tsyringe");
const tool_registry_1 = require("../tools/tool-registry");
let SetupManager = class SetupManager {
    constructor(toolRegistry) {
        this.toolRegistry = toolRegistry;
        console.log('🔧 [SETUP-MANAGER] Initialized with tool registry');
    }
    /**
     * Get setup status for all providers
     */
    async getAllProviderSetupStatus(context) {
        const providers = this.toolRegistry.getProviders();
        const providerInfos = [];
        let configuredCount = 0;
        let authenticatedCount = 0;
        let failedCount = 0;
        for (const provider of providers) {
            try {
                // Check if provider implements setup methods
                if (!provider.getSetupConfig || !provider.checkSetupStatus) {
                    // Provider doesn't need setup - mark as always ready
                    providerInfos.push({
                        providerId: provider.name,
                        providerName: provider.name,
                        setupConfig: undefined, // No setup needed
                        status: {
                            isConfigured: true,
                            isAuthenticated: true,
                            lastChecked: new Date(),
                            details: {
                                status: `${provider.name} tools are always available (no setup required)`
                            }
                        }
                    });
                    configuredCount++;
                    authenticatedCount++;
                    continue;
                }
                const setupConfig = provider.getSetupConfig();
                if (!setupConfig) {
                    // Provider explicitly returns no setup config
                    providerInfos.push({
                        providerId: provider.name,
                        providerName: provider.name,
                        setupConfig: undefined,
                        status: {
                            isConfigured: true,
                            isAuthenticated: true,
                            lastChecked: new Date(),
                            details: {
                                status: `${provider.name} requires no setup`
                            }
                        }
                    });
                    configuredCount++;
                    authenticatedCount++;
                    continue;
                }
                const status = await provider.checkSetupStatus(context);
                providerInfos.push({
                    providerId: provider.name,
                    providerName: provider.name,
                    setupConfig,
                    status
                });
                if (status.isConfigured)
                    configuredCount++;
                if (status.isAuthenticated)
                    authenticatedCount++;
                if (status.errors && status.errors.length > 0)
                    failedCount++;
            }
            catch (error) {
                console.warn(`Failed to get setup status for provider ${provider.name}:`, error);
                failedCount++;
                // Add a failed status entry
                providerInfos.push({
                    providerId: provider.name,
                    providerName: provider.name,
                    setupConfig: undefined,
                    status: {
                        isConfigured: false,
                        isAuthenticated: false,
                        lastChecked: new Date(),
                        errors: [error instanceof Error ? error.message : 'Unknown error']
                    }
                });
            }
        }
        return {
            totalProviders: providers.length,
            configuredProviders: configuredCount,
            authenticatedProviders: authenticatedCount,
            failedProviders: failedCount,
            lastChecked: new Date(),
            providers: providerInfos
        };
    }
    /**
     * Get setup status for a specific provider
     */
    async getProviderSetupStatus(providerId, context) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return null;
        }
        try {
            // Check if provider implements setup methods
            if (!provider.getSetupConfig || !provider.checkSetupStatus) {
                return {
                    providerId: provider.name,
                    providerName: provider.name,
                    setupConfig: undefined,
                    status: {
                        isConfigured: true,
                        isAuthenticated: true,
                        lastChecked: new Date(),
                        details: {
                            status: `${provider.name} tools are always available (no setup required)`
                        }
                    }
                };
            }
            const setupConfig = provider.getSetupConfig();
            if (!setupConfig) {
                return {
                    providerId: provider.name,
                    providerName: provider.name,
                    setupConfig: undefined,
                    status: {
                        isConfigured: true,
                        isAuthenticated: true,
                        lastChecked: new Date(),
                        details: {
                            status: `${provider.name} requires no setup`
                        }
                    }
                };
            }
            const status = await provider.checkSetupStatus(context);
            return {
                providerId: provider.name,
                providerName: provider.name,
                setupConfig,
                status
            };
        }
        catch (error) {
            console.error(`Failed to get setup status for provider ${providerId}:`, error);
            return {
                providerId,
                providerName: providerId,
                setupConfig: undefined,
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [error instanceof Error ? error.message : 'Unknown error']
                }
            };
        }
    }
    /**
     * Initiate setup for a specific provider
     */
    async initiateProviderSetup(providerId, params, context) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return {
                success: false,
                message: `Provider '${providerId}' not found`,
                errors: [`Unknown provider: ${providerId}`],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [`Provider ${providerId} not found`]
                }
            };
        }
        // Check if provider doesn't need setup
        if (!provider.initiateSetup) {
            return {
                success: true,
                message: `${providerId} doesn't require setup - tools are always available`,
                status: {
                    isConfigured: true,
                    isAuthenticated: true,
                    lastChecked: new Date(),
                    details: {
                        status: `${providerId} tools are always ready`
                    }
                }
            };
        }
        try {
            console.log(`🚀 [SETUP-MANAGER] Initiating setup for provider: ${providerId}`);
            return await provider.initiateSetup(params, context);
        }
        catch (error) {
            console.error(`❌ [SETUP-MANAGER] Failed to initiate setup for ${providerId}:`, error);
            return {
                success: false,
                message: `Failed to initiate setup for ${providerId}`,
                errors: [error instanceof Error ? error.message : 'Unknown error'],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [error instanceof Error ? error.message : 'Setup initiation failed']
                }
            };
        }
    }
    /**
     * Complete setup for a specific provider
     */
    async completeProviderSetup(providerId, params, context) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return {
                success: false,
                message: `Provider '${providerId}' not found`,
                errors: [`Unknown provider: ${providerId}`],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [`Provider ${providerId} not found`]
                }
            };
        }
        // Check if provider doesn't need setup
        if (!provider.completeSetup) {
            return {
                success: true,
                message: `${providerId} doesn't require setup completion - tools are always available`,
                status: {
                    isConfigured: true,
                    isAuthenticated: true,
                    lastChecked: new Date(),
                    details: {
                        status: `${providerId} tools are always ready`
                    }
                }
            };
        }
        try {
            console.log(`✅ [SETUP-MANAGER] Completing setup for provider: ${providerId}`);
            return await provider.completeSetup(params, context);
        }
        catch (error) {
            console.error(`❌ [SETUP-MANAGER] Failed to complete setup for ${providerId}:`, error);
            return {
                success: false,
                message: `Failed to complete setup for ${providerId}`,
                errors: [error instanceof Error ? error.message : 'Unknown error'],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [error instanceof Error ? error.message : 'Setup completion failed']
                }
            };
        }
    }
    /**
     * Reset setup for a specific provider
     */
    async resetProviderSetup(providerId, context) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return {
                success: false,
                message: `Provider '${providerId}' not found`,
                errors: [`Unknown provider: ${providerId}`],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [`Provider ${providerId} not found`]
                }
            };
        }
        // Check if provider doesn't need setup
        if (!provider.resetSetup) {
            return {
                success: true,
                message: `${providerId} doesn't require setup reset - tools are always available`,
                status: {
                    isConfigured: true,
                    isAuthenticated: true,
                    lastChecked: new Date(),
                    details: {
                        status: `${providerId} tools are always ready`
                    }
                }
            };
        }
        try {
            console.log(`🔄 [SETUP-MANAGER] Resetting setup for provider: ${providerId}`);
            return await provider.resetSetup(context);
        }
        catch (error) {
            console.error(`❌ [SETUP-MANAGER] Failed to reset setup for ${providerId}:`, error);
            return {
                success: false,
                message: `Failed to reset setup for ${providerId}`,
                errors: [error instanceof Error ? error.message : 'Unknown error'],
                status: {
                    isConfigured: false,
                    isAuthenticated: false,
                    lastChecked: new Date(),
                    errors: [error instanceof Error ? error.message : 'Setup reset failed']
                }
            };
        }
    }
    /**
     * Generate a setup wizard flow for a provider
     */
    async getSetupWizardFlow(providerId) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return [{
                    id: 'error',
                    title: 'Provider Not Found',
                    description: `Provider '${providerId}' not found`,
                    type: 'information'
                }];
        }
        try {
            // Check if provider has setup methods
            if (!provider.getSetupConfig) {
                return [{
                        id: 'no-setup',
                        title: 'No Setup Required',
                        description: `${providerId} tools are always available and require no setup`,
                        type: 'information'
                    }];
            }
            const setupConfig = provider.getSetupConfig();
            if (!setupConfig) {
                return [{
                        id: 'no-setup',
                        title: 'No Setup Required',
                        description: `${providerId} tools are ready to use immediately`,
                        type: 'information'
                    }];
            }
            const steps = [];
            // Add initial information step
            steps.push({
                id: 'intro',
                title: `Setup ${setupConfig.name}`,
                description: setupConfig.description,
                type: 'information'
            });
            // Add setup-type specific steps
            switch (setupConfig.type) {
                case 'oauth':
                    steps.push({
                        id: 'oauth-credentials',
                        title: 'OAuth Credentials',
                        description: 'Configure OAuth client credentials',
                        type: 'input',
                        inputType: 'text',
                        required: true
                    }, {
                        id: 'oauth-authorize',
                        title: 'Authorization',
                        description: 'Authorize the application with your account',
                        type: 'action',
                        actionCommand: 'Open authorization URL'
                    });
                    break;
                case 'cli':
                    const cliConfig = setupConfig;
                    steps.push({
                        id: 'cli-install',
                        title: `Install ${cliConfig.cliName}`,
                        description: `Install the ${cliConfig.cliName} CLI tool`,
                        type: 'information'
                    }, {
                        id: 'cli-auth',
                        title: 'Authentication',
                        description: 'Authenticate with the CLI',
                        type: 'action',
                        actionCommand: cliConfig.authCommands[0]
                    });
                    break;
                case 'apikey':
                    const apikeyConfig = setupConfig;
                    steps.push({
                        id: 'apikey-obtain',
                        title: 'Obtain API Key',
                        description: `Get your API key from ${apikeyConfig.obtainUrl}`,
                        type: 'information'
                    }, {
                        id: 'apikey-input',
                        title: 'Enter API Key',
                        description: 'Enter your API key',
                        type: 'input',
                        inputType: 'password',
                        required: true,
                        validation: apikeyConfig.keyFormat ? {
                            pattern: apikeyConfig.keyFormat.source
                        } : undefined
                    });
                    break;
                case 'manual':
                    const manualConfig = setupConfig;
                    manualConfig.steps?.forEach((step, index) => {
                        steps.push({
                            id: `manual-${index}`,
                            title: step.title,
                            description: step.description,
                            type: 'information',
                            required: !step.optional
                        });
                    });
                    break;
            }
            // Add final verification step
            steps.push({
                id: 'verify',
                title: 'Verify Setup',
                description: 'Test the connection and verify everything is working',
                type: 'verification'
            });
            return steps;
        }
        catch (error) {
            console.error(`Failed to generate wizard flow for ${providerId}:`, error);
            return [{
                    id: 'error',
                    title: 'Setup Error',
                    description: `Failed to generate setup flow: ${error instanceof Error ? error.message : 'Unknown error'}`,
                    type: 'information'
                }];
        }
    }
    /**
     * Generate LLM-guided setup instructions for a provider
     */
    async generateGuidedInstructions(providerId, userContext) {
        const provider = this.findProvider(providerId);
        if (!provider) {
            return `Provider '${providerId}' not found. Please check the provider name and try again.`;
        }
        try {
            // Check if provider has setup methods
            if (!provider.getSetupConfig) {
                return `# ${providerId} Setup\n\n${providerId} tools are always available and require no setup. You can start using them immediately.`;
            }
            const setupConfig = provider.getSetupConfig();
            if (!setupConfig) {
                return `# ${providerId} Setup\n\n${providerId} tools are ready to use immediately - no setup required.`;
            }
            // Build comprehensive guided instructions
            let instructions = `# ${setupConfig.name} Setup Guide\n\n`;
            instructions += `${setupConfig.guide}\n\n`;
            // Add troubleshooting if available
            if (setupConfig.troubleshootingSteps && setupConfig.troubleshootingSteps.length > 0) {
                instructions += `## Troubleshooting\n\n`;
                instructions += `If you encounter issues, try these steps:\n\n`;
                setupConfig.troubleshootingSteps.forEach((step, index) => {
                    instructions += `${index + 1}. ${step}\n`;
                });
                instructions += '\n';
            }
            // Add context-specific information
            if (userContext) {
                instructions += `## Your Setup Context\n\n`;
                if (userContext.operatingSystem) {
                    instructions += `- Operating System: ${userContext.operatingSystem}\n`;
                }
                if (userContext.existingConnections) {
                    instructions += `- Existing Connections: ${Object.keys(userContext.existingConnections).length}\n`;
                }
                instructions += '\n';
            }
            instructions += `## Ready to Start?\n\n`;
            instructions += `Once you're ready, use the setup wizard or API to begin the ${setupConfig.type} setup process.`;
            return instructions;
        }
        catch (error) {
            console.error(`Failed to generate guided instructions for ${providerId}:`, error);
            return `Failed to generate setup instructions for ${providerId}. Please try again or contact support.`;
        }
    }
    /**
     * Validate a setup step for a provider
     */
    async validateSetupStep(providerId, stepId, userInput) {
        // This is a basic implementation - could be enhanced with provider-specific validation
        try {
            const provider = this.findProvider(providerId);
            if (!provider) {
                return {
                    valid: false,
                    feedback: `Provider '${providerId}' not found`
                };
            }
            // Basic validation based on step type
            if (stepId.includes('apikey') && typeof userInput === 'string') {
                if (userInput.length < 10) {
                    return {
                        valid: false,
                        feedback: 'API key appears to be too short. Please check and try again.',
                        suggestions: ['Verify you copied the complete API key', 'Check for extra spaces or characters']
                    };
                }
            }
            if (stepId.includes('oauth') && !userInput) {
                return {
                    valid: false,
                    feedback: 'OAuth authorization is required to proceed'
                };
            }
            return {
                valid: true,
                feedback: 'Input validated successfully'
            };
        }
        catch (error) {
            return {
                valid: false,
                feedback: `Validation failed: ${error instanceof Error ? error.message : 'Unknown error'}`
            };
        }
    }
    /**
     * Find a provider by ID
     */
    findProvider(providerId) {
        return this.toolRegistry.getProviders().find(p => p.name === providerId);
    }
    /**
     * Get list of all available providers with their setup types
     */
    getAvailableProviders() {
        return this.toolRegistry.getProviders().map(provider => {
            try {
                if (!provider.getSetupConfig) {
                    return {
                        id: provider.name,
                        name: provider.name,
                        type: 'none',
                        requiresAuth: provider.requiresAuth
                    };
                }
                const setupConfig = provider.getSetupConfig();
                return {
                    id: provider.name,
                    name: provider.name,
                    type: setupConfig?.type || 'none',
                    requiresAuth: provider.requiresAuth
                };
            }
            catch (error) {
                return {
                    id: provider.name,
                    name: provider.name,
                    type: 'unknown',
                    requiresAuth: provider.requiresAuth
                };
            }
        });
    }
};
exports.SetupManager = SetupManager;
exports.SetupManager = SetupManager = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('ToolRegistry')),
    __metadata("design:paramtypes", [tool_registry_1.ToolRegistry])
], SetupManager);
