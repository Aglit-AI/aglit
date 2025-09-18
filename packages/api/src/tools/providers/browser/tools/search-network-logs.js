"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.SearchNetworkLogsTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const minimatch = __importStar(require("minimatch"));
class SearchNetworkLogsTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'search_network_logs';
    }
    get name() {
        return 'Search Network Logs';
    }
    get description() {
        return 'Search through captured network requests and responses for specific content. Supports regex patterns (e.g., use * for wildcards).';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                query: {
                    type: 'string',
                    description: 'Search query to find in network logs (supports regex patterns)'
                },
                limit: {
                    type: 'number',
                    description: 'Maximum number of results to return',
                    default: 50
                }
            },
            required: ['query']
        };
    }
    /**
     * Search network logs with filtering (supports regex patterns)
     */
    async execute(session, args) {
        const filter = args.query;
        const limit = args.limit || 50;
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
        let searchResults = [];
        if (filter) {
            // Generate search pattern with glob support
            const pattern = this.generateSearchPattern(filter);
            console.log(`🔍 [SearchNetworkLogs] Generated search pattern for: "${filter}"`);
            searchResults = logs.map(log => {
                const matches = [];
                // Search URL
                const urlMatches = this.findMatchesWithContext(log.url, { regex: pattern }, 'url');
                matches.push(...urlMatches);
                // Search request body
                if (log.requestBody) {
                    const reqMatches = this.findMatchesWithContext(log.requestBody, { regex: pattern }, 'requestBody');
                    matches.push(...reqMatches);
                }
                // Search response body
                if (log.responseBody) {
                    const respMatches = this.findMatchesWithContext(log.responseBody, { regex: pattern }, 'responseBody');
                    matches.push(...respMatches);
                }
                // Search request headers
                if (log.requestHeaders) {
                    const headersString = JSON.stringify(log.requestHeaders, null, 2);
                    const headerMatches = this.findMatchesWithContext(headersString, { regex: pattern }, 'requestHeaders');
                    matches.push(...headerMatches);
                }
                // Search response headers
                if (log.responseHeaders) {
                    const headersString = JSON.stringify(log.responseHeaders, null, 2);
                    const headerMatches = this.findMatchesWithContext(headersString, { regex: pattern }, 'responseHeaders');
                    matches.push(...headerMatches);
                }
                return {
                    log,
                    matches
                };
            })
                .filter(result => result.matches.length > 0)
                .sort((a, b) => {
                // Prioritize JSON/API responses over static assets
                const getTypePriority = (log) => {
                    const resourceType = log.resourceType?.toLowerCase() || '';
                    const url = log.url?.toLowerCase() || '';
                    const contentType = log.responseHeaders?.['content-type']?.toLowerCase() || '';
                    // Highest priority: JSON/API responses
                    if (contentType.includes('json') || url.includes('api/') || url.includes('/api'))
                        return 1;
                    // Medium priority: HTML, documents
                    if (resourceType === 'document' || contentType.includes('html'))
                        return 2;
                    // Lower priority: scripts, stylesheets
                    if (resourceType === 'script' || resourceType === 'stylesheet')
                        return 3;
                    // Lowest priority: images, fonts, media
                    if (resourceType === 'image' || resourceType === 'font' || resourceType === 'media')
                        return 4;
                    return 3; // Default
                };
                const priorityA = getTypePriority(a.log);
                const priorityB = getTypePriority(b.log);
                if (priorityA !== priorityB) {
                    return priorityA - priorityB; // Lower number = higher priority
                }
                // If same priority, sort by number of matches (more matches first)
                return b.matches.length - a.matches.length;
            });
        }
        else {
            // No filter - return all logs as simple results
            searchResults = logs.map(log => ({ log, matches: [] }));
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
        let finalText = summary + results;
        return {
            content: [{
                    type: 'text',
                    text: finalText
                }],
            isError: false,
            _meta: {
                totalLogs: logs.length,
                matchingLogs: searchResults.length,
                resultCount: limitedResults.length,
                sessionId: session.sessionId
            }
        };
    }
    /**
     * Generate search pattern using minimatch for glob support
     */
    generateSearchPattern(query) {
        try {
            // Use minimatch to convert glob pattern to regex
            const globRegex = minimatch.makeRe(query, { nocase: true });
            if (globRegex) {
                return globRegex;
            }
        }
        catch (error) {
            console.warn(`Invalid glob pattern: ${query}, falling back to literal search`);
        }
        // Fallback to literal search
        return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    }
    /**
     * Find matches with context in text using optimized search algorithms
     */
    findMatchesWithContext(text, pattern, location) {
        const matches = [];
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
                }
                else if (location === 'url') {
                    // For URLs, show the relevant part
                    context = context.replace(/https?:\/\//, '');
                }
                // Highlight the match within context (case-insensitive)
                const highlightedContext = context.replace(new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '**$1**');
                matches.push({
                    location: location,
                    context: highlightedContext,
                    matchText
                });
                // Find next match
                searchIndex = matchIndex + 1;
                matchIndex = lowerText.indexOf(lowerSearchTerm, searchIndex);
            }
        }
        else {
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
                }
                else if (location === 'url') {
                    // For URLs, show the relevant part
                    context = context.replace(/https?:\/\//, '');
                }
                // Highlight the match within context
                const highlightedContext = context.replace(new RegExp(`(${matchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '**$1**');
                matches.push({
                    location: location,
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
    cleanContextForDisplay(context, matchText) {
        // Remove excessive whitespace and newlines
        context = context.replace(/\s+/g, ' ').trim();
        // If it looks like JSON, try to format it better
        if (context.includes('{') || context.includes('[')) {
            try {
                // Try to find the JSON object/array containing our match
                const jsonStart = Math.max(context.lastIndexOf('{', context.indexOf(matchText)), context.lastIndexOf('[', context.indexOf(matchText)));
                const jsonEnd = Math.min(context.indexOf('}', context.indexOf(matchText) + matchText.length) + 1, context.indexOf(']', context.indexOf(matchText) + matchText.length) + 1);
                if (jsonStart >= 0 && jsonEnd > jsonStart) {
                    const jsonSnippet = context.substring(jsonStart, jsonEnd);
                    // Try to parse and format
                    try {
                        const parsed = JSON.parse(jsonSnippet);
                        return JSON.stringify(parsed, null, 1).replace(/\n/g, ' ');
                    }
                    catch {
                        return jsonSnippet;
                    }
                }
            }
            catch {
                // Fall through to return cleaned context
            }
        }
        return context;
    }
}
exports.SearchNetworkLogsTool = SearchNetworkLogsTool;
