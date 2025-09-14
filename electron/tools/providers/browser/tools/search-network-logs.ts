import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';

export class SearchNetworkLogsTool {
  
  /**
   * Search network logs with advanced filtering and smart synonym expansion
   */
  async execute(session: BrowserSession, filter?: string, limit: number = 50): Promise<CallToolResult> {
    console.log(`📊 [SearchNetworkLogs] Searching network logs: "${filter}" in session: ${session.sessionId}`);

    let logs = session.networkLogs;
    for (const log of logs) {
      if (log.url.includes("graphql")) {
        console.log(`🔍 [SearchNetworkLogs] GraphQL request found: ${log.url}`);
        if (log.responseBody) {
          console.log(`📄 [SearchNetworkLogs] Response body preview: ${log.responseBody.substring(0, 200)}...`);
        }
      }
    }

    let searchResults: Array<{
      log: any;
      matches: Array<{
        location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
        context: string;
        matchText: string;
      }>;
      score: number;
    }> = [];

    if (filter) {
      // Generate search patterns with smart synonym expansion
      const patterns = this.generateSearchPatterns(filter);
      console.log(`🔍 [SearchNetworkLogs] Generated ${patterns.length} search patterns for: "${filter}"`);

      searchResults = logs.map(log => {
        const matches: Array<{
          location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
          context: string;
          matchText: string;
        }> = [];
        let score = 0;

        for (const pattern of patterns) {
          // Search URL
          const urlMatches = this.findMatchesWithContext(log.url, pattern, 'url');
          matches.push(...urlMatches);
          score += urlMatches.length * (pattern.weight || 1);

          // Search request body
          if (log.requestBody) {
            const reqMatches = this.findMatchesWithContext(log.requestBody, pattern, 'requestBody');
            matches.push(...reqMatches);
            score += reqMatches.length * (pattern.weight || 1);
          }

          // Search response body
          if (log.responseBody) {
            const respMatches = this.findMatchesWithContext(log.responseBody, pattern, 'responseBody');
            matches.push(...respMatches);
            score += respMatches.length * (pattern.weight || 1);
          }

          // Search request headers
          if (log.requestHeaders) {
            const headersString = JSON.stringify(log.requestHeaders, null, 2);
            const headerMatches = this.findMatchesWithContext(headersString, pattern, 'requestHeaders');
            matches.push(...headerMatches);
            score += headerMatches.length * (pattern.weight || 1) * 0.5; // Headers are less important
          }

          // Search response headers
          if (log.responseHeaders) {
            const headersString = JSON.stringify(log.responseHeaders, null, 2);
            const headerMatches = this.findMatchesWithContext(headersString, pattern, 'responseHeaders');
            matches.push(...headerMatches);
            score += headerMatches.length * (pattern.weight || 1) * 0.5;
          }
        }

        return {
          log,
          matches,
          score
        };
      })
        .filter(result => result.matches.length > 0)
        .sort((a, b) => b.score - a.score); // Sort by relevance score
    } else {
      // No filter - return all logs as simple results
      searchResults = logs.map(log => ({ log, matches: [], score: 0 }));
    }

    // Apply limit
    const limitedResults = searchResults.slice(0, limit);

    if (limitedResults.length === 0) {
      return {
        content: [{
          type: 'text',
          text: filter ? 
            `❌ No network requests found matching "${filter}"\n\nTotal network logs: ${logs.length}\n\nTry a broader search term or check if the content was loaded.` :
            `📊 No network logs available\n\nSession: ${session.sessionId}\nNetwork logs captured: ${logs.length}`
        }],
        isError: false
      };
    }

    // Format results
    const summary = filter ? 
      `🔍 **Network Search Results for "${filter}"**\n\n` +
      `Found **${limitedResults.length}** requests with **${limitedResults.reduce((sum, r) => sum + r.matches.length, 0)}** matches ` +
      `(searched ${logs.length} total requests)\n\n` :
      `📊 **All Network Logs** (showing first ${limitedResults.length} of ${logs.length})\n\n`;

    const results = limitedResults.map((result, index) => {
      const log = result.log;
      let entry = `**${index + 1}.** \`${log.method}\` **${log.url}**\n`;
      entry += `   Status: ${log.status || 'pending'} | Type: ${log.resourceType} | `;
      entry += `Size: ${log.size ? `${log.size} bytes` : 'unknown'} | `;
      entry += `ID: \`${log.id}\`\n`;

      if (result.matches.length > 0) {
        entry += `   **Matches (${result.matches.length}):**\n`;
        for (const match of result.matches.slice(0, 3)) { // Show first 3 matches per request
          entry += `   • **${match.location}**: ${match.context}\n`;
        }
        if (result.matches.length > 3) {
          entry += `   • ... ${result.matches.length - 3} more matches\n`;
        }
      }

      return entry;
    }).join('\n');

    return {
      content: [{
        type: 'text',
        text: summary + results
      }],
      isError: false
    };
  }

  /**
   * Generate search patterns with smart synonym expansion
   */
  private generateSearchPatterns(query: string): Array<{ regex: RegExp; weight: number; description: string }> {
    const patterns: Array<{ regex: RegExp; weight: number; description: string }> = [];

    // Check if query looks like a regex pattern
    const isRegexPattern = query.includes('*') || query.includes('|') || query.includes('[') || query.includes('^') || query.includes('$');

    if (isRegexPattern) {
      // User provided a regex-like pattern
      try {
        const regexQuery = query
          .replace(/\*/g, '.*')  // Convert * to .*
          .replace(/\?/g, '.');   // Convert ? to .
        
        patterns.push({
          regex: new RegExp(regexQuery, 'gi'),
          weight: 2,
          description: 'Regex pattern'
        });
      } catch (error) {
        console.warn(`Invalid regex pattern: ${query}, falling back to literal search`);
        patterns.push({
          regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
          weight: 1,
          description: 'Escaped literal'
        });
      }
    } else {
      // Smart synonym expansion for common terms
      const synonymGroups = this.getSynonymGroups(query);

      for (const group of synonymGroups) {
        const synonymPattern = group.terms.join('|');
        patterns.push({
          regex: new RegExp(`\\b(${synonymPattern})\\b`, 'gi'),
          weight: group.weight,
          description: group.description
        });
      }

      // Add exact phrase search (highest priority for literal matches)
      patterns.push({
        regex: new RegExp(`\\b${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
        weight: 3, // Higher weight than synonyms
        description: 'Exact word match'
      });

      // Also add simple literal search without word boundaries (critical for underscored terms)
      patterns.push({
        regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
        weight: 4, // Higher weight - simple literal matching
        description: 'Literal match'
      });

      // Also add case-sensitive exact phrase search for even higher precision
      patterns.push({
        regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'),
        weight: 5,
        description: 'Exact case match'
      });
    }

    return patterns;
  }

  /**
   * Get synonym groups for smart matching
   */
  private getSynonymGroups(query: string): Array<{ terms: string[], weight: number, description: string }> {
    const groups: Array<{ terms: string[], weight: number, description: string }> = [];
    const lowerQuery = query.toLowerCase();

    // Resume/CV synonyms - be more selective about "profile" 
    if (/\b(resume|cv|curriculum vitae)\b/i.test(query)) {
      groups.push({
        terms: ['resume', 'cv', 'curriculum.?vitae'],
        weight: 2,
        description: 'Resume/CV synonyms'
      });
    }

    // Portfolio only if specifically mentioned
    if (/\bportfolio\b/i.test(query)) {
      groups.push({
        terms: ['portfolio'],
        weight: 1.5,
        description: 'Portfolio'
      });
    }

    // Job/Career synonyms  
    if (/\b(job|work|career|position|role|employment)\b/i.test(query)) {
      groups.push({
        terms: ['job', 'work', 'career', 'position', 'role', 'employment', 'occupation'],
        weight: 1.8,
        description: 'Job/Career synonyms'
      });
    }

    // Experience synonyms
    if (/\b(experience|background|history|track.record)\b/i.test(query)) {
      groups.push({
        terms: ['experience', 'background', 'history', 'track.record', 'expertise'],
        weight: 1.6,
        description: 'Experience synonyms'
      });
    }

    // Education synonyms
    if (/\b(education|degree|diploma|certification|qualification)\b/i.test(query)) {
      groups.push({
        terms: ['education', 'degree', 'diploma', 'certification', 'qualification', 'academic'],
        weight: 1.7,
        description: 'Education synonyms'
      });
    }

    // Skills synonyms
    if (/\b(skills|abilities|competenc|talent|expertise)\b/i.test(query)) {
      groups.push({
        terms: ['skills', 'abilities', 'competenc\\w*', 'talent', 'expertise', 'capabilities'],
        weight: 1.5,
        description: 'Skills synonyms'
      });
    }

    return groups;
  }

  /**
   * Find matches with context in text using optimized search algorithms
   */
  private findMatchesWithContext(text: string, pattern: { regex: RegExp }, location: string): Array<{
    location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
    context: string;
    matchText: string;
  }> {
    const matches: Array<{
      location: 'url' | 'requestBody' | 'responseBody' | 'requestHeaders' | 'responseHeaders';
      context: string;
      matchText: string;
    }> = [];

    // Extract the search term from the regex pattern for efficient string searching
    const regexSource = pattern.regex.source;

    // For simple patterns, use fast indexOf search
    // This covers most cases and is O(n) instead of O(n²) regex
    if (!regexSource.includes('|') && !regexSource.includes('(') && !regexSource.includes('[')) {
      // Simple case - extract the literal search term
      const searchTerm = regexSource
        .replace(/\\\./g, '.') // Unescape dots
        .replace(/\\\*/g, '*') // Unescape asterisks  
        .replace(/\\\+/g, '+') // Unescape plus
        .replace(/\\\?/g, '?') // Unescape question marks
        .replace(/\\\^/g, '^') // Unescape carets
        .replace(/\\\$/g, '$') // Unescape dollars
        .replace(/\\\{/g, '{') // Unescape braces
        .replace(/\\\}/g, '}') // Unescape braces
        .replace(/\\\(/g, '(') // Unescape parens
        .replace(/\\\)/g, ')') // Unescape parens
        .replace(/\\\|/g, '|') // Unescape pipes
        .replace(/\\\[/g, '[') // Unescape brackets
        .replace(/\\\]/g, ']') // Unescape brackets
        .replace(/\\\\/g, '\\'); // Unescape backslashes

      // Use fast case-insensitive string search
      const lowerText = text.toLowerCase();
      const lowerSearchTerm = searchTerm.toLowerCase();

      let searchIndex = 0;
      let matchIndex = lowerText.indexOf(lowerSearchTerm, searchIndex);

      while (matchIndex !== -1) {
        const matchText = text.substring(matchIndex, matchIndex + searchTerm.length);

        // Extract context around the match (like Chrome DevTools does)
        const contextLength = location === 'url' ? 100 : 150; // Longer context for bodies
        const start = Math.max(0, matchIndex - contextLength / 2);
        const end = Math.min(text.length, matchIndex + searchTerm.length + contextLength / 2);

        let context = text.substring(start, end);

        // Clean up context for readability
        if (location === 'responseBody' || location === 'requestBody') {
          // For JSON/text content, try to extract meaningful snippets
          context = this.cleanContextForDisplay(context, matchText);
        } else if (location === 'url') {
          // For URLs, show the relevant part
          context = context.replace(/https?:\/\//, '');
        }

        // Highlight the match within context (case-insensitive)
        const highlightedContext = context.replace(
          new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
          '**$1**'
        );

        matches.push({
          location: location as any,
          context: highlightedContext,
          matchText
        });

        // Find next match
        searchIndex = matchIndex + 1;
        matchIndex = lowerText.indexOf(lowerSearchTerm, searchIndex);
      }
    } else {
      // Complex regex pattern - fall back to regex but with safety limits
      pattern.regex.lastIndex = 0;
      let match;
      let matchCount = 0;
      const maxMatches = 100; // Safety limit for complex regex

      while ((match = pattern.regex.exec(text)) !== null && matchCount < maxMatches) {
        const matchText = match[0];
        const matchIndex = match.index;

        // Extract context around the match
        const contextLength = location === 'url' ? 100 : 150;
        const start = Math.max(0, matchIndex - contextLength / 2);
        const end = Math.min(text.length, matchIndex + matchText.length + contextLength / 2);

        let context = text.substring(start, end);

        // Clean up context for readability
        if (location === 'responseBody' || location === 'requestBody') {
          // For JSON/text content, try to extract meaningful snippets
          context = this.cleanContextForDisplay(context, matchText);
        } else if (location === 'url') {
          // For URLs, show the relevant part
          context = context.replace(/https?:\/\//, '');
        }

        // Highlight the match within context
        const highlightedContext = context.replace(
          new RegExp(`(${matchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
          '**$1**'
        );

        matches.push({
          location: location as any,
          context: highlightedContext,
          matchText
        });

        matchCount++;
        
        // Prevent infinite loop with global regex
        if (pattern.regex.global && pattern.regex.lastIndex <= match.index) {
          break;
        }
      }
    }

    return matches;
  }

  /**
   * Clean context for better display readability
   */
  private cleanContextForDisplay(context: string, matchText: string): string {
    // Remove excessive whitespace and newlines
    context = context.replace(/\s+/g, ' ').trim();
    
    // If it looks like JSON, try to format it better
    if (context.includes('{') || context.includes('[')) {
      try {
        // Try to find the JSON object/array containing our match
        const jsonStart = Math.max(
          context.lastIndexOf('{', context.indexOf(matchText)),
          context.lastIndexOf('[', context.indexOf(matchText))
        );
        const jsonEnd = Math.min(
          context.indexOf('}', context.indexOf(matchText) + matchText.length) + 1,
          context.indexOf(']', context.indexOf(matchText) + matchText.length) + 1
        );
        
        if (jsonStart >= 0 && jsonEnd > jsonStart) {
          const jsonSnippet = context.substring(jsonStart, jsonEnd);
          // Try to parse and format
          try {
            const parsed = JSON.parse(jsonSnippet);
            return JSON.stringify(parsed, null, 1).replace(/\n/g, ' ');
          } catch {
            return jsonSnippet;
          }
        }
      } catch {
        // Fall through to return cleaned context
      }
    }
    
    return context;
  }
}