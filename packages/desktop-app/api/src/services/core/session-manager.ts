import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from './file-storage-manager';
import * as fs from 'fs';
import * as path from 'path';
import { getAgentSessionPath, resolveSessionPath } from '../chat/session-path-resolver';

export interface SessionInitializationOptions {
  agentId: string;
  sessionId: string;
  agentName?: string;
  agentDescription?: string;
  tools?: string[];
}

@singleton()
export class SessionManager {
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    console.log('🔧 [SessionManager] Initialized for managing agent session folders');
  }

  /**
   * Get the full session path for a given agent and session ID
   */
  getSessionPath(
    agentId: string,
    sessionId: string,
    options: { ensureDirectory?: boolean } = {}
  ): string {
    return resolveSessionPath(this.storageManager, {
      agentId,
      sessionId,
      ensureDirectory: options.ensureDirectory ?? true,
    });
  }

  /**
   * Initialize a session folder with documentation files
   * Creates the folder structure and claude.md/agents.md files
   */
  async initializeSession(options: SessionInitializationOptions): Promise<string> {
    const { agentId, sessionId, agentName, agentDescription, tools } = options;

    // New sessions always use canonical storage. Do not scan every legacy agent directory for an
    // identifier that the caller has just generated; that turns session creation into unbounded
    // filesystem discovery as the device accumulates agents and old sessions.
    const sessionPath = getAgentSessionPath(this.storageManager, agentId, sessionId, {
      ensureParent: true,
    });

    console.log(`📁 [SessionManager] Initializing session at: ${sessionPath}`);

    // Ensure session directory exists
    await fs.promises.mkdir(sessionPath, { recursive: true });

    // Generate claude.md if it doesn't exist
    await this.generateClaudeMd(sessionPath, agentId, sessionId);

    // Generate agents.md if it doesn't exist and we have agent info
    if (agentName || agentDescription || tools) {
      await this.generateAgentsMd(sessionPath, {
        agentId,
        agentName,
        agentDescription,
        tools,
      });
    }

    // Auto-start default desktop stream
    // try {
    //   await this.desktopService.ensureDefaultDesktopStream(agentId, sessionId, {
    //     alwaysOn: true,
    //   });
    // } catch (error) {
    //   console.warn(`⚠️ [SessionManager] Failed to auto-start desktop stream:`, error);
    // }

    console.log(`✅ [SessionManager] Session initialized at: ${sessionPath}`);

    return sessionPath;
  }

  /**
   * Generate claude.md file with session analysis guide
   */
  private async generateClaudeMd(
    sessionPath: string,
    agentId: string,
    sessionId: string
  ): Promise<void> {
    const claudeMdPath = path.join(sessionPath, 'claude.md');

    // Only generate if it doesn't exist
    if (fs.existsSync(claudeMdPath)) {
      console.log(`📄 [SessionManager] claude.md already exists at: ${claudeMdPath}`);
      return;
    }

    const guide = `# Session Analysis Guide

## Overview
This folder contains a complete session for agent **${agentId}** with session ID **${sessionId}**.

All browser and terminal interactions are captured in their respective subfolders with full context preservation. Browser captures vary by provider: Playwright sessions include HTML/network assets while desktop-automation sessions only persist the screenshots and metadata returned from tool responses.

## Session Structure

\`\`\`
${sessionPath}/
├── claude.md          # This file - Session overview and analysis guide
├── agents.md          # Agent configuration and capabilities
├── browsers/          # Browser session data (if browser tools were used)
│   └── <browser-id>/  # Provider-specific capture folder (matches tool windowId)
│       ├── history/       # Playwright: page navigation history with full captures
│       ├── network-requests/ # Playwright: HTTP request/response logs
│       ├── screenshots/   # Playwright: page screenshots
│       ├── console-logs/  # Playwright: browser console output
│       └── claude.md      # Playwright: browser-specific analysis guide
└── terminal/          # Terminal session data (if terminal tools were used)
    ├── metadata.json  # Session metadata
    ├── terminal.json  # Multi-key file (command-history, metadata, terminalBacklog)
    ├── commands/      # Individual command executions
    ├── logs/          # Continuous terminal log
    ├── terminalBuffer/ # Interactive input/output
    └── README.md      # Terminal-specific analysis guide
\`\`\`
Replace \`<browser-id>\` with the folder name found under \`browsers/\` (typically the normalized \`windowId\`). Only Playwright sessions populate the nested capture folders.

## Data Access via StorageManager

All session data is stored using the StorageManager service with the following namespace:

**Base Namespace**: \`sessions/${sessionId}\`

### Browser Data
- **Namespace**: \`sessions/${sessionId}/browsers\`
- **Access**: Use \`storageManager.list('sessions/${sessionId}/browsers')\`
- **Note**: Playwright implementations create rich capture folders under \`browsers/<browser-id>/\`. Desktop-automation providers only persist the files referenced in each tool response (screenshots, recordings, etc.).

### Terminal Data
- **Namespace**: \`sessions/${sessionId}/terminal\`
- **Access**: Use \`storageManager.get('sessions/${sessionId}/terminal', 'metadata')\`

## Common Analysis Tasks

### 1. Browser Session Analysis
> The commands below apply to Playwright sessions where \`browsers/<browser-id>/history/\` exists.

\`\`\`bash
# Replace <browser-id> with the folder name under browsers/
ls -la browsers/<browser-id>/history/

# Search network requests for specific API calls
grep -r "api/endpoint" browsers/<browser-id>/history/*/network-requests/

# Find console errors
find browsers/<browser-id>/history -name "console-logs.json" -exec jq '.[] | select(.type == "error")' {} +
\`\`\`

### 2. Terminal Session Analysis
\`\`\`bash
# View full terminal output (untruncated)
jq '.terminalBacklog.content' terminal/terminal.json

# View all commands executed
jq '."command-history"[] | {command, exitCode, duration}' terminal/terminal.json

# Find failed commands
jq '."command-history"[] | select(.exitCode != 0)' terminal/terminal.json

# Review terminal logs chronologically
ls -t terminal/logs/ | head -10
\`\`\`

### 3. Cross-Tool Correlation
- Compare timestamps between browser and terminal activities
- Trace command executions that triggered browser actions
- Identify patterns in agent behavior across tools

## Recommended Workflow

1. **Start with \`agents.md\`** - Understand the agent's purpose and capabilities
2. **Check \`terminal/README.md\`** - If terminal tools were used, get terminal-specific guidance
3. **Review \`browsers/<browser-id>/claude.md\`** - Playwright sessions include per-browser analysis guides
4. **Explore timestamped data** - Use chronological analysis to understand the session flow
5. **Search across folders** - Use grep/find to locate specific interactions

## Session Persistence

- **Working Directory**: When using the aglit CLI in interactive or one-shot mode, this session folder is set as the working directory
- **File Access**: All files written by tools during the session are stored here
- **Context Preservation**: Complete session state is maintained until explicitly cleaned up

## Tips for Claude Code

When analyzing this session:
- Use \`Read\` tool to examine individual files
- Use \`Grep\` tool to search across all session data
- Use \`Bash\` tool with \`jq\` to parse JSON logs
- Check timestamps to understand sequence of events
- Cross-reference browser and terminal data for complete context
`;

    await fs.promises.writeFile(claudeMdPath, guide, 'utf-8');
    console.log(`📄 [SessionManager] Generated claude.md at: ${claudeMdPath}`);
  }

  /**
   * Generate agents.md file with agent configuration
   */
  private async generateAgentsMd(
    sessionPath: string,
    options: {
      agentId: string;
      agentName?: string;
      agentDescription?: string;
      tools?: string[];
    }
  ): Promise<void> {
    const agentsMdPath = path.join(sessionPath, 'agents.md');

    // Only generate if it doesn't exist
    if (fs.existsSync(agentsMdPath)) {
      console.log(`📄 [SessionManager] agents.md already exists at: ${agentsMdPath}`);
      return;
    }

    const { agentId, agentName, agentDescription, tools } = options;

    const agentDoc = `# Agent Configuration

## Agent Information

- **Agent ID**: ${agentId}
- **Agent Name**: ${agentName || 'N/A'}
- **Description**: ${agentDescription || 'No description provided'}

## Available Tools

${tools && tools.length > 0 ? tools.map(tool => `- ${tool}`).join('\n') : 'No tools configured'}

## Session Context

This session was created by the agent **${agentId}** using the aglit CLI.

All tools executed during this session have access to this working directory and can read/write files here.

## Agent Capabilities

Refer to the main agent configuration for detailed information about:
- System prompts and behavior
- Model configuration and parameters
- Tool permissions and restrictions
- Integration settings

## Usage

When working with this agent session:
1. Check \`claude.md\` for overall session structure
2. Review tool outputs in \`browser/\` and \`terminal/\` folders
3. Use this folder as the working directory for file operations
4. All relative paths in tool outputs are relative to this session folder
`;

    await fs.promises.writeFile(agentsMdPath, agentDoc, 'utf-8');
    console.log(`📄 [SessionManager] Generated agents.md at: ${agentsMdPath}`);
  }

  /**
   * Update agents.md with new information (e.g., when tools are added)
   */
  async updateAgentsMd(
    agentId: string,
    sessionId: string,
    updates: {
      agentName?: string;
      agentDescription?: string;
      tools?: string[];
    }
  ): Promise<void> {
    const sessionPath = this.getSessionPath(agentId, sessionId);
    const agentsMdPath = path.join(sessionPath, 'agents.md');

    // If file doesn't exist, create it
    if (!fs.existsSync(agentsMdPath)) {
      await this.generateAgentsMd(sessionPath, {
        agentId,
        ...updates,
      });
      return;
    }

    // For now, regenerate the file (can be enhanced to do partial updates)
    await fs.promises.unlink(agentsMdPath);
    await this.generateAgentsMd(sessionPath, {
      agentId,
      ...updates,
    });

    console.log(`📄 [SessionManager] Updated agents.md at: ${agentsMdPath}`);
  }
}
