"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GetConsoleLogsTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
class GetConsoleLogsTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'get_console_logs';
    }
    get name() {
        return 'Get Console Logs';
    }
    get description() {
        return 'Get console logs from the browser with filtering options';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                level: { type: 'string', enum: ['all', 'error', 'warn', 'info', 'log'], description: 'Filter by log level', default: 'all' },
                search: { type: 'string', description: 'Search pattern (supports regex) to filter logs' },
                limit: { type: 'number', description: 'Maximum number of logs to return', default: 50, minimum: 1, maximum: 500 },
                since: {
                    oneOf: [
                        { type: 'string', enum: ['page-load'] },
                        { type: 'number' }
                    ],
                    description: 'Get logs since page load or timestamp',
                    default: 'page-load'
                },
                includeLocation: { type: 'boolean', description: 'Include source location information', default: true }
            }
        };
    }
    async execute(session, args) {
        const options = {
            level: args.level,
            search: args.search,
            limit: args.limit,
            since: args.since,
            includeLocation: args.includeLocation
        };
        try {
            const { level = 'all', search = '', limit = 50, since = 'page-load', includeLocation = true } = options;
            console.log(`📋 [GetConsoleLogs] Retrieving console logs from session: ${session.sessionId}`);
            // Get all console logs from the session
            const allLogs = session.consoleLogs;
            if (!allLogs || allLogs.length === 0) {
                return {
                    content: [{
                            type: 'text',
                            text: `📋 **No console logs found**\n\nSession: ${session.sessionId}\nEither no logs have been generated or console logging isn't working properly.`
                        }],
                    isError: false,
                    _meta: {
                        totalLogs: 0,
                        filteredLogs: 0,
                        sessionId: session.sessionId
                    }
                };
            }
            // Apply time filtering
            let filteredLogs = allLogs;
            if (since !== 'page-load' && typeof since === 'number') {
                filteredLogs = allLogs.filter(log => log.timestamp >= since);
            }
            // Apply level filtering
            if (level !== 'all') {
                filteredLogs = filteredLogs.filter(log => log.type === level);
            }
            // Apply search filtering (supports regex)
            if (search) {
                try {
                    const searchRegex = new RegExp(search, 'i');
                    filteredLogs = filteredLogs.filter(log => searchRegex.test(log.text) ||
                        (log.location && searchRegex.test(log.location)));
                }
                catch (regexError) {
                    // If regex is invalid, fall back to simple string search
                    const searchLower = search.toLowerCase();
                    filteredLogs = filteredLogs.filter(log => log.text.toLowerCase().includes(searchLower) ||
                        (log.location && log.location.toLowerCase().includes(searchLower)));
                }
            }
            // Sort by timestamp (most recent first) and limit results
            const sortedLogs = filteredLogs
                .sort((a, b) => b.timestamp - a.timestamp)
                .slice(0, limit);
            // Calculate summary statistics
            const summary = {
                totalLogs: allLogs.length,
                filteredLogs: filteredLogs.length,
                displayedLogs: sortedLogs.length,
                errorCount: allLogs.filter(log => log.type === 'error').length,
                warningCount: allLogs.filter(log => log.type === 'warn').length,
                infoCount: allLogs.filter(log => log.type === 'info').length,
                logCount: allLogs.filter(log => log.type === 'log').length
            };
            // Helper function to format timestamp
            const formatTimestamp = (timestamp) => {
                const date = new Date(timestamp);
                const time = date.toLocaleTimeString('en-US', {
                    hour12: false,
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                });
                const ms = date.getMilliseconds().toString().padStart(3, '0');
                return `${time}.${ms}`;
            };
            // Helper function to get emoji for log level
            const getLevelEmoji = (type) => {
                switch (type) {
                    case 'error': return '🔴';
                    case 'warn': return '🟡';
                    case 'info': return '🔵';
                    case 'log': return '⚪';
                    default: return '📄';
                }
            };
            // Helper function to detect CSRF and security-related errors
            const detectSpecialErrors = (text) => {
                const csrfPatterns = [
                    /csrf/i, /token.*mismatch/i, /token.*invalid/i, /token.*expired/i,
                    /authenticity.*token/i, /cross.?site.*request/i, /forbidden.*403/i
                ];
                const securityPatterns = [
                    /blocked.*cors/i, /access.*denied/i, /permission.*denied/i,
                    /unauthorized/i, /authentication.*failed/i
                ];
                const networkPatterns = [
                    /network.*error/i, /connection.*refused/i, /timeout/i,
                    /fetch.*failed/i, /xhr.*error/i
                ];
                if (csrfPatterns.some(pattern => pattern.test(text)))
                    return ' 🛡️ CSRF/Auth';
                if (securityPatterns.some(pattern => pattern.test(text)))
                    return ' 🔒 Security';
                if (networkPatterns.some(pattern => pattern.test(text)))
                    return ' 🌐 Network';
                return '';
            };
            // Format the results
            let resultText = `📋 **Console Logs** (Session: ${session.sessionId})\n\n`;
            // Summary statistics
            resultText += `📊 **Summary:**\n`;
            resultText += `- Total logs: ${summary.totalLogs}\n`;
            if (level !== 'all')
                resultText += `- Filtered by level '${level}': ${summary.filteredLogs}\n`;
            if (search)
                resultText += `- Search results: ${summary.filteredLogs}\n`;
            resultText += `- Displaying: ${summary.displayedLogs} most recent\n`;
            resultText += `- Errors: ${summary.errorCount} 🔴 | Warnings: ${summary.warningCount} 🟡 | Info: ${summary.infoCount} 🔵 | Logs: ${summary.logCount} ⚪\n\n`;
            if (sortedLogs.length === 0) {
                resultText += `No logs match your filter criteria.\n`;
                if (level !== 'all')
                    resultText += `Try using level='all' to see all log types.\n`;
                if (search)
                    resultText += `Try removing the search filter or using a different pattern.\n`;
            }
            else {
                resultText += `📄 **Recent Console Logs:**\n`;
                resultText += `*Most recent logs first*\n\n`;
                sortedLogs.forEach((log, index) => {
                    const emoji = getLevelEmoji(log.type);
                    const timestamp = formatTimestamp(log.timestamp);
                    const specialError = detectSpecialErrors(log.text);
                    const levelUpper = log.type.toUpperCase();
                    resultText += `${emoji} **[${levelUpper}]** ${timestamp}${specialError}\n`;
                    // Format the log text, handling multi-line messages
                    const logLines = log.text.split('\n');
                    logLines.forEach((line, lineIndex) => {
                        if (lineIndex === 0) {
                            resultText += `${line}\n`;
                        }
                        else {
                            resultText += `   ${line}\n`;
                        }
                    });
                    // Add location if available and requested
                    if (includeLocation && log.location) {
                        resultText += `📍 ${log.location}\n`;
                    }
                    resultText += `\n`;
                });
                // Add helpful tips for CSRF debugging
                if (summary.errorCount > 0) {
                    resultText += `💡 **Debugging Tips:**\n`;
                    resultText += `- For CSRF errors: Check if you need to include authentication tokens\n`;
                    resultText += `- For 403/401 errors: Verify you're logged in with proper permissions\n`;
                    resultText += `- Use search='csrf' or search='token' to filter for authentication issues\n`;
                }
            }
            return {
                content: [{
                        type: 'text',
                        text: resultText
                    }],
                isError: false,
                _meta: {
                    summary,
                    logs: sortedLogs,
                    sessionId: session.sessionId,
                    filters: { level, search, limit, since, includeLocation }
                }
            };
        }
        catch (error) {
            console.error(`❌ [GetConsoleLogs] Error:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `Error retrieving console logs: ${error instanceof Error ? error.message : error}`
                    }],
                isError: true
            };
        }
    }
}
exports.GetConsoleLogsTool = GetConsoleLogsTool;
