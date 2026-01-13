'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.AgentConfigHelpers = void 0;
// Helper functions for managing the consolidated structure
exports.AgentConfigHelpers = {
  /**
   * Gets tool context (custom description) with fallback to default
   */
  getToolContext(agentConfig, toolId, defaultContext) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const customDescription = context[toolId]?.customDescription;
    return customDescription || defaultContext || `Use the ${toolId} tool`;
  },
  /**
   * Gets auto-execute setting
   */
  getAutoExecute(agentConfig, toolId) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const setting = context[toolId]?.autoExecute;
    if (typeof setting === 'boolean') {
      return setting;
    }
    if (Array.isArray(setting)) {
      return setting.filter(value => typeof value === 'string');
    }
    return false;
  },
  /**
   * Gets security settings
   */
  getSecuritySettings(agentConfig, toolId) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.securitySettings;
  },
  /**
   * Gets tool metadata
   */
  getToolMetadata(agentConfig, toolId) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.toolMetadata;
  },
  /**
   * Gets fixed input values
   */
  getFixedInputs(agentConfig, toolId) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.fixedInputs;
  },
  /**
   * Updates tool context in the consolidated structure
   */
  updateToolContext(agentConfig, toolId, updates) {
    const context = agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const currentContext = context[toolId] || {};
    return {
      ...agentConfig,
      toolIdToAgentSpecificToolContext: {
        ...context,
        [toolId]: {
          ...currentContext,
          ...updates,
        },
      },
    };
  },
};
