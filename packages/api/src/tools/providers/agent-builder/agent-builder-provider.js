"use strict";
/**
 * Agent Builder Tools Provider - Modular Architecture
 * Provides specialized tools for agent builders to discover, analyze, and create tools and agents
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentBuilderProvider = void 0;
// Import individual tool classes
const list_tool_names_1 = require("./tools/list-tool-names");
const get_tool_details_1 = require("./tools/get-tool-details");
const execute_tool_1 = require("./tools/execute-tool");
const create_agent_1 = require("./tools/create-agent");
const update_agent_1 = require("./tools/update-agent");
const list_agents_1 = require("./tools/list-agents");
const get_agent_1 = require("./tools/get-agent");
const create_tool_1 = require("./tools/create-tool");
class AgentBuilderProvider {
    constructor(toolRegistry, agentManagementService, userToolsService) {
        this.name = 'AgentBuilder';
        this.requiresAuth = false;
        this.tools = new Map();
        this.toolRegistry = toolRegistry;
        this.agentManagementService = agentManagementService;
        this.userToolsService = userToolsService;
        // Register all agent builder tools dynamically
        this.registerTools([
            list_tool_names_1.ListToolNamesTool,
            get_tool_details_1.GetToolDetailsTool,
            execute_tool_1.ExecuteToolTool,
            create_agent_1.CreateAgentTool,
            update_agent_1.UpdateAgentTool,
            list_agents_1.ListAgentsTool,
            get_agent_1.GetAgentTool,
            create_tool_1.CreateToolTool
        ]);
        console.log(`🔧 [AgentBuilderProvider] Initialized with ${this.tools.size} agent builder tools`);
    }
    /**
     * Register agent builder tools dynamically from tool classes
     */
    registerTools(toolClasses) {
        for (const ToolClass of toolClasses) {
            try {
                const tool = new ToolClass();
                // Validate that tool implements the AgentBuilderTool interface properly
                if (!tool.name || !tool.description || !tool.inputSchema || !tool.outputSchema || typeof tool.execute !== 'function') {
                    throw new Error(`Tool ${ToolClass.name} does not implement AgentBuilderTool interface properly. Missing: ${[
                        !tool.name && 'name',
                        !tool.description && 'description',
                        !tool.inputSchema && 'inputSchema',
                        !tool.outputSchema && 'outputSchema',
                        typeof tool.execute !== 'function' && 'execute method'
                    ].filter(Boolean).join(', ')}`);
                }
                // Set dependencies for the tool
                if (typeof tool.setDependencies === 'function') {
                    tool.setDependencies(this.toolRegistry, this.agentManagementService, this.userToolsService);
                }
                this.tools.set(tool.name, tool);
                console.log(`✅ [AgentBuilderProvider] Registered tool: ${tool.name}`);
            }
            catch (error) {
                console.error(`❌ [AgentBuilderProvider] Failed to register tool ${ToolClass.name}:`, error);
                throw error; // Fail fast - don't allow improperly implemented tools
            }
        }
    }
    getTools() {
        return Array.from(this.tools.values()).map(tool => ({
            id: tool.name,
            name: tool.name.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
            description: tool.description,
            category: 'agent-builder',
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            providerId: this.name
        }));
    }
    async executeTool(toolName, args, userConnection, context) {
        try {
            // Dynamic tool lookup and execution
            const tool = this.tools.get(toolName);
            if (!tool) {
                throw new Error(`Unknown agent builder tool: ${toolName}`);
            }
            // Validate arguments using tool's validation method
            tool.validateArgs?.(args);
            // Execute the tool
            return await tool.execute(args, context);
        }
        catch (error) {
            console.error(`❌ [AgentBuilderProvider] Error in ${toolName}:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`
                    }],
                isError: true,
                _meta: {
                    toolName,
                    error: error instanceof Error ? error.message : String(error)
                }
            };
        }
    }
    /**
     * Update dependencies for all registered tools
     * This allows for dependency injection updates at runtime
     */
    updateDependencies(toolRegistry, agentManagementService, userToolsService) {
        this.toolRegistry = toolRegistry;
        this.agentManagementService = agentManagementService;
        this.userToolsService = userToolsService;
        // Update dependencies for all tools
        for (const tool of this.tools.values()) {
            if (typeof tool.setDependencies === 'function') {
                tool.setDependencies(this.toolRegistry, this.agentManagementService, this.userToolsService);
            }
        }
        console.log(`🔧 [AgentBuilderProvider] Updated dependencies for ${this.tools.size} tools`);
    }
    /**
     * Get available tools metadata (for dynamic tool discovery)
     */
    getAvailableTools() {
        return Array.from(this.tools.values()).map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema
        }));
    }
}
exports.AgentBuilderProvider = AgentBuilderProvider;
