"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentChatService = void 0;
const tsyringe_1 = require("tsyringe");
const agent_management_service_1 = require("./agent-management-service");
const model_management_service_1 = require("./model-management-service");
const tool_registry_1 = require("../tools/tool-registry");
const chat_service_1 = require("./chat-service");
let AgentChatService = class AgentChatService {
    constructor(toolRegistry, chatService, agentManagementService) {
        this.toolRegistry = toolRegistry;
        this.chatService = chatService;
        this.agentManagementService = agentManagementService;
        this.activeStreams = new Map();
        this.modelManagementService = new model_management_service_1.ModelManagementService();
    }
    // Method to cancel a stream for a specific chat
    cancelStream(chatId) {
        const controller = this.activeStreams.get(chatId);
        if (controller) {
            controller.abort();
            this.activeStreams.delete(chatId);
            return true;
        }
        return false;
    }
    // Method to cancel all active streams
    cancelAllStreams() {
        let cancelled = 0;
        for (const [chatId, controller] of this.activeStreams.entries()) {
            controller.abort();
            cancelled++;
        }
        this.activeStreams.clear();
        console.log(`🚨 [EMERGENCY-STOP] Cancelled ${cancelled} active streams to prevent GPU overload`);
        return cancelled;
    }
    // Emergency method to force unload Ollama model
    async forceUnloadModel() {
        try {
            console.log(`🔥 [EMERGENCY-UNLOAD] Force unloading Ollama model to free VRAM`);
            // Send a minimal request with keep_alive: 0 to force unload
            await fetch('http://localhost:11434/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'qwen3:4b-instruct',
                    messages: [{ role: 'user', content: 'unload' }],
                    stream: false,
                    options: { keep_alive: 0 }
                })
            });
            console.log(`✅ [EMERGENCY-UNLOAD] Model unload request sent`);
        }
        catch (error) {
            console.error(`❌ [EMERGENCY-UNLOAD] Failed to unload model:`, error);
        }
    }
    async sendMessage(req, res) {
        try {
            const { agentId } = req.params;
            const { modelRequest, chatId } = req.body;
            if (!modelRequest || !modelRequest.messages || !Array.isArray(modelRequest.messages) || modelRequest.messages.length === 0) {
                return res.status(400).json({
                    success: false,
                    error: 'Invalid modelRequest or messages array',
                });
            }
            // Simplified: Just pass the pre-built model request to streaming  
            console.log('🔄 [BACKEND] Processing model request for chat:', chatId);
            return await this.handleStreamingResponse(req, res, modelRequest, chatId);
        }
        catch (error) {
            console.error('Agent send error:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
            });
        }
    }
    async handleStreamingResponse(req, res, modelRequest, chatId) {
        // Get model configuration from the request
        const modelId = modelRequest.model;
        const modelConfig = await this.modelManagementService.getModel(modelId);
        if (!modelConfig) {
            throw new Error(`Model ${modelId} not found`);
        }
        // Simplified: Use the pre-built model request from frontend
        const { userId } = req.body;
        // Create abort controller for this stream
        const abortController = new AbortController();
        if (chatId) {
            // Cancel any existing stream for this chat
            this.cancelStream(chatId);
            // Store new controller
            this.activeStreams.set(chatId, abortController);
        }
        // Set up SSE headers
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Cache-Control',
        });
        // Clean up controller when client disconnects
        req.on('close', () => {
            if (chatId) {
                this.cancelStream(chatId);
            }
        });
        try {
            // Improved request size analysis - check actual content sent to Ollama
            const totalContentLength = modelRequest.messages.reduce((total, msg) => total + msg.content.length, 0);
            const estimatedInputTokens = Math.ceil(totalContentLength / 4);
            const maxMessageLength = Math.max(...modelRequest.messages.map(msg => msg.content.length));
            // Count context variables that may indicate expanded content
            const variableCount = modelRequest.messages.reduce((count, msg) => {
                const matches = msg.content.match(/\$\{VAR_\d+\}/g);
                return count + (matches ? matches.length : 0);
            }, 0);
            console.log(`📤 [BACKEND] REQUEST SIZE ANALYSIS:`, {
                messageCount: modelRequest.messages.length,
                totalContentLength,
                estimatedInputTokens,
                maxMessageLength,
                averageMessageLength: Math.round(totalContentLength / modelRequest.messages.length),
                contextVariableCount: variableCount,
                isLargeRequest: estimatedInputTokens > 50000,
                isGiantRequest: estimatedInputTokens > 200000 // Increased threshold
            });
            // Log the actual content of largest messages to debug (but less verbose)
            if (maxMessageLength > 100000) {
                console.log(`🚨 [LARGE-MESSAGE] Found message with ${maxMessageLength} chars (role: ${modelRequest.messages.find(msg => msg.content.length === maxMessageLength)?.role})`);
                console.log(`Content preview: ${modelRequest.messages.find(msg => msg.content.length === maxMessageLength)?.content.substring(0, 200)}...`);
            }
            // More reasonable blocking threshold - raised to 250k tokens
            if (estimatedInputTokens > 250000) {
                console.error(`🚨 [BLOCKED] Rejecting extremely large request: ${estimatedInputTokens} tokens! This could cause system issues.`);
                throw new Error(`Request too large: ${estimatedInputTokens} tokens (max 250,000). Please reduce context size or clear chat history.`);
            }
            // Warn for large requests but don't block them
            if (estimatedInputTokens > 75000) {
                console.warn(`⚠️ [LARGE-REQUEST] Processing large request: ${estimatedInputTokens} tokens with ${variableCount} context variables.`);
            }
            // Use reasonable keep_alive time to balance performance and memory usage
            // Only use keep_alive: 0 in emergency situations (e.g., when manually requested)
            const keepAlive = process.env.FORCE_MODEL_UNLOAD === 'true' ? '0' : '10m';
            const modelRequestWithKeepAlive = {
                ...modelRequest,
                options: {
                    ...modelRequest.options,
                    keep_alive: keepAlive
                }
            };
            console.log(`🔧 [MODEL-CONFIG] Using keep_alive: ${keepAlive} for balanced performance`);
            // Log the complete request being sent to Ollama for debugging
            console.log(`📤 [OLLAMA-REQUEST] Complete request to Ollama:`, {
                model: modelRequestWithKeepAlive.model,
                messageCount: modelRequestWithKeepAlive.messages.length,
                hasSystemPrompt: modelRequestWithKeepAlive.messages[0]?.role === 'system',
                systemPromptLength: modelRequestWithKeepAlive.messages[0]?.role === 'system' ? modelRequestWithKeepAlive.messages[0].content.length : 0,
                messages: modelRequestWithKeepAlive.messages.map((msg, index) => ({
                    index,
                    role: msg.role,
                    contentLength: msg.content.length,
                    contentPreview: msg.content.substring(0, 200) + (msg.content.length > 200 ? '...' : '')
                })),
                stream: modelRequestWithKeepAlive.stream,
                options: modelRequestWithKeepAlive.options
            });
            // Simple direct Ollama API call - no complex timeout management
            const response = await fetch('http://localhost:11434/api/chat', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(modelRequestWithKeepAlive),
                signal: abortController.signal,
            });
            console.log(`✅ [OLLAMA-RESPONSE] Got response from Ollama (status: ${response.status}, chatId: ${chatId})`);
            if (!response.ok) {
                const errorText = await response.text();
                console.error(`❌ [OLLAMA-ERROR] HTTP ${response.status}: ${errorText}`);
                throw new Error(`Ollama HTTP error: ${response.status} - ${errorText}`);
            }
            if (!response.body) {
                console.error(`❌ [OLLAMA-ERROR] No response body from Ollama`);
                throw new Error('No response body from Ollama');
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let fullResponse = '';
            let isComplete = false;
            try {
                while (!isComplete) {
                    const { done, value } = await reader.read();
                    if (done) {
                        isComplete = true;
                        break;
                    }
                    const chunk = decoder.decode(value);
                    const lines = chunk.split('\n').filter(line => line.trim());
                    for (const line of lines) {
                        try {
                            const data = JSON.parse(line);
                            if (data.message && data.message.content) {
                                const content = data.message.content;
                                fullResponse += content;
                                // Send the chunk to the frontend immediately without filtering
                                // Filtering will happen at the frontend level
                                const streamData = JSON.stringify({ text: content, done: false, chatId });
                                res.write(`data: ${streamData}\n\n`);
                            }
                            // Check if this chunk indicates completion
                            if (data.done) {
                                isComplete = true;
                            }
                        }
                        catch (parseError) {
                        }
                    }
                }
            }
            finally {
                reader.releaseLock();
                // Clean up this stream from active streams
                if (chatId) {
                    this.activeStreams.delete(chatId);
                }
            }
            // End stream naturally - tool execution will trigger new stream if needed
            if (!res.writableEnded) {
                const doneData = JSON.stringify({ text: '', done: true, chatId });
                res.write(`data: ${doneData}\n\n`);
                res.end();
            }
            console.log(`✅ Stream completed successfully for chat ${chatId}`);
        }
        catch (streamError) {
            // Clean up active stream
            if (chatId) {
                this.activeStreams.delete(chatId);
            }
            // Handle AbortError (stream was cancelled/timed out)
            if (streamError.name === 'AbortError') {
                console.warn(`⏰ Stream aborted for chat ${chatId}`);
                if (!res.writableEnded) {
                    const cancelledData = JSON.stringify({
                        text: '',
                        done: true,
                        chatId,
                        cancelled: true,
                    });
                    res.write(`data: ${cancelledData}\n\n`);
                    res.end();
                }
                return;
            }
            const errorMessage = streamError instanceof Error ? streamError.message : 'Unknown error';
            console.error(`❌ Streaming failed:`, errorMessage);
            if (!res.writableEnded) {
                const errorData = JSON.stringify({
                    text: `Error: ${errorMessage}`,
                    done: true,
                    chatId,
                    error: errorMessage,
                });
                res.write(`data: ${errorData}\n\n`);
                res.end();
            }
        }
    }
};
exports.AgentChatService = AgentChatService;
exports.AgentChatService = AgentChatService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('ToolRegistry')),
    __param(1, (0, tsyringe_1.inject)('ChatService')),
    __param(2, (0, tsyringe_1.inject)('AgentManagementService')),
    __metadata("design:paramtypes", [tool_registry_1.ToolRegistry,
        chat_service_1.ChatService,
        agent_management_service_1.AgentManagementService])
], AgentChatService);
