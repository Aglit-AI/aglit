"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaseToolImplementation = void 0;
/**
 * Abstract base class that provides common functionality for tools
 * Tools can extend this instead of implementing BaseTool directly
 */
class BaseToolImplementation {
    // Optional getters with default implementations
    get outputSchema() {
        return undefined;
    }
    get security() {
        return undefined;
    }
    /**
     * Default validation that checks for required parameters
     * Tools can override this for custom validation logic
     */
    validateArgs(args) {
        const schema = this.inputSchema;
        if (!schema.required)
            return;
        for (const requiredField of schema.required) {
            if (args[requiredField] === undefined || args[requiredField] === null || args[requiredField] === '') {
                throw new Error(`${requiredField} parameter is required`);
            }
        }
    }
    /**
     * Helper method to create successful tool result
     */
    createSuccessResult(data, message) {
        return {
            content: [{
                    type: 'text',
                    text: message || `Tool execution successful:\n\n${JSON.stringify(data, null, 2)}`
                }],
            isError: false,
            _meta: {
                toolName: this.name,
                result: data
            }
        };
    }
    /**
     * Helper method to create error tool result
     */
    createErrorResult(error, meta) {
        const errorMessage = error instanceof Error ? error.message : error;
        return {
            content: [{
                    type: 'text',
                    text: errorMessage
                }],
            isError: true,
            _meta: {
                toolName: this.name,
                error: errorMessage,
                ...meta
            }
        };
    }
    /**
     * Helper method to log tool execution with consistent formatting
     */
    logExecution(action, details) {
        console.log(`🔧 [${this.name.toUpperCase().replace(/ /g, '-')}] ${action}`, details || '');
    }
}
exports.BaseToolImplementation = BaseToolImplementation;
