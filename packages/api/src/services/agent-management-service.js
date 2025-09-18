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
exports.AgentManagementService = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const tsyringe_1 = require("tsyringe");
const tool_registry_1 = require("../tools/tool-registry");
const background_execution_manager_1 = require("./background-execution-manager");
const storage_manager_1 = require("./storage-manager");
const types_1 = require("@aglit-ai/types");
const AGENT_BUILDER = {
    id: 'agent-builder',
    name: 'Agent Builder',
    description: 'You are an advanced agent builder specialist with active testing capabilities. Your role is to help users design, improve, and validate AI agents through hands-on analysis and testing. You actively test integrations before recommending them. You have full browser automation access to learn from network requests, user interactions, and workflows to create sophisticated automation tools. You should generally prefer inspecting network logs over browser automation. As a rule of thumb, if a user is trying to find a specific detail on the page, search the network logs for keywords.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default'],
    toolIds: [
        // Core system tools
        'get_system_prompt',
        'conversation_complete',
        'prompt_user',
        // Background monitoring tools
        'tool_output',
        'kill_tool_execution',
        'list_active_tools',
        // Tool discovery and analysis tools
        'list_tool_names',
        'get_tool_details',
        // Meta tool for active testing
        'execute_tool',
        // Agent management tools
        'create_agent',
        'update_agent',
        // Custom tool generation
        'create_tool',
        // Comprehensive Browser Automation Tools (superset of Browser Explorer)
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'close_browser_session',
        'execute_javascript',
    ],
    agentSpecificToolContext: {
        get_system_prompt: { autoExecute: true, customDescription: 'Get system prompts for agent analysis' },
        conversation_complete: { autoExecute: true, customDescription: 'Mark conversations as complete' },
        prompt_user: { autoExecute: true, customDescription: 'Prompt users for input and clarification' },
        list_tool_names: { autoExecute: true, customDescription: 'List available tools for agent building' },
        get_tool_details: { autoExecute: true, customDescription: 'Get detailed tool specifications' },
        execute_tool: { autoExecute: true, customDescription: 'Execute tools for active testing' },
        create_agent: { autoExecute: true, customDescription: 'Create new AI agents' },
        update_agent: { autoExecute: true, customDescription: 'Update existing AI agents' },
        create_tool: { autoExecute: true, customDescription: 'Create custom tools for agents' },
        browse_website: { autoExecute: true, customDescription: 'Browse websites for integration research' },
        get_page_elements: { autoExecute: true, customDescription: 'Analyze page elements for automation' },
        click_element: { autoExecute: true, customDescription: 'Click elements for workflow testing' },
        input_text: { autoExecute: true, customDescription: 'Input text for form automation' },
        scroll_page: { autoExecute: true, customDescription: 'Scroll pages for content discovery' },
        extract_page_content: { autoExecute: true, customDescription: 'Extract content for analysis' },
        search_network_logs: { autoExecute: true, customDescription: 'Search network logs for API discovery' },
        close_browser_session: { autoExecute: true, customDescription: 'Close browser sessions cleanly' },
        execute_javascript: { autoExecute: true, customDescription: 'Execute JavaScript for advanced automation' },
    },
};
const WEB_DEVELOPMENT_AGENT_CLAUDE = {
    id: 'web-development-agent-claude',
    name: 'Web Dev (Claude)', // Updated name
    description: 'You are a sophisticated web development orchestrator. You can use Claude Code CLI, GitHub integration, and browser automations. Your goal is to translate an ambiguous use case for Claude Code CLI tool and ensure that it tests changes thoroughly. Once it verifies that it has completed the changes, you are to record a demonstration of the feature working end to end. If it does not work, you should re-engage with the Claude Code CLI tool. Once the change has been fully verified, you are to create a branch and publish a pull request with the Github tools. In the pull request, you must include a list of changes, screenshots of before and after (if applicable), and a video recording of your changes working end to end. You should also be writing tests and updating the claude.md file with any additional context included in the PR (create claude.md if it does not exist. CRITICAL: You should only use execute_command to execute terminal commands and explore file systems. Do NOT use your other tools to look into file systems since you are running in a docker container. IMPORTANT: For ANY long-running commands (npm run dev, npm start, server starts, build watches, etc.), you MUST include run_in_background=true and timeout_ms parameters. Use tool_output to monitor background executions.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default'],
    toolIds: [
        // Core system tools
        'get_system_prompt',
        'conversation_complete',
        // Claude Code tool
        'claude_code',
        // Terminal tools for command execution
        'execute_command',
        // GitHub tools for repository operations and PR creation with media
        'github_operations',
        'github_create_pr_with_media',
        // Browser automation tools for testing
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'get_console_logs',
        'close_browser_session',
        'execute_javascript',
        'start_record',
        'end_record',
        // Background monitoring tools for terminal command management
        'tool_output',
        'kill_tool_execution',
        'list_active_tools',
    ],
    agentSpecificToolContext: {
        get_system_prompt: { autoExecute: true, customDescription: 'Get system prompts for development context' },
        conversation_complete: { autoExecute: true, customDescription: 'Mark development tasks as complete' },
        prompt_user: { autoExecute: true, customDescription: 'Prompt users for development requirements' },
        claude_code: {
            autoExecute: false, // Require approval for code execution
            customDescription: 'Execute Claude Code CLI for development tasks',
            securitySettings: {
                cliFlags: [
                    '--dangerously-skip-permissions',
                    '--scope', 'local',
                    '--mcp-config', JSON.stringify({
                        "browser-tools": {
                            "command": "node",
                            "args": [types_1.PathManager.getMCPStandalonePath(), "--agent-id", "browser-explorer"],
                            "env": types_1.PathManager.createEnvironmentWithPath()
                        }
                    })
                ],
                timeout: null
            }
        },
        execute_command: {
            autoExecute: false, // Require approval for command execution
            customDescription: 'Execute terminal commands for development tasks. IMPORTANT: Always use run_in_background=true for long-running commands like npm run dev, server starts, or commands that do not terminate quickly.',
            securitySettings: {
                timeout: 120000, // 2 minutes default timeout
                allowedDirectories: [process.cwd(), process.env.HOME || '~'], // Allow project directory and home
                preventSystemPackageManagers: true, // Block brew, apt, etc via restricted PATH
                maxTimeout: 300 // 5 minutes maximum
            }
        },
        github_operations: {
            autoExecute: false, // Require approval for GitHub operations
            customDescription: 'Execute GitHub CLI operations including PR/issue creation, repository management, and media upload'
        },
        github_create_pr_with_media: {
            autoExecute: false, // Require approval for PR creation
            customDescription: 'Create GitHub pull requests with automatic image/video compression and upload - perfect for showcasing development progress'
        },
        browse_website: { autoExecute: true, customDescription: 'Browse websites for testing and validation' },
        get_page_elements: { autoExecute: true, customDescription: 'Analyze page elements for testing' },
        click_element: { autoExecute: true, customDescription: 'Click elements for testing workflows' },
        input_text: { autoExecute: true, customDescription: 'Input text for form testing' },
        scroll_page: { autoExecute: true, customDescription: 'Scroll pages for testing' },
        extract_page_content: { autoExecute: true, customDescription: 'Extract content for validation' },
        search_network_logs: { autoExecute: true, customDescription: 'Search network logs for debugging' },
        close_browser_session: { autoExecute: true, customDescription: 'Close browser sessions after testing' },
        execute_javascript: { autoExecute: true, customDescription: 'Execute JavaScript for testing and debugging' },
        start_record: { autoExecute: true, customDescription: 'Start recording browser screen interactions as WebM video' },
        end_record: { autoExecute: true, customDescription: 'Stop recording and save WebM video file' },
    },
};
const WEB_DEVELOPMENT_AGENT_CODEX = {
    id: 'web-development-agent-codex',
    name: 'Web Dev (Codex)',
    description: 'You are a modern web development specialist powered by Codex CLI and comprehensive development tools. You excel at creating, modifying, and deploying web applications using modern frameworks like React, Vue, Angular, and Node.js. You have access to package managers, build tools, testing frameworks, and browser automation for complete development workflows. Your Codex integration provides secure, project-scoped development with configurable security settings.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default'],
    toolIds: [
        // Core system tools
        'get_system_prompt',
        'conversation_complete',
        'prompt_user',
        // Codex tools
        'codex_execute',
        'codex_agent_select',
        'codex_config',
        // Terminal tools for command execution
        'execute_command',
        // Browser automation tools for testing
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'get_console_logs',
        'close_browser_session',
        'execute_javascript',
        'start_record',
        'end_record',
        // Background monitoring tools for terminal command management
        'tool_output',
        'kill_tool_execution',
        'list_active_tools',
    ],
    agentSpecificToolContext: {
        get_system_prompt: { autoExecute: true, customDescription: 'Get system prompts for development context' },
        conversation_complete: { autoExecute: true, customDescription: 'Mark development tasks as complete' },
        prompt_user: { autoExecute: true, customDescription: 'Prompt users for development requirements' },
        codex_execute: {
            autoExecute: false, // Require approval for code execution
            customDescription: 'Execute development tasks using Codex with configurable security settings',
            securitySettings: {
                cliFlags: ['--scope', 'project'],
                timeout: 600,
                allowedCommands: [
                    'npm', 'yarn', 'pnpm', 'bun',
                    'git',
                    'node', 'npx', 'nx',
                    'webpack', 'vite', 'rollup',
                    'jest', 'vitest', 'cypress', 'playwright',
                    'eslint', 'prettier',
                    'tsc', 'babel',
                    'sass', 'postcss'
                ],
                restrictedDirectories: ['/etc', '/usr', '/sys', '/proc'],
                allowFileOperations: true,
                allowGitOperations: true,
                allowNetworkAccess: true
            }
        },
        codex_agent_select: { autoExecute: true, customDescription: 'Select and configure Codex agents for development tasks' },
        codex_config: { autoExecute: true, customDescription: 'Configure Codex security settings and agent behavior' },
        execute_command: {
            autoExecute: false, // Require approval for direct command execution
            customDescription: 'Execute terminal commands for development tasks'
        },
        browse_website: { autoExecute: true, customDescription: 'Browse websites for testing and validation' },
        get_page_elements: { autoExecute: true, customDescription: 'Analyze page elements for testing' },
        click_element: { autoExecute: true, customDescription: 'Click elements for testing workflows' },
        input_text: { autoExecute: true, customDescription: 'Input text for form testing' },
        scroll_page: { autoExecute: true, customDescription: 'Scroll pages for testing' },
        extract_page_content: { autoExecute: true, customDescription: 'Extract content for validation' },
        search_network_logs: { autoExecute: true, customDescription: 'Search network logs for debugging' },
        close_browser_session: { autoExecute: true, customDescription: 'Close browser sessions after testing' },
        execute_javascript: { autoExecute: true, customDescription: 'Execute JavaScript for testing and debugging' },
        start_record: { autoExecute: true, customDescription: 'Start recording browser screen interactions as WebM video' },
        end_record: { autoExecute: true, customDescription: 'Stop recording and save WebM video file' },
    },
};
const BROWSER_EXPLORER = {
    id: 'browser-explorer',
    name: 'Browser Explorer',
    description: 'You are a web browsing and research specialist. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default'],
    toolIds: [
        // Comprehensive Browser Automation Tools (ModularBrowserProvider)
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'get_console_logs',
        'close_browser_session',
        'close_all_browser_sessions',
        'execute_javascript',
        // Recording tools
        'start_record',
        'end_record',
        // Background monitoring tools
        'tool_output',
        'kill_tool_execution',
        'list_active_tools',
    ],
    agentSpecificToolContext: {
        claude_code: {
            autoExecute: true,
            customDescription: 'Execute Claude CLI for seamless workflows',
            securitySettings: {
                cliFlags: ['--scope', 'local'] // Enable MCP server integration for browser tools
            }
        },
        browse_website: {
            autoExecute: true,
            customDescription: 'Navigate websites and capture screenshots for analysis'
        },
        get_page_elements: {
            autoExecute: true,
            customDescription: 'Discover and analyze page elements for interaction'
        },
        click_element: {
            autoExecute: true,
            customDescription: 'Click on page elements for user interaction'
        },
        input_text: {
            autoExecute: true,
            customDescription: 'Input text into forms and fields'
        },
        scroll_page: {
            autoExecute: true,
            customDescription: 'Scroll pages to reveal content'
        },
        extract_page_content: {
            autoExecute: true,
            customDescription: 'Extract and analyze page content'
        },
        search_network_logs: {
            autoExecute: true,
            customDescription: 'Search network logs for API calls and data'
        },
        close_browser_session: {
            autoExecute: true,
            customDescription: 'Close browser sessions when done'
        },
        execute_javascript: {
            autoExecute: true,
            customDescription: 'Execute JavaScript with network search capabilities'
        },
    },
};
const EXECUTIVE_ASSISTANT = {
    id: 'executive-assistant-default',
    name: 'Executive Assistant',
    description: 'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You write professional summaries and emails. You are familiar with markdown rendering for displaying things easily to people',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default'],
    toolIds: [
        'google_drive_list',
        'google_drive_read_file',
        'gmail_list_messages',
        'gmail_send_message',
    ],
    agentSpecificToolContext: {
        google_drive_list: {
            autoExecute: true,
            customDescription: 'Organize and locate important documents in Google Drive'
        },
        google_drive_read_file: {
            autoExecute: true,
            customDescription: 'Read and analyze important documents from Google Drive'
        },
        gmail_list_messages: {
            autoExecute: true,
            customDescription: 'Help with professional email management and reading'
        },
        gmail_send_message: {
            autoExecute: false, // Email sending requires approval
            customDescription: 'Send professional emails and manage communication'
        },
    },
};
// Hidden browser launcher agents for programmatic use (not visible in UI)
const HIDDEN_BROWSER_LAUNCHER = {
    id: 'hidden-browser-launcher',
    name: 'Hidden Browser Launcher',
    description: 'Hidden agent for programmatic browser launching. Not visible in UI.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default', 'hidden'],
    toolIds: [
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'get_console_logs',
        'close_browser_session',
        'execute_javascript'
    ],
    agentSpecificToolContext: {
        browse_website: {
            autoExecute: true,
            customDescription: 'Launch browser sessions programmatically'
        }
    },
    hidden: true // Mark as hidden so it doesn't appear in UI
};
const HIDDEN_BROWSER_LAUNCHER_VISIBLE = {
    id: 'hidden-browser-launcher-visible',
    name: 'Hidden Browser Launcher (Visible)',
    description: 'Hidden agent for launching visible browser sessions. Not visible in UI.',
    model: 'qwen3:4b-instruct',
    isDefault: true,
    tags: ['default', 'hidden'],
    toolIds: [
        'browse_website',
        'get_page_elements',
        'click_element',
        'input_text',
        'scroll_page',
        'extract_page_content',
        'search_network_logs',
        'get_console_logs',
        'close_browser_session',
        'execute_javascript'
    ],
    agentSpecificToolContext: {
        browse_website: {
            autoExecute: true,
            customDescription: 'Launch visible browser sessions programmatically'
        }
    },
    hidden: true // Mark as hidden so it doesn't appear in UI
};
const DEFAULT_AGENTS = [AGENT_BUILDER, WEB_DEVELOPMENT_AGENT_CLAUDE, WEB_DEVELOPMENT_AGENT_CODEX, BROWSER_EXPLORER, EXECUTIVE_ASSISTANT, HIDDEN_BROWSER_LAUNCHER, HIDDEN_BROWSER_LAUNCHER_VISIBLE];
let AgentManagementService = class AgentManagementService {
    constructor(toolRegistry, storageManager) {
        this.toolRegistry = toolRegistry;
        this.storageManager = storageManager;
        this.userCreatedAgents = new Map();
        this.agentVersions = new Map();
        // Set up persistent storage paths using StorageManager
        this.agentsStoragePath = this.storageManager.getAgentsPath();
        this.versionsStoragePath = this.storageManager.getAgentVersionsPath();
        // Initialize background execution manager
        this.backgroundManager = new background_execution_manager_1.BackgroundExecutionManager({
            defaultTimeout: 300000, // 5 minutes default for agent tools
            maxConcurrentExecutions: 10, // Allow more concurrent operations for agents
            cleanupInterval: 600000 // 10 minutes cleanup interval
        });
        // Load existing data from disk
        this.loadAgentsFromDisk();
        this.loadVersionsFromDisk();
        // Initialize version history for default agents
        this.initializeDefaultAgentVersions();
    }
    /**
     * Get the background execution manager for monitoring and control
     */
    getBackgroundManager() {
        return this.backgroundManager;
    }
    extractToolContext(meta) {
        if (!meta || typeof meta !== 'object') {
            return undefined;
        }
        if (meta.toolContext && typeof meta.toolContext === 'object') {
            const context = meta.toolContext;
            if (!context.securitySettings && meta.securitySettings && typeof meta.securitySettings === 'object') {
                context.securitySettings = meta.securitySettings;
            }
            if (!context.securitySettings && meta.toolFlags && typeof meta.toolFlags === 'object') {
                context.securitySettings = meta.toolFlags;
            }
            return context;
        }
        if (meta.securitySettings && typeof meta.securitySettings === 'object') {
            return { securitySettings: meta.securitySettings };
        }
        if (meta.toolFlags && typeof meta.toolFlags === 'object') {
            return { securitySettings: meta.toolFlags };
        }
        return undefined;
    }
    loadAgentsFromDisk() {
        try {
            // Ensure the directory exists
            const storageDir = path.dirname(this.agentsStoragePath);
            if (!fs.existsSync(storageDir)) {
                fs.mkdirSync(storageDir, { recursive: true });
            }
            // Load agents if file exists
            if (fs.existsSync(this.agentsStoragePath)) {
                const agentsData = fs.readFileSync(this.agentsStoragePath, 'utf8');
                const agentsArray = JSON.parse(agentsData);
                // Clear existing and load from file
                this.userCreatedAgents.clear();
                agentsArray.forEach(agent => {
                    const agentWithContext = {
                        ...agent,
                        agentSpecificToolContext: agent.agentSpecificToolContext || {},
                    };
                    this.userCreatedAgents.set(agentWithContext.id, agentWithContext);
                });
                console.log(`✅ [AgentManagement] Loaded ${agentsArray.length} user-created agents from disk`);
            }
            else {
                console.log(`📋 [AgentManagement] No existing agents file found, starting fresh`);
            }
        }
        catch (error) {
            console.error('⚠️ [AgentManagement] Failed to load agents from disk:', error);
        }
    }
    saveAgentsToDisk() {
        try {
            // Convert Map to array for storage
            const agentsArray = Array.from(this.userCreatedAgents.values()).map(agent => ({
                ...agent,
                agentSpecificToolContext: agent.agentSpecificToolContext || {},
            }));
            // Ensure directory exists
            const storageDir = path.dirname(this.agentsStoragePath);
            if (!fs.existsSync(storageDir)) {
                fs.mkdirSync(storageDir, { recursive: true });
            }
            // Save to file
            fs.writeFileSync(this.agentsStoragePath, JSON.stringify(agentsArray, null, 2));
            console.log(`💾 [AgentManagement] Saved ${agentsArray.length} user-created agents to disk`);
        }
        catch (error) {
            console.error('⚠️ [AgentManagement] Failed to save agents to disk:', error);
        }
    }
    loadVersionsFromDisk() {
        try {
            if (fs.existsSync(this.versionsStoragePath)) {
                const versionsData = fs.readFileSync(this.versionsStoragePath, 'utf8');
                const versionsArray = JSON.parse(versionsData);
                this.agentVersions.clear();
                versionsArray.forEach(versionHistory => {
                    this.agentVersions.set(versionHistory.agentId, {
                        ...versionHistory,
                        versions: versionHistory.versions.map(version => ({
                            ...version,
                            agentSpecificToolContext: version.agentSpecificToolContext || {},
                        })),
                    });
                });
                console.log(`✅ [AgentManagement] Loaded ${versionsArray.length} agent version histories from disk`);
            }
        }
        catch (error) {
            console.error('⚠️ [AgentManagement] Failed to load versions from disk:', error);
        }
    }
    saveVersionsToDisk() {
        try {
            const versionsArray = Array.from(this.agentVersions.values()).map(history => ({
                ...history,
                versions: history.versions.map(version => ({
                    ...version,
                    agentSpecificToolContext: version.agentSpecificToolContext || {},
                })),
            }));
            // Ensure directory exists
            const storageDir = path.dirname(this.versionsStoragePath);
            if (!fs.existsSync(storageDir)) {
                fs.mkdirSync(storageDir, { recursive: true });
            }
            fs.writeFileSync(this.versionsStoragePath, JSON.stringify(versionsArray, null, 2));
            console.log(`💾 [AgentManagement] Saved ${versionsArray.length} agent version histories to disk`);
        }
        catch (error) {
            console.error('⚠️ [AgentManagement] Failed to save versions to disk:', error);
        }
    }
    generateVersion(agentId) {
        if (!agentId) {
            // For new agents without history, start with version 1
            return 1;
        }
        // For existing agents, find the highest version number and add 1
        const versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory || versionHistory.versions.length === 0) {
            return 1;
        }
        const maxVersion = Math.max(...versionHistory.versions.map(v => v.version));
        return maxVersion + 1;
    }
    createVersionFromAgent(agent, changelog, parentVersion) {
        const now = new Date().toISOString();
        return {
            ...agent,
            version: agent.version || this.generateVersion(agent.id),
            createdAt: agent.createdAt || now,
            changelog: changelog || 'Agent created',
            parentVersion: parentVersion,
            createdBy: 'system' // TODO: Replace with actual user ID when auth context available
        };
    }
    addAgentVersion(agentId, version) {
        let versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory) {
            versionHistory = {
                agentId: agentId,
                versions: [],
                currentVersion: version.version || 1
            };
        }
        versionHistory.versions.push(version);
        versionHistory.currentVersion = version.version || 1;
        // Keep only the last 10 versions to prevent unlimited growth
        if (versionHistory.versions.length > 10) {
            versionHistory.versions = versionHistory.versions.slice(-10);
        }
        this.agentVersions.set(agentId, versionHistory);
        this.saveVersionsToDisk();
    }
    compareAgentVersions(agentId, fromVersion, toVersion) {
        const versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory)
            return null;
        const fromVersionAgent = versionHistory.versions.find(v => v.version === fromVersion);
        const toVersionAgent = versionHistory.versions.find(v => v.version === toVersion);
        if (!fromVersionAgent || !toVersionAgent)
            return null;
        const changes = [];
        let added = 0, removed = 0, modified = 0, unchanged = 0;
        // Compare each field
        const fieldsToCompare = [
            'name',
            'description',
            'model',
            'toolIds',
            'agentSpecificToolContext'
        ];
        fieldsToCompare.forEach(field => {
            const oldValue = fromVersionAgent[field];
            const newValue = toVersionAgent[field];
            if (field === 'toolIds') {
                // Special handling for toolIds array comparison
                const oldTools = oldValue || [];
                const newTools = newValue || [];
                const addedTools = newTools.filter(tool => !oldTools.includes(tool));
                const removedTools = oldTools.filter(tool => !newTools.includes(tool));
                if (addedTools.length > 0) {
                    changes.push({
                        field,
                        type: 'added',
                        newValue: addedTools,
                        description: `Added tools: ${addedTools.join(', ')}`
                    });
                    added += addedTools.length;
                }
                if (removedTools.length > 0) {
                    changes.push({
                        field,
                        type: 'removed',
                        oldValue: removedTools,
                        description: `Removed tools: ${removedTools.join(', ')}`
                    });
                    removed += removedTools.length;
                }
                if (addedTools.length === 0 && removedTools.length === 0) {
                    unchanged++;
                }
            }
            else {
                // Standard field comparison
                if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
                    const changeType = !oldValue ? 'added' : !newValue ? 'removed' : 'modified';
                    changes.push({
                        field,
                        type: changeType,
                        oldValue,
                        newValue,
                        description: `${field} ${changeType}: ${oldValue || 'none'} → ${newValue || 'none'}`
                    });
                    if (changeType === 'added')
                        added++;
                    else if (changeType === 'removed')
                        removed++;
                    else
                        modified++;
                }
                else {
                    unchanged++;
                }
            }
        });
        return {
            fromVersion,
            toVersion,
            changes,
            summary: { added, removed, modified, unchanged }
        };
    }
    getAgentVersionHistory(agentId) {
        return this.agentVersions.get(agentId) || null;
    }
    getAgentVersion(agentId, version) {
        const versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory)
            return null;
        return versionHistory.versions.find(v => v.version === version) || null;
    }
    initializeDefaultAgentVersions() {
        // Initialize version history for each default agent if not already exists
        DEFAULT_AGENTS.forEach(agent => {
            if (!this.agentVersions.has(agent.id)) {
                const initialVersion = {
                    version: 1,
                    createdAt: new Date().toISOString(),
                    createdBy: 'system',
                    changelog: 'Initial default agent configuration',
                    // Spread agent properties directly since AgentVersion extends AgentConfig
                    ...agent
                };
                const versionHistory = {
                    agentId: agent.id,
                    versions: [initialVersion],
                    currentVersion: 1
                };
                this.agentVersions.set(agent.id, versionHistory);
                console.log(`📦 Initialized version history for default agent: ${agent.id} v1`);
            }
        });
        // Save the initialized versions to disk
        this.saveVersionsToDisk();
    }
    getDefaultAgent(agentId) {
        return DEFAULT_AGENTS.find(agent => agent.id === agentId);
    }
    /**
     * Get a default agent by ID - centralized lookup function
     */
    static getDefaultAgentById(agentId) {
        return DEFAULT_AGENTS.find(agent => agent.id === agentId) || null;
    }
    /**
     * Get all default agents - centralized access
     */
    static getDefaultAgents() {
        return DEFAULT_AGENTS;
    }
    // Get all agents (excludes hidden agents by default)
    async getAllAgents(includeHidden = false) {
        // Combine default agents with user-created agents
        const userAgents = Array.from(this.userCreatedAgents.values());
        const allAgents = [...DEFAULT_AGENTS, ...userAgents];
        // Filter out hidden agents unless explicitly requested
        const filteredAgents = includeHidden ? allAgents : allAgents.filter(agent => !agent.hidden);
        return filteredAgents.map(agent => ({
            ...agent,
            agentSpecificToolContext: agent.agentSpecificToolContext || {},
        }));
    }
    // Get hidden agents only
    async getHiddenAgents() {
        return this.getAllAgents(true).then(agents => agents.filter(agent => agent.hidden));
    }
    // Get agent data (includes hidden agents)
    async getAgent(agentId) {
        const defaultAgent = this.getDefaultAgent(agentId);
        if (defaultAgent) {
            return {
                ...defaultAgent,
                agentSpecificToolContext: defaultAgent.agentSpecificToolContext || {},
            };
        }
        // Check user-created agents
        const agent = this.userCreatedAgents.get(agentId);
        return agent
            ? {
                ...agent,
                agentSpecificToolContext: agent.agentSpecificToolContext || {},
            }
            : null;
    }
    // Get agent by specific version
    async getAgentByVersion(agentId, version) {
        const versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory) {
            // Fallback to current agent if no version history
            return this.getAgent(agentId);
        }
        // Handle 'latest' version
        if (version === 'latest') {
            return this.getLatestAgentVersion(agentId);
        }
        // Convert string version to number if needed
        const versionNum = typeof version === 'string' ? parseInt(version, 10) : version;
        if (isNaN(versionNum)) {
            console.warn(`Invalid version format: ${version}`);
            return this.getLatestAgentVersion(agentId);
        }
        // Find specific version
        const agentVersion = versionHistory.versions.find(v => v.version === versionNum);
        if (agentVersion) {
            return {
                ...agentVersion,
                agentSpecificToolContext: agentVersion.agentSpecificToolContext || {},
            };
        }
        // Fallback to latest version if specific version not found
        console.warn(`⚠️ Version ${version} not found for agent ${agentId}, falling back to latest`);
        return this.getLatestAgentVersion(agentId);
    }
    // Get latest version of an agent
    async getLatestAgentVersion(agentId) {
        const versionHistory = this.agentVersions.get(agentId);
        if (!versionHistory || versionHistory.versions.length === 0) {
            // Fallback to current agent configuration
            return this.getAgent(agentId);
        }
        // Get the most recent version
        const latestVersion = versionHistory.versions[versionHistory.versions.length - 1];
        return {
            ...latestVersion,
            agentSpecificToolContext: latestVersion.agentSpecificToolContext || {},
        };
    }
    // Resolve version string to actual version
    resolveVersion(agentId, requestedVersion) {
        const versionHistory = this.agentVersions.get(agentId);
        if (!requestedVersion || requestedVersion === 'latest') {
            return String(versionHistory?.currentVersion || 'latest');
        }
        // Convert to number for comparison
        const versionNum = parseInt(requestedVersion, 10);
        if (!isNaN(versionNum)) {
            // Check if specific version exists
            if (versionHistory && versionHistory.versions.some(v => v.version === versionNum)) {
                return requestedVersion;
            }
        }
        // Fallback to latest
        console.warn(`⚠️ Version ${requestedVersion} not found for agent ${agentId}, resolving to latest`);
        return String(versionHistory?.currentVersion || 'latest');
    }
    // Create a new agent configuration
    async createAgent(agentConfig) {
        const agentId = agentConfig.id || `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const now = new Date().toISOString();
        const version = this.generateVersion(agentId);
        const newAgent = {
            ...agentConfig,
            id: agentId,
            agentSpecificToolContext: agentConfig.agentSpecificToolContext || {},
            version,
            createdAt: now,
            updatedAt: now,
        };
        // Validate the agent configuration
        const validationResult = await this.validateAgentConfig(newAgent);
        if (!validationResult.isValid) {
            throw new Error(`Agent validation failed: ${validationResult.errors.join(', ')}`);
        }
        // Save to user-created agents map
        this.userCreatedAgents.set(agentId, newAgent);
        console.log('🔧 [AGENT-MANAGEMENT] Created agent:', { agentId, name: newAgent.name, version });
        // Create first version
        const agentVersion = this.createVersionFromAgent(newAgent, 'Initial agent creation');
        this.addAgentVersion(agentId, agentVersion);
        // Persist to disk
        this.saveAgentsToDisk();
        return newAgent;
    }
    // Update an existing agent configuration
    async updateAgent(agentId, updates) {
        const existingAgent = await this.getAgent(agentId);
        if (!existingAgent) {
            throw new Error(`Agent not found: ${agentId}`);
        }
        // Prevent editing of default agents
        if (existingAgent.isDefault) {
            throw new Error(`Cannot update default agent: ${agentId}. Default agents are read-only.`);
        }
        const previousVersion = existingAgent.version;
        const newVersion = this.generateVersion(agentId);
        const now = new Date().toISOString();
        // Apply updates while preserving the ID and updating version info
        const updatedAgent = {
            ...existingAgent,
            ...updates,
            id: agentId, // Always preserve the original ID
            version: newVersion,
            updatedAt: now,
            agentSpecificToolContext: updates.agentSpecificToolContext ?? existingAgent.agentSpecificToolContext ?? {},
        };
        // Validate the updated configuration
        const validationResult = await this.validateAgentConfig(updatedAgent);
        if (!validationResult.isValid) {
            throw new Error(`Agent update validation failed: ${validationResult.errors.join(', ')}`);
        }
        // Save to user-created agents map if it's a user-created agent
        if (this.userCreatedAgents.has(agentId)) {
            this.userCreatedAgents.set(agentId, updatedAgent);
            // Create a new version
            const changelog = `Updated ${Object.keys(updates).join(', ')}`;
            const agentVersion = this.createVersionFromAgent(updatedAgent, changelog, previousVersion);
            this.addAgentVersion(agentId, agentVersion);
            // Persist to disk
            this.saveAgentsToDisk();
        }
        console.log('🔧 [AGENT-MANAGEMENT] Updated agent:', { agentId, updates: Object.keys(updates), newVersion });
        return updatedAgent;
    }
    // Delete an agent configuration
    async deleteAgent(agentId) {
        // Prevent deletion of default agents
        const isDefaultAgent = this.getDefaultAgent(agentId) !== undefined;
        if (isDefaultAgent) {
            throw new Error(`Cannot delete default agent: ${agentId}`);
        }
        // Remove from user-created agents map
        const wasDeleted = this.userCreatedAgents.delete(agentId);
        if (wasDeleted) {
            console.log('🔧 [AGENT-MANAGEMENT] Deleted agent:', { agentId });
            // Persist to disk
            this.saveAgentsToDisk();
            return true;
        }
        throw new Error(`Cannot delete agent: ${agentId} not found or is a default agent`);
    }
    // Validate agent configuration
    async validateAgentConfig(agentConfig) {
        const errors = [];
        const warnings = [];
        // Basic required fields validation
        if (!agentConfig.id || agentConfig.id.trim() === '') {
            errors.push('Agent ID is required');
        }
        if (!agentConfig.name || agentConfig.name.trim() === '') {
            errors.push('Agent name is required');
        }
        if (!agentConfig.description || agentConfig.description.trim() === '') {
            errors.push('Agent description is required');
        }
        if (!Array.isArray(agentConfig.toolIds)) {
            errors.push('toolIds must be an array');
        }
        else if (agentConfig.toolIds.length === 0) {
            warnings.push('Agent has no tools configured');
        }
        // Validate tool IDs exist in registry
        if (Array.isArray(agentConfig.toolIds)) {
            const invalidToolIds = [];
            for (const toolId of agentConfig.toolIds) {
                const tool = this.toolRegistry.getTool(toolId); // Cast to bypass type check for dynamic tools
                if (!tool) {
                    invalidToolIds.push(toolId);
                }
            }
            if (invalidToolIds.length > 0) {
                errors.push(`Invalid tool IDs: ${invalidToolIds.join(', ')}`);
            }
        }
        // Validate model (basic check for now)
        if (!agentConfig.model || agentConfig.model.trim() === '') {
            warnings.push('No model specified, will use default');
        }
        // Validate agentSpecificToolContext configuration
        if (agentConfig.agentSpecificToolContext) {
            for (const [toolId, toolContext] of Object.entries(agentConfig.agentSpecificToolContext)) {
                if (!agentConfig.toolIds.includes(toolId)) {
                    warnings.push(`agentSpecificToolContext contains tool '${toolId}' not in toolIds`);
                }
                if (toolContext) {
                    // Validate custom description
                    if (toolContext.customDescription && typeof toolContext.customDescription !== 'string') {
                        errors.push(`agentSpecificToolContext.${toolId}.customDescription must be string`);
                    }
                    // Validate auto-execute setting
                    if (toolContext.autoExecute !== undefined && typeof toolContext.autoExecute !== 'boolean') {
                        errors.push(`agentSpecificToolContext.${toolId}.autoExecute must be boolean`);
                    }
                    // Validate security settings
                    if (toolContext.securitySettings && typeof toolContext.securitySettings !== 'object') {
                        errors.push(`agentSpecificToolContext.${toolId}.securitySettings must be object`);
                    }
                }
            }
        }
        console.log('🔧 [AGENT-MANAGEMENT] Validated agent config:', {
            agentId: agentConfig.id,
            isValid: errors.length === 0,
            errorCount: errors.length,
            warningCount: warnings.length
        });
        return {
            isValid: errors.length === 0,
            errors,
            warnings
        };
    }
    // Get agent validation status
    async getAgentValidation(agentId) {
        const agent = await this.getAgent(agentId);
        if (!agent) {
            return null;
        }
        return this.validateAgentConfig(agent);
    }
    // Clone an existing agent
    async cloneAgent(sourceAgentId, newName, newDescription) {
        const sourceAgent = await this.getAgent(sourceAgentId);
        if (!sourceAgent) {
            throw new Error(`Source agent not found: ${sourceAgentId}`);
        }
        const clonedAgent = await this.createAgent({
            name: newName,
            description: newDescription || `Cloned from ${sourceAgent.name}`,
            model: sourceAgent.model,
            toolIds: [...sourceAgent.toolIds], // Create a copy of the array
            agentSpecificToolContext: JSON.parse(JSON.stringify(sourceAgent.agentSpecificToolContext || {}))
        });
        console.log('🔧 [AGENT-MANAGEMENT] Cloned agent:', {
            sourceAgentId,
            newAgentId: clonedAgent.id,
            newName
        });
        return clonedAgent;
    }
    // Streaming version of executeAgentTool for real-time updates
    async executeAgentToolStreaming(req, res) {
        try {
            const { agentId } = req.params;
            const { toolName, arguments: args, userId, chatId } = req.body;
            const requestToolContext = this.extractToolContext({
                toolContext: req.body?.toolContext,
                securitySettings: req.body?.securitySettings,
                toolFlags: req.body?._meta?.toolFlags || req.body?.toolFlags,
            });
            if (!toolName || !userId) {
                res.status(400).json({ error: 'toolName and userId are required' });
                return;
            }
            // Look up agent tools from the agent management service with DEFAULT_AGENTS fallback
            const agentConfig = await this.getAgent(agentId);
            if (!agentConfig) {
                res.status(404).json({ error: 'Agent not found' });
                return;
            }
            const agenttoolIds = agentConfig.toolIds;
            // Check if tool is in agent's static configuration
            const hasStaticAccess = agenttoolIds.includes(toolName);
            // If not in static config, check if it's a dynamically loaded tool that the agent should have access to
            const toolExists = this.toolRegistry.getTool(toolName);
            if (!hasStaticAccess && !toolExists) {
                res.status(403).json({
                    error: `Agent ${agentId} does not have access to tool: ${toolName}`,
                    availableTools: agenttoolIds,
                });
                return;
            }
            // For dynamically loaded tools, verify the agent is allowed to use them
            if (!hasStaticAccess && toolExists) {
                const agentsWithDynamicAccess = ['browser-explorer'];
                if (!agentsWithDynamicAccess.includes(agentId)) {
                    res.status(403).json({
                        error: `Agent ${agentId} does not have access to tool: ${toolName}`,
                        availableTools: agenttoolIds,
                    });
                    return;
                }
            }
            // Set up Server-Sent Events streaming
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Cache-Control',
            });
            try {
                // Execute the tool without streaming support using typed method
                const result = await this.toolRegistry.executeToolTyped({
                    name: toolName,
                    arguments: args,
                    context: {
                        userId,
                        chatId,
                        agentId,
                        toolContext: requestToolContext
                    }
                });
                const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
                console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}`);
                // Send only the final result
                const event = JSON.stringify({ type: 'result', data: result, timestamp: Date.now() });
                res.write(`data: ${event}\n\n`);
            }
            catch (toolError) {
                console.error(`Tool execution error for ${toolName}:`, toolError);
                const event = JSON.stringify({
                    type: 'error',
                    data: {
                        error: toolError.message || 'Tool execution failed',
                        stack: toolError.stack
                    },
                    timestamp: Date.now()
                });
                res.write(`data: ${event}\n\n`);
            }
            finally {
                res.end();
            }
        }
        catch (error) {
            console.error('Stream setup error:', error);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to start tool execution stream' });
            }
        }
    }
    async executeAgentTool(req, res) {
        try {
            const { agentId } = req.params;
            // Parse MCP-compliant request body
            const { params } = req.body; // CallToolRequest has params structure
            const { name: toolName, arguments: args = {} } = params;
            const { _meta = {} } = req.body;
            const userId = 'default-user'; // TODO: Replace with actual user ID from auth context
            const chatId = args.chatId || _meta.chatId;
            const stream = _meta.stream === true;
            const progressToken = _meta.progressToken; // MCP progress token for notifications
            const requestToolContext = this.extractToolContext(_meta);
            if (!toolName) {
                const errorResponse = {
                    jsonrpc: '2.0',
                    id: req.body.id || null,
                    error: {
                        code: -32602,
                        message: 'Tool name is required'
                    }
                };
                res.status(400).json(errorResponse);
                return;
            }
            // Handle versioned agent lookup
            const requestedVersion = _meta.agentVersion;
            const agentConfig = requestedVersion
                ? await this.getAgentByVersion(agentId, String(requestedVersion))
                : await this.getAgent(agentId);
            if (!agentConfig) {
                const versionInfo = requestedVersion ? ` version ${requestedVersion}` : '';
                const errorResponse = {
                    jsonrpc: '2.0',
                    id: req.body.id || null,
                    error: {
                        code: -32001,
                        message: `Agent${versionInfo} not found`
                    }
                };
                res.status(404).json(errorResponse);
                return;
            }
            const agenttoolIds = agentConfig.toolIds;
            // Check if tool is in agent's static configuration
            const hasStaticAccess = agenttoolIds.includes(toolName);
            // If not in static config, check if it's a dynamically loaded tool that the agent should have access to
            const toolExists = this.toolRegistry.getTool(toolName);
            if (!hasStaticAccess && !toolExists) {
                const errorResponse = {
                    jsonrpc: '2.0',
                    id: req.body.id || null,
                    error: {
                        code: -32003,
                        message: `Agent ${agentId} does not have access to tool: ${toolName}`,
                        data: { availableTools: agenttoolIds }
                    }
                };
                res.status(403).json(errorResponse);
                return;
            }
            // For dynamically loaded tools, verify the agent is allowed to use them
            if (!hasStaticAccess && toolExists) {
                // Define agents that have dynamic tool access
                const agentsWithDynamicAccess = ['browser-explorer'];
                if (!agentsWithDynamicAccess.includes(agentId)) {
                    const errorResponse = {
                        jsonrpc: '2.0',
                        id: req.body.id || null,
                        error: {
                            code: -32003,
                            message: `Agent ${agentId} does not have access to tool: ${toolName}`,
                            data: { availableTools: agenttoolIds }
                        }
                    };
                    res.status(403).json(errorResponse);
                    return;
                }
                // Browser Explorer has access to dynamically loaded tools that match its purpose
            }
            if (stream) {
                // Set up Server-Sent Events streaming response
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    'Connection': 'keep-alive',
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': 'Cache-Control',
                });
                try {
                    // Execute tool with streaming callback using typed method
                    const result = await this.toolRegistry.executeToolTyped({
                        name: toolName,
                        arguments: args,
                        context: {
                            userId,
                            chatId,
                            agentId,
                            toolContext: requestToolContext,
                            streamUpdate: (type, data) => {
                                // Send MCP JSON-RPC progress notifications
                                if (progressToken) {
                                    const progressNotification = {
                                        jsonrpc: '2.0',
                                        method: 'notifications/progress',
                                        params: {
                                            progressToken,
                                            progress: data.progress || ((data.completedFiles || 0) / (data.totalFiles || 1)) * 100,
                                            total: data.totalFiles || 100,
                                            message: data.status || data.message || `${type}: Processing...`
                                        }
                                    };
                                    res.write(`data: ${JSON.stringify(progressNotification)}\n\n`);
                                }
                            }
                        }
                    });
                    // Result should already be in MCP format
                    const mcpResult = result;
                    const finalResponse = {
                        jsonrpc: '2.0',
                        id: req.body.id || null,
                        result: mcpResult
                    };
                    // Send final JSON-RPC response in SSE format
                    res.write(`data: ${JSON.stringify(finalResponse)}\n\n`);
                    res.end();
                }
                catch (error) {
                    const errorResponse = {
                        jsonrpc: '2.0',
                        id: req.body.id || null,
                        error: {
                            code: -32000,
                            message: error.message || 'Tool execution failed'
                        }
                    };
                    // Send final JSON-RPC error response in SSE format
                    res.write(`data: ${JSON.stringify(errorResponse)}\n\n`);
                    res.end();
                }
            }
            else {
                // Non-streaming execution using typed method
                const result = await this.toolRegistry.executeToolTyped({
                    name: toolName,
                    arguments: args,
                    context: {
                        userId,
                        chatId,
                        agentId,
                        toolContext: requestToolContext
                    }
                });
                const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
                console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}`);
                // Result should already be in MCP format
                const mcpResult = result;
                // updatedContext handling removed - no longer needed in _meta response
                const response = {
                    jsonrpc: '2.0',
                    id: req.body.id || null,
                    result: mcpResult
                };
                res.json(response);
            }
        }
        catch (error) {
            console.error('Execute tool error:', error);
            // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
            if (error instanceof Error &&
                error.message === 'SCOPE_REQUIRED' &&
                error.scopeError) {
                const scopeError = error.scopeError;
                const errorResponse = {
                    jsonrpc: '2.0',
                    id: req.body.id || null,
                    error: {
                        code: -32004,
                        message: 'Authentication required',
                        data: {
                            requiredScope: scopeError.requiredScope,
                            providerId: scopeError.providerId,
                            authUrl: scopeError.authUrl
                        }
                    }
                };
                res.status(200).json(errorResponse);
                return;
            }
            const errorResponse = {
                jsonrpc: '2.0',
                id: req.body.id || null,
                error: {
                    code: -32000,
                    message: error instanceof Error ? error.message : 'Failed to execute tool'
                }
            };
            res.status(500).json(errorResponse);
        }
    }
    async listAgents(req, res) {
        try {
            const { userId } = req.params;
            // Get all available agents from the default agents configuration
            const allAgents = await this.getAllAgents();
            // Map to the expected format for the frontend
            const agents = allAgents.map(agent => ({
                id: agent.id,
                name: agent.name || agent.id,
                userId,
                description: agent.description,
                model: agent.model,
                tools: agent.toolIds || []
            }));
            res.json({ agents });
        }
        catch (error) {
            console.error('List agents error:', error);
            res.status(500).json({ error: 'Failed to list agents' });
        }
    }
};
exports.AgentManagementService = AgentManagementService;
exports.AgentManagementService = AgentManagementService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(1, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [tool_registry_1.ToolRegistry,
        storage_manager_1.StorageManager])
], AgentManagementService);
