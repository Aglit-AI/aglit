import { ProposedTool as ProposedAction } from '../../components/chat/ToolProposal';

export class StreamUtils {
  // Parse tool calls from AI response text
  static parseToolCallsFromText(content: string): Array<{ name: string; arguments: any }> {
    const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
    let match;
    const parsedToolCalls: any[] = [];
    
    while ((match = toolCallPattern.exec(content)) !== null) {
      try {
        const toolCallText = match[1].trim();
        
        // Handle variable references by treating them as quoted strings for parsing
        // This creates valid JSON temporarily so we can extract the structure
        const variablePattern = /\$\{([^}]+)\}/g;
        const variableReplacements: Map<string, string> = new Map();
        let tempToolCallText = toolCallText;
        
        // Replace variables with temporary placeholders, handling both standalone and embedded cases
        let varMatch;
        let counter = 0;
        const processedPositions = new Set<number>();
        
        // Reset regex index to ensure we catch all matches
        variablePattern.lastIndex = 0;
        
        while ((varMatch = variablePattern.exec(toolCallText)) !== null) {
          // Skip if this position was already processed (prevents infinite loops)
          if (processedPositions.has(varMatch.index)) {
            continue;
          }
          processedPositions.add(varMatch.index);
          
          const placeholder = `__VAR_PLACEHOLDER_${counter}__`;
          const originalVar = varMatch[0]; // ${VAR_X}
          
          variableReplacements.set(placeholder, originalVar);
          
          // Check if the variable is standalone or part of a larger string
          const beforeChar = varMatch.index > 0 ? toolCallText[varMatch.index - 1] : '';
          const afterChar = varMatch.index + originalVar.length < toolCallText.length 
            ? toolCallText[varMatch.index + originalVar.length] : '';
          
          // If it's a standalone value (not within quotes), wrap in quotes
          if (beforeChar !== '"' && afterChar !== '"') {
            tempToolCallText = tempToolCallText.replace(originalVar, `"${placeholder}"`);
          } else {
            // If it's within a string, just replace the variable part
            tempToolCallText = tempToolCallText.replace(originalVar, placeholder);
          }
          counter++;
        }
        
        const toolCall = JSON.parse(tempToolCallText);
        
        // Restore variable references in the parsed object
        const restoreVariables = (obj: any): any => {
          if (typeof obj === 'string') {
            let result = obj;
            // Handle both exact matches and embedded variables
            for (const [placeholder, original] of variableReplacements) {
              if (result === placeholder) {
                // Exact match - replace entirely
                return original;
              } else if (result.includes(placeholder)) {
                // Embedded in string - replace the placeholder part
                result = result.replace(new RegExp(placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), original);
              }
            }
            return result;
          }
          if (Array.isArray(obj)) {
            return obj.map(restoreVariables);
          }
          if (obj && typeof obj === 'object') {
            const restored: any = {};
            for (const [key, value] of Object.entries(obj)) {
              restored[key] = restoreVariables(value);
            }
            return restored;
          }
          return obj;
        };
        
        if (toolCall.name && toolCall.arguments) {
          parsedToolCalls.push({
            name: toolCall.name,
            arguments: restoreVariables(toolCall.arguments)
          });
        }
      } catch (e) {
        console.warn('Failed to parse tool call from message:', {
          originalText: match[1],
          error: e instanceof Error ? e.message : String(e)
        });
      }
    }
    
    return parsedToolCalls;
  }

  // Convert tool calls to action proposals
  static createActionProposals(toolCalls: Array<{ name: string; arguments: any }>): ProposedAction[] {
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
        const fileCount = Array.isArray(args.fileIds) ? args.fileIds.length : (args.fileId ? 1 : 0);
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
        id: `${toolCall.name}_${index}_${this.hashString(JSON.stringify(toolCall.arguments || {}))}`,
        tool: toolCall.name,
        arguments: toolCall.arguments || {},
        description,
        status: 'pending' as const
      };
    });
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