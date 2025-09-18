"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExecuteJavaScriptTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
class ExecuteJavaScriptTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'execute_javascript';
    }
    get name() {
        return 'Execute JavaScript';
    }
    get description() {
        return 'Execute JavaScript code in the browser context and return results';
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Browser session ID from browse_website tool' },
                code: { type: 'string', description: 'JavaScript code to execute in browser context' },
                context: { type: 'object', description: 'Optional context variables to make available in the execution environment' },
                timeout: { type: 'number', description: 'Execution timeout in milliseconds (1000-60000)', default: 30000, minimum: 1000, maximum: 60000 }
            },
            required: ['code']
        };
    }
    async execute(session, args) {
        const params = {
            code: args.code,
            context: args.context,
            timeout: args.timeout
        };
        try {
            const { code, context: userContext = {}, timeout = 30000 } = params;
            if (!code || typeof code !== 'string') {
                return {
                    content: [{
                            type: 'text',
                            text: 'Code parameter is required and must be a string'
                        }],
                    isError: true
                };
            }
            // Validate timeout
            const executionTimeout = Math.min(Math.max(timeout, 1000), 60000);
            const startTime = Date.now();
            let result;
            let success = false;
            let error;
            let logs = [];
            try {
                console.log('🔧 [EXECUTE-JAVASCRIPT] Executing JavaScript code in current browser session');
                // Create the JavaScript wrapper function that sets up execution environment and captures results
                const wrappedCode = `
          (function executeUserCode() {
            // Set up console capture
            const logs = [];
            const originalConsole = {
              log: console.log,
              error: console.error,
              warn: console.warn,
              info: console.info
            };

            console.log = (...args) => {
              logs.push('[LOG] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.log(...args);
            };

            console.error = (...args) => {
              logs.push('[ERROR] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.error(...args);
            };

            console.warn = (...args) => {
              logs.push('[WARN] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.warn(...args);
            };

            console.info = (...args) => {
              logs.push('[INFO] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.info(...args);
            };

            // Make user context available
            const context = ${JSON.stringify(userContext)};

            // Provide utility functions for browser and network analysis
            const utils = {
              // Network log analysis helpers (using Performance API)
              filterByStatus: (logs, status) => logs.filter(log => log.status === status),
              filterByUrl: (logs, pattern) => logs.filter(log => log.url && log.url.includes(pattern)),
              extractHeaders: (logs, headerName) => logs.map(log => log.headers && log.headers[headerName]).filter(Boolean),
              // Data processing helpers
              groupBy: (array, key) => {
                return array.reduce((groups, item) => {
                  const group = item[key] || 'undefined';
                  groups[group] = groups[group] || [];
                  groups[group].push(item);
                  return groups;
                }, {});
              },
              unique: (array) => [...new Set(array)],
              flatten: (array) => array.flat(),
              // Time helpers
              formatTime: (timestamp) => new Date(timestamp).toISOString(),
              timeDiff: (start, end) => end - start
            };

            // Execute user code with error handling
            let result;
            let success = true;
            let error;

            try {
              result = eval(\`(function() {
                \${${JSON.stringify(code)}}
              })()\`);

              // Handle promises
              if (result && typeof result.then === 'function') {
                return result.then(resolved => ({
                  result: resolved,
                  success: true,
                  logs,
                  pageInfo: {
                    url: window.location.href,
                    title: document.title
                  }
                })).catch(promiseError => ({
                  result: null,
                  success: false,
                  error: promiseError.message || promiseError,
                  logs,
                  pageInfo: {
                    url: window.location.href,
                    title: document.title
                  }
                }));
              }
            } catch (executionError) {
              success = false;
              error = executionError.message || executionError;
              result = null;
            } finally {
              // Restore original console
              console.log = originalConsole.log;
              console.error = originalConsole.error;
              console.warn = originalConsole.warn;
              console.info = originalConsole.info;
            }

            return {
              result,
              success,
              error,
              logs,
              pageInfo: {
                url: window.location.href,
                title: document.title
              }
            };
          })();
        `;
                // Execute the wrapped JavaScript code in the current browser context
                const executionResult = await session.page.evaluate(wrappedCode);
                result = executionResult.result;
                success = executionResult.success;
                error = executionResult.error;
                logs = executionResult.logs || [];
            }
            catch (executionError) {
                error = executionError.message || 'JavaScript execution failed';
                success = false;
                console.error('🔧 [EXECUTE-JAVASCRIPT] Execution error:', executionError);
            }
            const executionTime = Date.now() - startTime;
            const finalResult = {
                success,
                result,
                logs,
                error,
                executionTime
            };
            console.log('🔧 [EXECUTE-JAVASCRIPT] Browser execution completed:', {
                success,
                executionTime,
                logCount: logs.length
            });
            return {
                content: [{
                        type: 'text',
                        text: JSON.stringify(finalResult, null, 2)
                    }],
                isError: !success,
                _meta: {
                    toolName: 'execute_javascript',
                    result: finalResult
                }
            };
        }
        catch (error) {
            console.error('🔧 [EXECUTE-JAVASCRIPT] Tool error:', error);
            return {
                content: [{
                        type: 'text',
                        text: `JavaScript execution tool error: ${error.message || error}`
                    }],
                isError: true
            };
        }
    }
}
exports.ExecuteJavaScriptTool = ExecuteJavaScriptTool;
