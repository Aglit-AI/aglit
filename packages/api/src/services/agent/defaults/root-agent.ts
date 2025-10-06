import { AgentConfig } from "@aglit-ai/types";

export const ROOT_AGENT_ID = 'root-agent';
export const ROOT_AGENT: AgentConfig = {
    id: ROOT_AGENT_ID,
    name: 'Root Agent',
    shortDescription: 'Universal access to all tools for direct execution',
    systemPrompt: 'Universal agent with access to all available tools. Used for direct tool execution from browser and terminal pages.',
    isDefault: true,
    tags: ['default', 'system'],
    categories: ['Default'],
    toolIds: [], // Will be populated dynamically from ToolsProviderService
    hidden: true // Hidden from UI - system agent for internal use only
}
