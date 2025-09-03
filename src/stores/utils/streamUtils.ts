import { ProposedTool as ProposedAction } from '../../components/chat/ToolProposal';

export class StreamUtils {
  // Parse tool calls from AI response text
  static parseToolCallsFromText(content: string): Array<{ name: string; arguments: any }> {
    const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
    let match;
    const parsedToolCalls: any[] = [];
    
    while ((match = toolCallPattern.exec(content)) !== null) {
      try {
        const toolCall = JSON.parse(match[1].trim());
        if (toolCall.name && toolCall.arguments) {
          parsedToolCalls.push({
            name: toolCall.name,
            arguments: toolCall.arguments
          });
        }
      } catch (e) {
        console.log('Failed to parse tool call from message:', match[1]);
      }
    }
    
    return parsedToolCalls;
  }

  // Convert tool calls to action proposals
  static createActionProposals(toolCalls: Array<{ name: string; arguments: any }>): ProposedAction[] {
    return toolCalls.map((toolCall, index) => ({
      id: `${toolCall.name}_${index}_${this.hashString(JSON.stringify(toolCall.arguments || {}))}`,
      tool: toolCall.name,
      arguments: toolCall.arguments || {},
      description: `Execute ${toolCall.name} with arguments: ${JSON.stringify(toolCall.arguments || {})}`,
      status: 'pending' as const
    }));
  }

  // Create a simple hash of a string for consistent ID generation
  static hashString(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash).toString(36).substr(0, 6);
  }

  // Clean tool_use tags from content
  static cleanToolUseTags(content: string): string {
    return content.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '').trim();
  }

  // Extract email addresses from header value
  static extractEmailsFromHeader(headerValue: string): string[] {
    const recipients = headerValue.split(',').map(r => r.trim());
    const emails: string[] = [];
    
    for (const recipient of recipients) {
      const emailMatch = recipient.match(/<(.+?)>/) || recipient.match(/([^\s<>]+@[^\s<>]+)/);
      if (emailMatch) {
        emails.push(emailMatch[1] || emailMatch[0]);
      }
    }
    
    return emails;
  }
}