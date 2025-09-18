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
exports.EndRecordTool = void 0;
const base_browser_tool_1 = require("../base-browser-tool");
const fs = __importStar(require("fs"));
class EndRecordTool extends base_browser_tool_1.BaseBrowserTool {
    get id() {
        return 'end_record';
    }
    get name() {
        return 'End Screen Recording';
    }
    get description() {
        return 'Stop recording the browser screen and save the WebM video file. Returns the path to the saved video.';
    }
    // Ending recording and processing video can take time
    get suggestedTimeout() {
        return 45000; // 45 seconds for video processing
    }
    // Override to increase timeout for development environments
    getEnvironmentAwareTimeout(url, operationType) {
        const baseTimeout = super.getEnvironmentAwareTimeout(url, operationType || 'record');
        // Video processing can take longer in development environments due to system load
        if (url) {
            try {
                const urlObj = new URL(url);
                const isLocalhost = urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1';
                const isDevelopmentServer = isLocalhost &&
                    (['5173', '3000', '8080', '4173', '8081'].includes(urlObj.port));
                if (isDevelopmentServer) {
                    return Math.max(baseTimeout * 1.5, 60000); // 60s minimum for dev server video processing
                }
            }
            catch (error) {
                // Invalid URL, use base timeout
            }
        }
        return baseTimeout;
    }
    // Video processing should run in background
    get supportsBackground() {
        return true;
    }
    get inputSchema() {
        return {
            type: 'object',
            properties: {
                sessionId: {
                    type: 'string',
                    description: 'Browser session ID to stop recording (required)'
                },
                outputPath: {
                    type: 'string',
                    description: 'Optional custom output path for the video file. If not provided, uses the default recording path.'
                }
            },
            required: ['sessionId']
        };
    }
    async execute(session, args) {
        const { sessionId, outputPath } = args;
        console.log(`🛑 [EndRecord] Stopping recording for session: ${sessionId}`);
        // Check if recording is active
        if (!session.videoRecording?.isRecording) {
            return {
                content: [{
                        type: 'text',
                        text: `❌ Session '${sessionId}' is not currently recording. Use 'start_record' to begin recording first.`
                    }],
                isError: true
            };
        }
        try {
            const { recordingPath, startTime, video } = session.videoRecording;
            if (!video) {
                throw new Error('Video object not found in recording session');
            }
            // Calculate recording duration
            const duration = startTime ? Date.now() - startTime : 0;
            const durationSeconds = Math.round(duration / 1000);
            // Close the page to finalize the video
            console.log(`📹 [EndRecord] Finalizing video recording...`);
            await session.page.close();
            // Wait a moment for video to be written
            await new Promise(resolve => setTimeout(resolve, 1000));
            // Determine final video path
            let finalVideoPath = recordingPath;
            if (outputPath) {
                // If custom output path provided, move/copy the video
                const videoPath = await video.path();
                if (fs.existsSync(videoPath)) {
                    fs.copyFileSync(videoPath, outputPath);
                    finalVideoPath = outputPath;
                    console.log(`📁 [EndRecord] Video copied to custom path: ${outputPath}`);
                }
            }
            else {
                // Use the video's actual path
                finalVideoPath = await video.path();
            }
            // Verify video file exists
            if (!fs.existsSync(finalVideoPath)) {
                throw new Error(`Video file not found at expected path: ${finalVideoPath}`);
            }
            // Get video file size
            const stats = fs.statSync(finalVideoPath);
            const fileSizeKB = Math.round(stats.size / 1024);
            // Reset recording state
            session.videoRecording = {
                isRecording: false,
                recordingPath: undefined,
                startTime: undefined
            };
            // Create new page for continued use
            const newPage = await session.context.newPage();
            session.page = newPage;
            console.log(`✅ [EndRecord] Recording completed for session: ${sessionId}`);
            console.log(`📁 [EndRecord] Video saved: ${finalVideoPath} (${fileSizeKB} KB)`);
            return {
                content: [{
                        type: 'text',
                        text: `🎬 Screen recording completed for session '${sessionId}'\n\nVideo saved to: ${finalVideoPath}\nDuration: ${durationSeconds} seconds\nFile size: ${fileSizeKB} KB\nFormat: WebM\n\nThe recording captured all browser interactions during the session.`
                    }],
                isError: false,
                _meta: {
                    videoInfo: {
                        sessionId,
                        videoPath: finalVideoPath,
                        duration: durationSeconds,
                        fileSizeKB,
                        format: 'webm',
                        completedAt: Date.now()
                    }
                }
            };
        }
        catch (error) {
            console.error(`❌ [EndRecord] Error stopping recording for session ${sessionId}:`, error);
            // Reset recording state on error
            session.videoRecording = {
                isRecording: false,
                recordingPath: undefined,
                startTime: undefined
            };
            // Use enhanced error handling
            return this.handleExecutionError(error, {
                url: session.page?.url(),
                operation: 'end_record',
                sessionId: sessionId
            });
        }
    }
}
exports.EndRecordTool = EndRecordTool;
