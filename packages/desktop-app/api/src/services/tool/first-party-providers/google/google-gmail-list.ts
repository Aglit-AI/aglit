import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { google } from 'googleapis';
import { GoogleToolBase } from './google-tool-base';

/**
 * Gmail List Messages Tool - Search and list messages from Gmail
 */
export class GmailListTool extends GoogleToolBase {
  protected readonly toolId = 'p1_google_gmail_list_messages';
  protected readonly toolName = 'Gmail List Messages';
  protected readonly toolDescription = 'Search and list messages from Gmail inbox';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/gmail.readonly';

  get shortDescription(): string {
    return 'List Gmail messages';
  }

  get categories(): string[] {
    return ['Google', 'Workspace', 'Cloud'];
  }

  get providerId(): string {
    return 'google';
  }

  public getInputSchema() {
    return {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Gmail search query. Use Gmail search operators like "from:user@example.com", "subject:meeting", "in:inbox", "is:unread", "has:attachment", etc. Leave empty to get recent messages.',
        },
        maxResults: {
          type: 'number',
          description: 'Maximum number of messages to return (default: 10, max: 50)',
        },
        offset: {
          type: 'number',
          description: 'Number of messages to skip (for pagination)',
        },
      },
      required: [],
    };
  }

  public getOutputSchema() {
    return {
      type: 'object',
      properties: {
        messages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Message ID', 'x-type': 'id' },
              threadId: { type: 'string', description: 'Thread ID', 'x-type': 'id' },
              subject: { type: 'string', description: 'Email subject', 'x-type': 'plaintext' },
              from: { type: 'string', description: 'Sender email', 'x-type': 'plaintext' },
              date: { type: 'string', description: 'Date sent', 'x-type': 'plaintext' },
              snippet: { type: 'string', description: 'Message snippet', 'x-type': 'plaintext' },
            },
          },
        },
        totalMessages: { type: 'number', description: 'Total number of messages found' },
      },
      required: ['messages'],
    };
  }

  public async execute(parameters: any, userConnection?: any): Promise<CallToolResult> {
    try {
      const auth = this.createAuthClient(userConnection);
      const gmail = google.gmail({ version: 'v1', auth });

      const maxResults = Math.min(parameters.maxResults || 10, 50);
      const offset = parameters.offset || 0;
      const query = parameters.query || '';

      // Fetch more messages than needed to handle offset
      const fetchSize = Math.min(maxResults + offset, 100);

      const response = await gmail.users.messages.list({
        userId: 'me',
        q: query,
        maxResults: fetchSize,
      });

      const messages = response.data.messages || [];
      const detailedMessages = [];

      // Apply offset and limit
      const messagesToProcess = messages.slice(offset, offset + maxResults);

      for (const message of messagesToProcess) {
        const detail = await gmail.users.messages.get({
          userId: 'me',
          id: message.id!,
        });

        const headers = detail.data.payload?.headers || [];
        const subject = headers.find(h => h.name === 'Subject')?.value || '';
        const from = headers.find(h => h.name === 'From')?.value || '';
        const date = headers.find(h => h.name === 'Date')?.value || '';

        detailedMessages.push({
          id: message.id,
          threadId: message.threadId,
          subject,
          from,
          date,
          snippet: detail.data.snippet,
        });
      }

      return this.createSuccessResult({
        messages: detailedMessages,
        totalMessages: messages.length,
      });
    } catch (error: any) {
      if (error.message === 'SCOPE_REQUIRED') {
        throw error;
      }
      return this.handleGoogleApiError(error);
    }
  }
}

// Export singleton instance
export const gmailListTool = new GmailListTool();
