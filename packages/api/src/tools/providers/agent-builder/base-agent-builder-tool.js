"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaseAgentBuilderTool = void 0;
const base_tool_interface_1 = require("../../base-tool.interface");
/**
 * Base class that provides common functionality for agent builder tools
 * Tools can extend this instead of implementing AgentBuilderTool directly
 */
class BaseAgentBuilderTool extends base_tool_interface_1.BaseToolImplementation {
    // Category is always 'agent-builder' for agent builder tools
    get category() {
        return 'agent-builder';
    }
    /**
     * Initialize dependencies for this tool
     */
    setDependencies(toolRegistry, agentManagementService, userToolsService) {
        this.toolRegistry = toolRegistry;
        this.agentManagementService = agentManagementService;
        this.userToolsService = userToolsService;
    }
    /**
     * Helper method to convert string to PascalCase
     */
    toPascalCase(str) {
        return str.replace(/(?:^|_)([a-z])/g, (_, char) => char.toUpperCase()).replace(/_/g, '');
    }
    /**
     * Helper method to validate tool registry is available
     */
    ensureToolRegistry() {
        if (!this.toolRegistry) {
            throw new Error('Tool registry not available');
        }
    }
    /**
     * Helper method to validate agent management service is available
     */
    ensureAgentManagementService() {
        if (!this.agentManagementService) {
            throw new Error('Agent management service not available');
        }
    }
}
exports.BaseAgentBuilderTool = BaseAgentBuilderTool;
