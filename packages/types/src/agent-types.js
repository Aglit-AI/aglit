"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentConfigHelpers = void 0;
// Helper functions for managing the consolidated structure
exports.AgentConfigHelpers = {
    /**
     * Gets tool context (custom description) with fallback to default
     */
    getToolContext(agentConfig, toolId, defaultContext) {
        const customDescription = agentConfig.agentSpecificToolContext[toolId]?.customDescription;
        return customDescription || defaultContext || `Use the ${toolId} tool`;
    },
    /**
     * Gets auto-execute setting
     */
    getAutoExecute(agentConfig, toolId) {
        return agentConfig.agentSpecificToolContext[toolId]?.autoExecute ?? false;
    },
    /**
     * Gets security settings
     */
    getSecuritySettings(agentConfig, toolId) {
        return agentConfig.agentSpecificToolContext[toolId]?.securitySettings;
    },
    /**
     * Gets tool metadata
     */
    getToolMetadata(agentConfig, toolId) {
        return agentConfig.agentSpecificToolContext[toolId]?.toolMetadata;
    },
    /**
     * Updates tool context in the consolidated structure
     */
    updateToolContext(agentConfig, toolId, updates) {
        const currentContext = agentConfig.agentSpecificToolContext[toolId] || {};
        return {
            ...agentConfig,
            agentSpecificToolContext: {
                ...agentConfig.agentSpecificToolContext,
                [toolId]: {
                    ...currentContext,
                    ...updates,
                },
            },
        };
    },
};
