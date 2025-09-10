import { google } from 'googleapis';
import { CallToolResult, TextContent } from '@modelcontextprotocol/sdk/types.js';
import { Tool, ToolProvider, ToolExecutionContext } from '../../../tool-registry.js';

/**
 * Abstract base class for Google tools providing common functionality
 */
export abstract class GoogleToolBase implements ToolProvider {
  name = 'Google Tools';
  requiresAuth = true;
  protected abstract readonly toolId: string;
  protected abstract readonly toolName: string;
  protected abstract readonly toolDescription: string;
  protected abstract readonly requiredScope: string;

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
    // Create human-readable summary for the model
    const summaryText = this.createDataSummary(data);
    
    const content: TextContent = {
      type: 'text',
      text: summaryText
    };

    return {
      content: [content],
      isError: false,
      structuredContent: data, // MCP structured output matching outputSchema
      _meta: {
        toolResult: data, // Structured data for UI rendering (backward compatibility)
        toolName: this.toolId // Tool name for frontend rendering
      }
    };
  }

  /**
   * Create MCP error response
   */
  protected createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: error
    };

    return {
      content: [content],
      isError: true,
      _meta: meta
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
   * Create human-readable data summary for the model
   */
  protected createDataSummary(data: any): string {
    if (Array.isArray(data)) {
      if (data.length === 0) return 'No items found.';
      
      // Check if it's Google Drive files
      if (data[0]?.id && data[0]?.name && data[0]?.mimeType) {
        return `Found ${data.length} files: ${data.slice(0, 3).map(f => f.name).join(', ')}${data.length > 3 ? ' and more...' : ''}`;
      }
      
      // Check if it's calendar events
      if (data[0]?.summary && data[0]?.start) {
        return `Found ${data.length} events: ${data.slice(0, 3).map(e => e.summary).join(', ')}${data.length > 3 ? ' and more...' : ''}`;
      }
      
      // Check if it's Gmail messages
      if (data[0]?.id && data[0]?.snippet) {
        return `Found ${data.length} messages: ${data.slice(0, 3).map(m => m.subject || 'No subject').join(', ')}${data.length > 3 ? ' and more...' : ''}`;
      }
      
      return `Found ${data.length} items.`;
    }
    
    if (data && typeof data === 'object') {
      if (data.messageId) return `Email sent successfully (ID: ${data.messageId})`;
      if (data.fileId) return `File operation completed: ${data.fileName || data.fileId}`;
      if (data.files) return `Found ${data.files.length} files`;
    }
    
    return JSON.stringify(data);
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
      const isParamError = error.message?.includes('Invalid value') || 
                          error.message?.includes('pageSize') ||
                          error.message?.includes('parameter');

      if (isParamError) {
        return this.createErrorResult(
          `Invalid parameters: ${error.message}`,
          { errorType: 'parameter_error' }
        );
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
  protected generateSignedDownloadUrl(auth: any, fileId: string, fileName?: string): string {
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
  protected generateSignedPreviewUrl(auth: any, fileId: string, fileName?: string): string {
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
      category: this.getServiceName().toLowerCase(),
      providerId: 'google',
      requiresAuth: true,
      inputSchema: this.getInputSchema(),
      outputSchema: this.getOutputSchema(),
      execute: this.execute.bind(this)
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
  public getTools(): Tool[] {
    return [this.getToolDefinition()];
  }

  /**
   * Execute tool by name for ToolProvider interface
   */
  public async executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<any> {
    if (toolName !== this.toolId) {
      throw new Error(`Unknown tool: ${toolName}`);
    }
    return await this.execute(args, userConnection);
  }
}
