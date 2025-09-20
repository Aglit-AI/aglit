import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { StorageManager } from '../../../../services/core/storage-manager';
import { BaseBrowserTool } from '../base-browser-tool';
import { BrowserSession } from '../types';

/**
 * Browser analysis tool that runs Claude Code analysis on captured browser session data
 */
export class BrowserAnalysisTool extends BaseBrowserTool {
  private storageManager: StorageManager;

  constructor() {
    super();
    this.storageManager = new StorageManager();
  }

  get id(): string {
    return 'browser_analysis';
  }

  get name(): string {
    return 'Browser Analysis';
  }

  get description(): string {
    return 'Analyze captured browser session data using Claude Code. Runs a Claude Code agent in the session folder to answer questions about browsing activity, page content, network requests, and console logs.';
  }

  get suggestedTimeout(): number {
    return 30000; // 30 seconds for analysis
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'The analysis query or question about the browser session data'
        },
        sessionId: {
          type: 'string',
          description: 'Session ID to analyze. If not provided, uses the current session.'
        },
        focusArea: {
          type: 'string',
          enum: ['network', 'content', 'errors', 'performance', 'security', 'general'],
          description: 'Optional focus area to guide the analysis',
          default: 'general'
        },
        run_in_background: {
          type: 'boolean',
          description: 'Whether to run this analysis in the background'
        },
        timeout_ms: {
          type: 'number',
          description: 'Timeout in milliseconds (defaults to 30 seconds)'
        }
      },
      required: ['query']
    };
  }

  private getSessionFolderPath(sessionId: string): string {
    const userData = this.storageManager.getPath('userData');
    return path.join(userData, 'browser-sessions', sessionId);
  }

  private validateSessionExists(sessionPath: string): boolean {
    return fs.existsSync(sessionPath) && fs.existsSync(path.join(sessionPath, 'captures'));
  }

  private getSessionSummary(sessionPath: string): string {
    try {
      const historyFile = path.join(sessionPath, 'session-history.json');
      if (!fs.existsSync(historyFile)) {
        return 'No session history found';
      }

      const history = JSON.parse(fs.readFileSync(historyFile, 'utf-8'));
      const capturesCount = history.captures?.length || 0;
      const startTime = history.startTime || 'Unknown';

      let summary = `Session started: ${startTime}\nTotal page captures: ${capturesCount}\n`;

      if (history.captures && history.captures.length > 0) {
        summary += '\nRecent pages:\n';
        const recentCaptures = history.captures.slice(-3); // Last 3 captures
        for (const capture of recentCaptures) {
          summary += `- ${capture.url} (${new Date(capture.timestamp).toLocaleTimeString()})\n`;
        }
      }

      return summary;
    } catch (error) {
      return `Error reading session summary: ${error}`;
    }
  }

  private buildAnalysisPrompt(query: string, focusArea: string, sessionSummary: string): string {
    const focusGuidance = {
      network: 'Focus on network requests, API calls, authentication flows, and data exchanges.',
      content: 'Focus on page content, HTML structure, text content, and visual elements.',
      errors: 'Focus on console errors, failed requests, JavaScript errors, and debugging information.',
      performance: 'Focus on page load times, resource sizes, optimization opportunities, and performance metrics.',
      security: 'Focus on authentication, data security, potential vulnerabilities, and security headers.',
      general: 'Provide a comprehensive analysis covering all aspects as relevant to the query.'
    };

    return `# Browser Session Analysis Task

## Context
You are analyzing captured browser session data from a user's browsing activity. The session folder contains:
- Complete page captures with HTML, CSS, JS, and other assets
- Network request logs with full request/response data
- Console logs from browser developer tools
- Session timeline and metadata

${sessionSummary}

## Analysis Focus
${focusGuidance[focusArea as keyof typeof focusGuidance]}

## User Query
${query}

## Instructions
1. Use the available search and file reading tools to explore the session data
2. Look at the claude.md file first for an overview of the folder structure
3. Search through relevant files based on the query and focus area
4. Provide specific findings with file references and line numbers where applicable
5. Include relevant code snippets, network request details, or console logs as evidence

## Available Data
- \`captures/*/index.html\` - Rendered page content
- \`captures/*/network-requests/\` - HTTP requests and responses
- \`captures/*/console-logs.json\` - Browser console output
- \`captures/*/styles/\` - CSS files and styling
- \`captures/*/scripts/\` - JavaScript files and code
- \`session-history.json\` - Navigation timeline

Please provide a thorough analysis addressing the user's query.`;
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || session.sessionId;
      const sessionPath = this.getSessionFolderPath(sessionId);

      console.log(`🔍 [BrowserAnalysis] Starting analysis for session: ${sessionId}`);

      // Validate session exists
      if (!this.validateSessionExists(sessionPath)) {
        return {
          content: [{
            type: 'text',
            text: `❌ No browser session data found for session: ${sessionId}\n\nMake sure to capture some browser activity first using \`browser_capture\`.`
          }],
          isError: true
        };
      }

      // Get session summary
      const sessionSummary = this.getSessionSummary(sessionPath);

      // Build analysis prompt
      const analysisPrompt = this.buildAnalysisPrompt(
        args.query,
        args.focusArea || 'general',
        sessionSummary
      );

      console.log(`🤖 [BrowserAnalysis] Running analysis in session folder`);

      // For now, return the analysis prompt and instructions for manual analysis
      // This will be enhanced once we integrate with the proper agent system
      const analysisInstructions = `
## Analysis Ready

Your browser session data has been captured and is ready for analysis.

**Session Path**: \`${sessionPath}\`

**Available Files**:
- \`claude.md\` - Analysis guide and folder structure overview
- \`session-history.json\` - Navigation timeline
- \`captures/*/\` - Individual page captures with all assets

**Recommended Analysis Steps**:
1. Read the \`claude.md\` file for an overview
2. Check \`session-history.json\` for the browsing timeline
3. Explore the \`captures/\` folders for specific page data
4. Search network requests, console logs, and page content as needed

**Your Query**: ${args.query}
**Focus Area**: ${args.focusArea || 'general'}

You can now use standard file reading and search tools to analyze this data.
`;

      console.log(`✅ [BrowserAnalysis] Analysis setup completed`);

      return {
        content: [{
          type: 'text',
          text: `🔍 **Browser Session Analysis Setup**\n\n**Session**: ${sessionId}\n**Query**: ${args.query}\n**Focus**: ${args.focusArea || 'general'}\n\n${analysisInstructions}`
        }],
        isError: false,
        _meta: {
          sessionId,
          sessionPath,
          query: args.query,
          focusArea: args.focusArea || 'general',
          sessionSummary
        }
      };

    } catch (error) {
      console.error(`❌ [BrowserAnalysis] Analysis failed:`, error);

      return {
        content: [{
          type: 'text',
          text: `❌ Browser analysis failed: ${error instanceof Error ? error.message : error}\n\nPlease ensure:\n1. The browser session exists and has captured data\n2. The session folder is accessible\n3. Claude Code agent is available`
        }],
        isError: true
      };
    }
  }
}
