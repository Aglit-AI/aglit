import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { google } from 'googleapis';
import { GoogleToolBase } from './google-tool-base';

/**
 * Gmail Send Message Tool - Send email messages via Gmail
 */
export class GmailSendTool extends GoogleToolBase {
  protected readonly toolId = 'p1_google_gmail_send_message';
  protected readonly toolName = 'Gmail Send Message';
  protected readonly toolDescription = 'Send email messages via Gmail';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/gmail.send';
  protected readonly autoExecute = false; // Write operation requires approval

  get shortDescription(): string {
    return 'Send Gmail messages';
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
        to: {
          type: 'string',
          description: 'Recipient email address (required)',
        },
        subject: {
          type: 'string',
          description: 'Email subject (required)',
        },
        body: {
          type: 'string',
          description: 'Email body content (required)',
        },
        cc: {
          type: 'string',
          description: 'CC recipients (comma-separated email addresses)',
        },
        bcc: {
          type: 'string',
          description: 'BCC recipients (comma-separated email addresses)',
        },
      },
      required: ['to', 'subject', 'body'],
    };
  }

  public getOutputSchema() {
    return {
      type: 'object',
      properties: {
        success: { type: 'boolean', description: 'Whether the email was sent successfully' },
        messageId: { type: 'string', description: 'Gmail message ID', 'x-type': 'id' },
        threadId: { type: 'string', description: 'Gmail thread ID', 'x-type': 'id' },
        to: { type: 'string', description: 'Recipient email', 'x-type': 'plaintext' },
        cc: { type: 'string', description: 'CC recipients', 'x-type': 'plaintext' },
        bcc: { type: 'string', description: 'BCC recipients', 'x-type': 'plaintext' },
        subject: { type: 'string', description: 'Email subject', 'x-type': 'plaintext' },
        body: { type: 'string', description: 'Email body', 'x-type': 'plaintext' },
      },
      required: ['success', 'messageId', 'to', 'subject'],
    };
  }

  public async execute(parameters: any, userConnection?: any): Promise<CallToolResult> {
    try {
      const auth = this.createAuthClient(userConnection);
      const gmail = google.gmail({ version: 'v1', auth });

      // Validate required parameters
      if (!parameters.to) {
        throw new Error('Recipient email address (to) is required');
      }
      if (!parameters.subject) {
        throw new Error('Email subject is required');
      }
      if (!parameters.body) {
        throw new Error('Email body is required');
      }

      // Create the message
      let message = '';
      message += `To: ${parameters.to}\r\n`;
      if (parameters.cc) message += `Cc: ${parameters.cc}\r\n`;
      if (parameters.bcc) message += `Bcc: ${parameters.bcc}\r\n`;
      message += `Subject: ${parameters.subject}\r\n`;
      message += '\r\n';

      // Convert escaped newlines to actual newlines in the email body
      const bodyContent = parameters.body || '';
      const formattedBody =
        typeof bodyContent === 'string' ? bodyContent.replace(/\\n/g, '\n') : bodyContent;
      message += formattedBody;

      // Encode the message
      const encodedMessage = Buffer.from(message)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

      const response = await gmail.users.messages.send({
        userId: 'me',
        requestBody: {
          raw: encodedMessage,
        },
      });

      const result = {
        success: true,
        messageId: response.data.id,
        threadId: response.data.threadId,
        to: parameters.to,
        cc: parameters.cc,
        bcc: parameters.bcc,
        subject: parameters.subject,
        body: parameters.body,
      };

      return this.createSuccessResult(result);
    } catch (error: any) {
      if (error.message === 'SCOPE_REQUIRED') {
        throw error;
      }
      return this.handleGoogleApiError(error);
    }
  }
}

// Export singleton instance
export const gmailSendTool = new GmailSendTool();
