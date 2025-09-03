import { google } from 'googleapis';

export class GmailService {
  async listMessages(auth: any, args: Record<string, any>): Promise<any> {
    try {
      const gmail = google.gmail({ version: 'v1', auth });

      const maxResults = args.maxResults || 10;
      const offset = args.offset || 0;

      // Fetch more messages than needed to handle offset
      const fetchSize = Math.min(maxResults + offset, 100);
      console.log(
        `📧 Fetching ${fetchSize} messages to handle offset ${offset} and return ${maxResults} results`
      );

      const response = await gmail.users.messages.list({
        userId: 'me',
        q: args.query || '',
        maxResults: fetchSize,
      });

      const messages = response.data.messages || [];
      const detailedMessages = [];

      // Apply offset and limit
      const messagesToProcess = messages.slice(offset, offset + maxResults);
      console.log(
        `📧 Processing ${messagesToProcess.length} messages after applying offset ${offset}`
      );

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

      return detailedMessages;
    } catch (error: any) {
      console.error('📧 Gmail List API error:', error);

      // Check for authentication errors first
      if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
        return {
          success: false,
          error: 'Authentication required. Please re-authenticate with Google to access Gmail.',
          errorType: 'auth',
          needsAuth: true,
        };
      }

      if (error.code === 400) {
        return {
          success: false,
          error: 'Invalid Gmail list parameters.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google',
          },
        };
      }

      if (error.code === 401 || error.code === 403) {
        return {
          success: false,
          error: 'Gmail authentication failed. Please re-authenticate.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google',
          },
        };
      }

      throw error;
    }
  }

  async sendMessage(auth: any, args: Record<string, any>): Promise<any> {
    try {
      const gmail = google.gmail({ version: 'v1', auth });

      // Create the message
      let message = '';
      message += `To: ${args.to}\r\n`;
      if (args.cc) message += `Cc: ${args.cc}\r\n`;
      if (args.bcc) message += `Bcc: ${args.bcc}\r\n`;
      message += `Subject: ${args.subject}\r\n`;
      message += '\r\n';
      // Convert escaped newlines to actual newlines in the email body
      const bodyContent = args.body || '';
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

      console.log('📧 Gmail send response:', response.data);

      return {
        success: true,
        messageId: response.data.id,
        threadId: response.data.threadId,
        to: args.to,
        cc: args.cc,
        bcc: args.bcc,
        subject: args.subject,
        body: args.body,
      };
    } catch (error: any) {
      console.error('📧 Gmail Send API error:', error);

      if (error.code === 400) {
        return {
          success: false,
          error: 'Invalid email parameters. Check recipient addresses and content.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google',
          },
        };
      }

      if (error.code === 401 || error.code === 403) {
        return {
          success: false,
          error: 'Gmail send authentication failed. Please re-authenticate.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google',
          },
        };
      }

      throw error;
    }
  }
}
