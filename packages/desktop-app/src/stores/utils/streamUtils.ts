import jsonic from 'jsonic';

import { ProposedTool as ProposedAction } from '../../components/chat/ToolProposal';

export class StreamUtils {
  // Parse tool calls from AI response text
  static parseToolCallsFromText(content: string): Array<{ name: string; arguments: any }> {
    const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
    let match;
    const parsedToolCalls: any[] = [];
    const malformedToolCalls: any[] = [];

    while ((match = toolCallPattern.exec(content)) !== null) {
      try {
        const toolCallText = match[1].trim();

        // Use jsonic which can handle unquoted strings and variable references
        const toolCall = jsonic(toolCallText);

        if (toolCall.name && toolCall.arguments) {
          parsedToolCalls.push({
            name: toolCall.name,
            arguments: toolCall.arguments,
          });
        } else {
          // Track malformed tool calls for debugging
          malformedToolCalls.push({
            originalText: toolCallText,
            parsed: toolCall,
            issue: !toolCall.name ? 'missing or empty name field' : 'missing arguments field'
          });
          console.warn('🚨 [MALFORMED-TOOL] Found malformed tool call:', {
            originalText: toolCallText,
            parsed: toolCall,
            issue: !toolCall.name ? 'missing or empty name field' : 'missing arguments field'
          });
        }
      } catch (e) {
        console.warn('Failed to parse tool call from message:', {
          originalText: match[1],
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    // Log summary if we found malformed tool calls
    if (malformedToolCalls.length > 0) {
      console.error(`🚨 [MALFORMED-TOOLS] Found ${malformedToolCalls.length} malformed tool calls out of ${parsedToolCalls.length + malformedToolCalls.length} total. Model may need correction.`);
    }

    return parsedToolCalls;
  }

  // Check if content has malformed tool calls that need correction
  static hasMalformedToolCalls(content: string): boolean {
    const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
    let match;

    while ((match = toolCallPattern.exec(content)) !== null) {
      try {
        const toolCallText = match[1].trim();
        const toolCall = jsonic(toolCallText);
        
        // Check if tool call is malformed (missing or empty name/arguments)
        if (!toolCall.name || !toolCall.arguments) {
          return true;
        }
      } catch (e) {
        return true; // If we can't parse it, it's malformed
      }
    }

    return false;
  }

  // Convert tool calls to action proposals
  static createActionProposals(
    toolCalls: Array<{ name: string; arguments: any }>
  ): ProposedAction[] {
    return toolCalls.map((toolCall, index) => {
      // Create a user-friendly description without showing raw JSON/variables
      const toolDisplayName = toolCall.name
        .replace(/_/g, ' ')
        .replace(/^google /, '')
        .replace(/^microsoft /, '')
        .replace(/\b\w/g, l => l.toUpperCase());

      let description = `Execute ${toolDisplayName}`;

      // Add specific context for common tools without showing raw arguments
      const args = toolCall.arguments || {};
      if (toolCall.name.includes('gmail_send') || toolCall.name.includes('send')) {
        const recipient = args.to || args.recipient;
        if (recipient && typeof recipient === 'string' && !recipient.includes('${')) {
          description += ` to ${recipient}`;
        }
      } else if (toolCall.name.includes('drive_read') || toolCall.name.includes('read')) {
        const fileCount = Array.isArray(args.fileIds) ? args.fileIds.length : args.fileId ? 1 : 0;
        if (fileCount > 0) {
          description += ` on ${fileCount} file${fileCount > 1 ? 's' : ''}`;
        }
      } else if (toolCall.name.includes('list') || toolCall.name.includes('search')) {
        if (args.query && typeof args.query === 'string' && !args.query.includes('${')) {
          description += ` for "${args.query}"`;
        } else if (args.search && typeof args.search === 'string' && !args.search.includes('${')) {
          description += ` for "${args.search}"`;
        }
      }

      return {
        id: `${toolCall.name}_${index}_${Date.now()}_${this.hashString(JSON.stringify(toolCall.arguments || {}))}`,
        tool: toolCall.name,
        arguments: toolCall.arguments || {},
        description,
        status: 'pending' as const,
      };
    });
  }

  // Create a simple hash of a string for consistent ID generation
  static hashString(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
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
