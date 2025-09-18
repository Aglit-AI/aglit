"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.gmailListTool = exports.GmailListTool = void 0;
const googleapis_1 = require("googleapis");
const google_tool_base_1 = require("./google-tool-base");
/**
 * Gmail List Messages Tool - Search and list messages from Gmail
 */
class GmailListTool extends google_tool_base_1.GoogleToolBase {
    constructor() {
        super(...arguments);
        this.toolId = 'gmail_list_messages';
        this.toolName = 'Gmail List Messages';
        this.toolDescription = 'Search and list messages from Gmail inbox';
        this.requiredScope = 'https://www.googleapis.com/auth/gmail.readonly';
    }
    getInputSchema() {
        return {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: 'Gmail search query. Use Gmail search operators like "from:user@example.com", "subject:meeting", "in:inbox", "is:unread", "has:attachment", etc. Leave empty to get recent messages.'
                },
                maxResults: {
                    type: 'number',
                    description: 'Maximum number of messages to return (default: 10, max: 50)'
                },
                offset: {
                    type: 'number',
                    description: 'Number of messages to skip (for pagination)'
                }
            },
            required: []
        };
    }
    getOutputSchema() {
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
                            snippet: { type: 'string', description: 'Message snippet', 'x-type': 'plaintext' }
                        }
                    }
                },
                totalMessages: { type: 'number', description: 'Total number of messages found' }
            },
            required: ['messages']
        };
    }
    async execute(parameters, userConnection) {
        try {
            const auth = this.createAuthClient(userConnection);
            const gmail = googleapis_1.google.gmail({ version: 'v1', auth });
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
                    id: message.id,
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
                totalMessages: messages.length
            });
        }
        catch (error) {
            if (error.message === 'SCOPE_REQUIRED') {
                throw error;
            }
            return this.handleGoogleApiError(error);
        }
    }
}
exports.GmailListTool = GmailListTool;
// Export singleton instance
exports.gmailListTool = new GmailListTool();
