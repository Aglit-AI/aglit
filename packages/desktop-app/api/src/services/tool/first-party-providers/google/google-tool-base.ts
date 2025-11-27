import { CallToolResult, TextContent } from '@modelcontextprotocol/sdk/types.js';
import { google } from 'googleapis';
import { ProviderTool, deriveProviderMetadata } from '../../tool-provider-types';

/**
 * Abstract base class for Google tools providing common functionality
 */
export abstract class GoogleToolBase {
  name = 'Google Tools';
  requiresAuth = true;
  protected abstract readonly toolId: string;
  protected abstract readonly toolName: string;
  protected abstract readonly toolDescription: string;
  protected abstract readonly requiredScope: string;

  /**
   * Default autoExecute setting - read tools should be true, write tools should be false
   * Override in specific tools to change this behavior
   */
  protected readonly autoExecute: boolean = true;

  /**
   * Create authenticated Google API client
   */
  protected createAuthClient(userConnection?: any): any {
    if (!userConnection?.tokens) {
      throw this.createScopeRequiredError();
    }

    const auth = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );

    auth.setCredentials({
      access_token: userConnection.tokens.accessToken,
      refresh_token: userConnection.tokens.refreshToken,
    });

    return auth;
  }

  /**
   * Create MCP success response with structured data
   */
  protected createSuccessResult(data: any): CallToolResult {
    // Return standard format - MCP server will handle Claude Desktop formatting

    if (Array.isArray(data) && data.length > 0) {
      // For arrays, return formatted text
      const markdownText = `### Items (${data.length})\n\nFound ${data.length} items`;

      return {
        content: [
          {
            type: 'text',
            text: markdownText,
          },
        ],
        is_error: false,
        structuredContent: { items: data },
        _meta: {
          toolResult: data,
          toolName: this.toolId,
        },
      };
    }

    if (data && typeof data === 'object' && data.files) {
      // Handle {files: [...]} structure with markdown formatting
      let markdownText = `### Google Drive (${data.files.length} item${data.files.length === 1 ? '' : 's'})\n\n`;

      // Add each file with markdown formatting
      data.files.slice(0, 10).forEach((file: any, index: number) => {
        const fileIcon = this.getFileIcon(file.mimeType);
        const fileSize = file.size
          ? Math.round(parseInt(file.size) / 1024) + ' KB'
          : 'Unknown size';
        const modified = file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : '';
        const owner = file.owners?.[0]?.displayName || 'Unknown';

        markdownText += `${index + 1}. ${fileIcon} **${file.name || 'Unnamed file'}**\n`;
        markdownText += `   📊 Size: ${fileSize} | 📅 Modified: ${modified} | 👤 Owner: ${owner}\n`;
        if (file.driveUrl) {
          markdownText += `   🔗 [Open in Google Drive](${file.driveUrl})\n`;
        }
        markdownText += `\n`;
      });

      if (data.files.length > 10) {
        markdownText += `*... and ${data.files.length - 10} more files*\n`;
      }

      return {
        content: [
          {
            type: 'text',
            text: markdownText,
          },
        ],
        is_error: false,
        structuredContent: data.files, // Keep for web UI compatibility
        _meta: {
          toolResult: data,
          toolName: this.toolId,
          contentType: 'file_list',
        },
      };
    }

    if (data && typeof data === 'object' && data.messages) {
      // Handle {messages: [...]} structure with markdown formatting
      let markdownText = `### Gmail Messages (${data.messages.length} item${data.messages.length === 1 ? '' : 's'})\n\n`;

      // Add each message with markdown formatting
      data.messages.slice(0, 10).forEach((msg: any, index: number) => {
        const subject = msg.subject || '(No Subject)';
        const from = msg.from || 'Unknown sender';
        const date = msg.date ? new Date(msg.date).toLocaleDateString() : '';
        const snippet = msg.snippet ? msg.snippet.substring(0, 150) : '';

        markdownText += `${index + 1}. 📧 **${subject}**\n`;
        markdownText += `   👤 From: ${from} | 📅 Date: ${date}\n`;
        if (snippet) {
          markdownText += `   💬 "${snippet}${snippet.length >= 150 ? '...' : ''}"\n`;
        }
        markdownText += `\n`;
      });

      if (data.messages.length > 10) {
        markdownText += `*... and ${data.messages.length - 10} more messages*\n`;
      }

      return {
        content: [
          {
            type: 'text',
            text: markdownText,
          },
        ],
        is_error: false,
        structuredContent: data.messages, // Keep for web UI compatibility
        _meta: {
          toolResult: data,
          toolName: this.toolId,
          contentType: 'message_list',
        },
      };
    }

    // Fallback for other data types
    return {
      content: [
        {
          type: 'text',
          text: `### Tool Result\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``,
        },
      ],
      is_error: false,
      structuredContent: data,
      _meta: {
        toolResult: data,
        toolName: this.toolId,
      },
    };
  }

  /**
   * Get file icon based on MIME type
   */
  private getFileIcon(mimeType: string): string {
    if (!mimeType) return '📄';
    if (mimeType.includes('document')) return '📝';
    if (mimeType.includes('spreadsheet')) return '📊';
    if (mimeType.includes('presentation')) return '📽️';
    if (mimeType.includes('pdf')) return '📕';
    if (mimeType.includes('image')) return '🖼️';
    if (mimeType.includes('video')) return '🎬';
    if (mimeType.includes('audio')) return '🎵';
    if (mimeType.includes('folder')) return '📁';
    return '📄';
  }

  /**
   * Create MCP error response
   */
  protected createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: error,
    };

    return {
      content: [content],
      is_error: true,
      _meta: meta,
    };
  }

  /**
   * Create SCOPE_REQUIRED error for OAuth
   */
  protected createScopeRequiredError(): Error {
    const scopeError = new Error('SCOPE_REQUIRED');
    (scopeError as any).scopeError = {
      requiredScope: this.requiredScope,
      providerId: 'google',
      message: `This tool requires Google ${this.getServiceName()} access.`,
    };
    return scopeError;
  }

  /**
   * Handle Google API errors with proper MCP format
   */
  protected handleGoogleApiError(error: any): CallToolResult {
    console.error(`📧 ${this.toolName} error:`, error);

    if (error.code === 401 || error.code === 403) {
      throw this.createScopeRequiredError();
    }

    if (error.code === 404) {
      return this.createErrorResult('Resource not found');
    }

    if (error.code === 400) {
      const isParamError =
        error.message?.includes('Invalid value') ||
        error.message?.includes('pageSize') ||
        error.message?.includes('parameter');

      if (isParamError) {
        return this.createErrorResult(`Invalid parameters: ${error.message}`, {
          errorType: 'parameter_error',
        });
      }
    }

    return this.createErrorResult(
      `${this.getServiceName()} API error: ${error.message || 'Unknown error'}`,
      { errorType: 'api_error', code: error.code }
    );
  }

  /**
   * Get service name for error messages
   */
  protected getServiceName(): string {
    if (this.toolId.includes('drive')) return 'Drive';
    if (this.toolId.includes('calendar')) return 'Calendar';
    if (this.toolId.includes('gmail')) return 'Gmail';
    return 'Google';
  }

  /**
   * Generate signed download URL for Google Drive files
   */
  protected generateSignedDownloadUrl(auth: any, fileId: string, _fileName?: string): string {
    try {
      const accessToken = auth.credentials?.access_token;
      if (!accessToken) {
        return `https://drive.google.com/uc?export=download&id=${fileId}`;
      }
      return `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&access_token=${accessToken}`;
    } catch (error) {
      return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
  }

  /**
   * Generate signed preview URL for Google Drive files
   */
  protected generateSignedPreviewUrl(auth: any, fileId: string, _fileName?: string): string {
    try {
      const accessToken = auth.credentials?.access_token;
      if (!accessToken) {
        return `https://drive.google.com/file/d/${fileId}/preview`;
      }

      // Use the same default port as the Express server (8081)
      const serverPort = process.env.SERVER_PORT || '8081';
      const serverHost = process.env.SERVER_HOST || 'localhost';
      return `http://${serverHost}:${serverPort}/proxy/preview/google/${fileId}?access_token=${accessToken}&user_id=default-user`;
    } catch (error) {
      return `https://drive.google.com/file/d/${fileId}/preview`;
    }
  }

  /**
   * Abstract method that each tool must implement
   */
  public abstract execute(parameters: any, userConnection?: any): Promise<CallToolResult>;

  /**
   * Get tool definition for registration
   */
  public getToolDefinition() {
    return {
      id: this.toolId,
      name: this.toolName,
      description: this.toolDescription,
      shortDescription:
        this.toolDescription.length > 100
          ? this.toolDescription.substring(0, 97) + '...'
          : this.toolDescription,
      categories: ['google'],
      providerId: 'p1',
      requiresAuth: true,
      autoExecute: this.autoExecute,
      inputSchema: this.getInputSchema(),
      outputSchema: this.getOutputSchema(),
      execute: this.execute.bind(this),
    };
  }

  /**
   * Abstract method for input schema - each tool defines its own
   */
  public abstract getInputSchema(): any;

  /**
   * Abstract method for output schema - each tool defines its own
   */
  public abstract getOutputSchema(): any;

  /**
   * Get single tool as array for ToolProvider interface
   */
  public getTools(): ProviderTool[] {
    const toolDef = this.getToolDefinition();
    const { providerType, providerName } = deriveProviderMetadata(toolDef.id);
    return [
      {
        ...toolDef,
        id: toolDef.id,
        name: toolDef.id,
        displayName: toolDef.name,
        shortDescription:
          toolDef.description.length > 100
            ? toolDef.description.substring(0, 97) + '...'
            : toolDef.description,
        categories: ['google'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: true,
      },
    ];
  }

  /**
   * Execute tool by name for ToolProvider interface
   */
  public async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any
  ): Promise<CallToolResult> {
    if (toolName !== this.toolId) {
      throw new Error(`Unknown tool: ${toolName}`);
    }
    return await this.execute(args, userConnection);
  }
}
