/**
 * Google Workspace Provider
 * Unified provider for all Google services with standardized setup system
 */

import {
  CallToolResult,
  OAuthSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
} from '@aglit-ai/types';
import { singleton } from 'tsyringe';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { GoogleAuthProvider } from './google-auth';
import { googleDriveListTool } from './google-drive-list';
import { googleDriveReadTool } from './google-drive-read';
import { gmailListTool } from './google-gmail-list';
import { gmailSendTool } from './google-gmail-send';

@singleton()
export class GoogleProvider {
  name = 'google-workspace';
  requiresAuth = true;

  private googleTools = new Map<string, any>();
  private authProvider?: GoogleAuthProvider;

  constructor() {
    // Register all Google tools
    this.googleTools.set(googleDriveListTool.getToolDefinition().id, googleDriveListTool);
    this.googleTools.set(googleDriveReadTool.getToolDefinition().id, googleDriveReadTool);
    this.googleTools.set(gmailListTool.getToolDefinition().id, gmailListTool);
    this.googleTools.set(gmailSendTool.getToolDefinition().id, gmailSendTool);

    console.log('🔧 [GOOGLE-PROVIDER] Initialized with comprehensive Google Workspace tools');
  }

  getTools(): ProviderTool[] {
    const tools: ProviderTool[] = [];

    // Convert each Google tool to the Tool interface
    for (const toolInstance of this.googleTools.values()) {
      const toolDefinition = toolInstance.getToolDefinition();
      const { providerType, providerName } = deriveProviderMetadata(toolDefinition.id);

      tools.push({
        id: toolDefinition.id,
        name: toolDefinition.id,
        displayName: toolDefinition.name,
        description: toolDefinition.description,
        shortDescription:
          toolDefinition.description.length > 100
            ? toolDefinition.description.substring(0, 97) + '...'
            : toolDefinition.description,
        categories: ['Google Workspace'],
        providerId: providerType,
        providerType,
        providerName,
        inputSchema: toolDefinition.inputSchema,
        outputSchema: toolDefinition.outputSchema,
        requiresAuth: true,
        autoExecute: toolDefinition.autoExecute,
      });
    }

    return tools;
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolInstance = this.googleTools.get(toolName);

    if (!toolInstance) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown Google tool: ${toolName}`,
          },
        ],
        isError: true,
      };
    }

    if (!userConnection || !userConnection.tokens) {
      return {
        content: [
          {
            type: 'text',
            text: `Google authentication required for ${toolName}. Please authenticate with your Google account first.`,
          },
        ],
        isError: true,
        _meta: {
          error: 'AUTHENTICATION_REQUIRED',
          authRequired: true,
          provider: 'google',
        },
      };
    }

    try {
      console.log(`🔧 [GOOGLE-PROVIDER] Executing tool: ${toolName}`);
      return await toolInstance.execute(args, userConnection);
    } catch (error) {
      console.error(`❌ [GOOGLE-PROVIDER] Tool execution failed: ${toolName}`, error);

      return {
        content: [
          {
            type: 'text',
            text: `Google tool execution failed: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          toolName,
          provider: this.name,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  // Setup system implementation
  getSetupConfig(): OAuthSetupConfig {
    return {
      type: 'oauth',
      name: 'Google Workspace',
      description: 'OAuth authentication for comprehensive Google Workspace access',
      guide: `I'll guide you through setting up Google OAuth credentials for comprehensive Google Workspace access. You'll need:

**Prerequisites:**
- A Google account (personal or workspace)
- Access to Google Cloud Console (I can help you navigate this)
- A Google Cloud Project (I can help you create one if needed)
- 5-10 minutes to complete the setup

**What you'll get access to:**
- Gmail: Read, send, organize emails and manage labels
- Google Drive: Access, read, and manage files and folders
- Google Calendar: View and manage events and calendars
- Google Contacts: Access your contacts and directory
- Google Docs, Sheets, Slides: Read and edit documents
- Google Meet: Create and manage meeting spaces

**The setup process:**
1. Create or select a Google Cloud Project
2. Enable the necessary Google APIs (Gmail, Drive, Calendar, etc.)
3. Create OAuth 2.0 credentials with the correct scopes
4. Configure the redirect URI for this application
5. Test the connection with a simple API call

I can walk you through each step and help troubleshoot any issues that arise.`,
      scopes: [
        // User info
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',

        // Gmail - full access
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.labels',

        // Drive - comprehensive access
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/drive.metadata',

        // Calendar - full access
        'https://www.googleapis.com/auth/calendar',
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/calendar.events',

        // Contacts
        'https://www.googleapis.com/auth/contacts',
        'https://www.googleapis.com/auth/contacts.readonly',
        'https://www.googleapis.com/auth/contacts.other.readonly',
        'https://www.googleapis.com/auth/directory.readonly',

        // Docs, Sheets, Slides
        'https://www.googleapis.com/auth/documents',
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/presentations',

        // Google Meet
        'https://www.googleapis.com/auth/meetings.space.created',
        'https://www.googleapis.com/auth/meetings.space.readonly',
      ],
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      autoRefresh: true,
      troubleshootingSteps: [
        'Verify Google Cloud Project has the required APIs enabled',
        'Check OAuth consent screen is configured correctly',
        'Ensure redirect URI matches exactly (including http vs https)',
        'Verify OAuth client credentials are correct',
        'Check if scopes are approved in OAuth consent screen',
        'Try using an incognito browser window for authentication',
      ],
    };
  }

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
    try {
      // Check if OAuth provider is configured
      const hasCredentials = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

      if (!hasCredentials) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: [
            'Google OAuth credentials not configured. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables.',
          ],
        };
      }

      // Check if user has authenticated (requires context with userId)
      let isAuthenticated = false;
      const connectionInfo: Record<string, any> = {};

      if (context?.userId) {
        // This would check the OAuth manager for existing connections
        // For now, we'll assume not authenticated without actual connection check
        isAuthenticated = false;
      }

      return {
        isConfigured: hasCredentials,
        isAuthenticated,
        lastChecked: new Date(),
        capabilities: [
          'Gmail API access',
          'Google Drive API access',
          'Google Calendar API access',
          'Google Contacts API access',
          'Google Docs/Sheets/Slides API access',
          'Google Meet API access',
        ],
        connectionInfo,
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown setup check error'],
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'Google OAuth credentials not configured',
          errors: [
            'Please configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables',
          ],
          nextSteps: [
            'Create a Google Cloud Project',
            'Enable Google APIs (Gmail, Drive, Calendar, etc.)',
            'Create OAuth 2.0 credentials',
            'Set environment variables GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET',
            'Configure redirect URI in Google Cloud Console',
          ],
          status,
        };
      }

      // Initialize auth provider if not already done
      if (!this.authProvider && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        this.authProvider = new GoogleAuthProvider(
          process.env.GOOGLE_CLIENT_ID,
          process.env.GOOGLE_CLIENT_SECRET,
          process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8081/mcp/auth/google/callback'
        );
      }

      return {
        success: true,
        message: 'Google provider setup initiated successfully',
        nextSteps: [
          'Click the authentication link to connect your Google account',
          'Grant permissions for the requested scopes',
          'Return to the application to complete setup',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to initiate Google setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const { authCode, state } = params;

      if (!authCode) {
        return {
          success: false,
          message: 'Authorization code required to complete setup',
          errors: ['Missing authorization code from OAuth callback'],
          status: await this.checkSetupStatus(context),
        };
      }

      if (!this.authProvider) {
        return {
          success: false,
          message: 'Google auth provider not initialized',
          errors: ['Setup must be initiated first'],
          status: await this.checkSetupStatus(context),
        };
      }

      // Exchange authorization code for tokens
      const tokenData = await this.authProvider.exchangeCodeForToken(authCode);

      // Test the connection with a simple API call
      // This would typically be done through the OAuth manager
      // For now, we'll assume success if we got tokens

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message:
          'Google Workspace setup completed successfully! You now have access to Gmail, Drive, Calendar, and other Google services.',
        status: {
          ...status,
          isAuthenticated: true,
          connectionInfo: {
            scopes: tokenData.scopes,
            expiresAt: tokenData.expiresAt,
          },
        },
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown setup completion error';
      return {
        success: false,
        message: `Failed to complete Google setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Clear any cached auth provider
      this.authProvider = undefined;

      // This would typically revoke tokens through the OAuth manager
      // For now, we'll just reset local state

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'Google Workspace setup has been reset. You will need to re-authenticate.',
        status: {
          ...status,
          isAuthenticated: false,
          connectionInfo: {},
        },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset Google setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }
}
