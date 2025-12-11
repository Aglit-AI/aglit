import { AgentConfig, CallToolResult, Provider } from '@aglit-ai/types';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import {
  ChatOrchestratorService,
  ProviderInvocationHandle,
} from '../../../../chat/chat-orchestrator-service';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  prepareImageAttachment,
  resolveModelForSession,
} from '../../common/capture-analysis-helper';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-service';
import {
  ensureTerminalSessionForFileOps,
  formatFileSize,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';

interface ImageAnalysisArgs {
  file_path: string;
  query: string;
  windowId?: string;
}

export class ImageAnalysisTool {
  get name(): string {
    return 'p1_file_image_analyze';
  }

  get id(): string {
    return 'p1_file_image_analyze';
  }

  get displayName(): string {
    return 'Analyze Image';
  }

  get description(): string {
    return `Ask the active agent a question about an image by embedding its contents directly into a temporary provider invocation. Large images are automatically compressed to ≤50KB. Pass the image file path plus a query describing what you need to know about the image. Only supports common image formats (JPEG, PNG, GIF, BMP, WebP, etc.).`;
  }

  get shortDescription(): string {
    return 'Ask a question about an image (auto-compressed to ≤50KB)';
  }

  get categories(): string[] {
    return ['File', 'Vision', 'Images', 'Analysis'];
  }

  get providerId(): string {
    return 'file';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description:
            'Absolute or relative path to the image file to analyze. Only supports common image formats (JPEG, PNG, GIF, BMP, WebP, etc.).',
        },
        query: {
          type: 'string',
          description: 'Question or instructions for the agent when analyzing this image.',
        },
        windowId: {
          type: 'string',
          description:
            'Target a specific terminal session for working directory resolution. If omitted, uses the most recently opened terminal.',
        },
      },
      required: ['file_path', 'query'],
    };
  }

  private validateArgs(args: any): asserts args is ImageAnalysisArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (typeof args.query !== 'string' || !args.query.trim()) {
      throw new Error('query is required and must be a non-empty string.');
    }

    // Check if the file has a valid image extension
    const validImageExtensions = [
      '.jpg',
      '.jpeg',
      '.png',
      '.gif',
      '.bmp',
      '.webp',
      '.svg',
      '.tiff',
      '.ico',
    ];
    const fileExt = path.extname(args.file_path).toLowerCase();
    if (!validImageExtensions.includes(fileExt)) {
      throw new Error(
        `file_path must be an image file with one of these extensions: ${validImageExtensions.join(', ')}`
      );
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `image-analyze-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(
      `🖼️ [ImageAnalysisTool:${executionId}] Starting analysis for image: ${args.file_path}`
    );

    let sessionId: string | undefined;
    let resolvedTerminalId: string | undefined;

    let lastResolvedPath: string | null = null;
    let lastDisplayPath: string | null = null;

    try {
      this.validateArgs(args);

      const rawArgs = args as ImageAnalysisArgs & Record<string, unknown>;
      const requestedTerminalId =
        typeof rawArgs.windowId === 'string' && rawArgs.windowId.trim().length > 0
          ? rawArgs.windowId.trim()
          : undefined;

      const { sessionId: ensuredSessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        requestedTerminalId
      );

      sessionId = ensuredSessionId;
      resolvedTerminalId = windowId;

      const agentId = context?.agentId?.trim();
      if (!agentId) {
        throw new Error('Agent context is required to analyze files.');
      }
      const normalizedInputPath = normalizeInputPath(args.file_path);
      if (!normalizedInputPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const resolvedFilePath = resolveAbsoluteFilePath(
        normalizedInputPath,
        terminalService,
        windowId
      );
      const displayPath = this.toDisplayPath(resolvedFilePath);
      lastResolvedPath = resolvedFilePath;
      lastDisplayPath = displayPath;

      const filePath = resolvedFilePath;

      if (!fs.existsSync(filePath)) {
        return {
          content: [
            {
              type: 'text',
              text: `analyze_image: ${displayPath}: No such file or directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            windowId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `analyze_image ${displayPath}`,
          },
        };
      }

      // Get file stats
      const stats = fs.statSync(filePath);

      if (stats.isDirectory()) {
        return {
          content: [
            {
              type: 'text',
              text: `analyze_image: ${displayPath}: Is a directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            windowId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `analyze_image ${displayPath}`,
          },
        };
      }

      const agentConfig = await this.getAgentManagementService().getAgent(agentId);
      if (!agentConfig) {
        throw new Error(`Agent '${agentId}' is not registered.`);
      }

      const provider = (agentConfig.provider as Provider | undefined) ?? 'claude';
      const sessionPath = this.ensureSessionPath(agentId, sessionId);
      const model = await resolveModelForSession(agentConfig, sessionPath);

      // Prepare and compress the image to fit within TARGET_IMAGE_BYTES (50KB)
      const preparedImage = await prepareImageAttachment(filePath);
      console.log(
        `[ImageAnalysisTool:${executionId}] Image prepared: original=${formatFileSize(stats.size)}, ` +
          `compressed=${preparedImage.sizeLabel}, wasResized=${preparedImage.wasResized}, metTarget=${preparedImage.metTarget}`
      );

      const mimeType = preparedImage.mimeType;
      const prompt = this.buildPrompt({
        query: args.query.trim(),
        displayPath,
        filePath,
        mimeType,
        formatHint: inferTextFormatFromPath(filePath),
        isBinary: true, // Always treat as binary since we're using the prepared attachment
        sizeLabel: preparedImage.sizeLabel,
        sizeBytes: preparedImage.sizeBytes,
        textContent: undefined,
        base64Content: preparedImage.base64,
      });

      // Write the compressed image to a temp file for providers that need file paths
      const imageAttachmentPath = this.prepareCompressedImageFile(
        preparedImage.base64,
        preparedImage.mimeType,
        sessionPath,
        filePath
      );

      const answer = await this.invokeProvider({
        provider,
        agentId,
        sessionId,
        sessionPath,
        prompt,
        agentConfig,
        model,
        imageAttachment: {
          path: imageAttachmentPath,
          mimeType,
        },
        // Disable MCP tools for image analysis - we just want a text response
        disableTools: true,
      });

      console.log(`✅ [ImageAnalysisTool:${executionId}] Successfully analyzed image: ${filePath}`);

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: answer,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId,
          filePath: displayPath,
          hostFilePath: filePath,
          command: `read ${displayPath}`,
          answer,
        },
      };

      return augmentResultWithTerminalHistory(
        baseResult,
        sessionId || 'default',
        resolvedTerminalId || 'default',
        context?.agentId,
        { includeInstructions: false, metadataMode: 'minimal' }
      );
    } catch (error: any) {
      console.error(`❌ [ImageAnalysisTool:${executionId}] Error analyzing image:`, error);
      const fallbackPath =
        lastDisplayPath ??
        (typeof args.file_path === 'string' ? args.file_path : String(args.file_path ?? ''));

      return {
        content: [
          {
            type: 'text',
            text: `analyze_image: ${fallbackPath}: ${error?.message ?? error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId,
          filePath: fallbackPath,
          hostFilePath: lastResolvedPath ?? undefined,
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private toDisplayPath(filePath: string): string {
    if (!filePath) {
      return filePath;
    }
    const home = os.homedir();
    if (filePath.startsWith(home)) {
      const suffix = filePath.slice(home.length);
      return suffix ? `~${suffix}` : '~';
    }
    return filePath;
  }

  private getAgentManagementService(): AgentManagementService {
    if (!this.agentService) {
      this.agentService = container.resolve('AgentManagementService') as AgentManagementService;
    }
    return this.agentService;
  }

  private getChatOrchestratorService(): ChatOrchestratorService {
    if (!this.orchestratorService) {
      this.orchestratorService = container.resolve(ChatOrchestratorService);
    }
    return this.orchestratorService;
  }

  private ensureSessionPath(agentId: string, sessionId: string): string {
    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    fs.mkdirSync(sessionPath, { recursive: true });
    return sessionPath;
  }

  private buildPrompt(params: {
    query: string;
    displayPath: string;
    filePath: string;
    mimeType?: string;
    formatHint?: string;
    isBinary: boolean;
    sizeLabel: string;
    sizeBytes: number;
    textContent?: string;
    base64Content?: string;
  }): string {
    const sections: string[] = [];
    sections.push(
      'You are being invoked via `p1_file_image_analyze`. Use the embedded image data below to answer the user query. ' +
        'If the information is insufficient, explicitly say so.'
    );
    sections.push(`User query:\n${params.query}`);
    sections.push(
      [
        'Image info:',
        `• Path: ${params.displayPath}`,
        `• Size: ${params.sizeLabel} (${params.sizeBytes} bytes)`,
        params.mimeType ? `• MIME: ${params.mimeType}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );

    if (params.isBinary) {
      sections.push(
        'Image content is attached separately for the provider to inspect. Use that attachment (not inline text) when reasoning about the visual details.'
      );
      if (params.base64Content && params.base64Content.length > 0) {
        sections.push('Note: inline base64 omitted to keep prompts small.');
      }
    } else {
      const fence = params.formatHint || 'text';
      sections.push(
        `Image data:\n\n\u0060\u0060\u0060${fence}\n${params.textContent ?? ''}\n\u0060\u0060\u0060`
      );
    }

    sections.push('Analyze the image and respond directly to the user query.');
    return sections.join('\n\n');
  }

  /**
   * Invoke a provider synchronously and capture its response.
   * Uses startInvocation directly (not invokeSession) because we need to capture stdout.
   * This is a short-lived synchronous invocation that cleans up in the finally block.
   */
  private async invokeProvider(options: {
    provider: Provider;
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    agentConfig: AgentConfig;
    model?: string | null;
    imageAttachment?: { path: string; mimeType?: string };
    disableTools?: boolean;
  }): Promise<string> {
    const orchestrator = this.getChatOrchestratorService();
    const handle = await orchestrator.startInvocation({
      provider: options.provider,
      agentId: options.agentId,
      sessionId: options.sessionId,
      sessionPath: options.sessionPath,
      prompt: options.prompt,
      workingDirectory: options.sessionPath,
      agentConfig: options.agentConfig,
      model: options.model ?? null,
      imageAttachment: options.imageAttachment
        ? {
            path: options.imageAttachment.path,
            mimeType: options.imageAttachment.mimeType || 'application/octet-stream',
          }
        : undefined,
      disableTools: options.disableTools,
    });

    try {
      return await this.captureAssistantResponse(handle);
    } finally {
      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('⚠️ [ReadTool] Failed to cleanup provider invocation:', error);
      }
    }
  }

  private captureAssistantResponse(handle: ProviderInvocationHandle): Promise<string> {
    return new Promise((resolve, reject) => {
      let stdoutBuffer = '';
      let fullResponse = '';

      const processChunk = (chunk: string | Buffer) => {
        stdoutBuffer += chunk.toString();
        let newlineIndex = stdoutBuffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          const extracted = this.extractAssistantLine(line);
          if (extracted) {
            if (extracted.isDelta) {
              fullResponse += extracted.content;
            } else {
              fullResponse = extracted.content;
            }
          }
          newlineIndex = stdoutBuffer.indexOf('\n');
        }
      };

      const handleStdout = (chunk: string | Buffer) => processChunk(chunk);
      const handleStderr = (chunk: string | Buffer) => {
        const message = chunk.toString();
        if (message.trim().length > 0) {
          console.warn('[ReadTool] provider stderr:', message.trim());
        }
      };

      const detachListeners = () => {
        (handle.stdout as EventEmitter | undefined)?.removeListener('data', handleStdout);
        (handle.stderr as EventEmitter | undefined)?.removeListener('data', handleStderr);
      };

      (handle.stdout as EventEmitter | undefined)?.on('data', handleStdout);
      (handle.stderr as EventEmitter | undefined)?.on('data', handleStderr);

      handle.onError(error => {
        detachListeners();
        reject(error);
      });

      handle.onExit((code, signal) => {
        if (stdoutBuffer.trim().length > 0) {
          const extracted = this.extractAssistantLine(stdoutBuffer);
          if (extracted) {
            if (extracted.isDelta) {
              fullResponse += extracted.content;
            } else {
              fullResponse = extracted.content;
            }
          }
          stdoutBuffer = '';
        }
        detachListeners();

        if (code !== 0) {
          reject(
            new Error(
              `Provider exited with code ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}`
            )
          );
          return;
        }

        if (!fullResponse) {
          reject(new Error('Provider finished without returning any assistant response.'));
          return;
        }

        resolve(fullResponse.trim());
      });
    });
  }

  private extractAssistantLine(line: string): { content: string; isDelta: boolean } | null {
    const trimmed = line.trim();
    if (!trimmed) {
      return null;
    }

    try {
      const parsed = JSON.parse(trimmed);

      // Priority 1: Complete Responses (isDelta: false)
      if (typeof parsed.result === 'string') return { content: parsed.result, isDelta: false };
      if (typeof parsed.response === 'string') return { content: parsed.response, isDelta: false };
      if (typeof parsed.answer === 'string') return { content: parsed.answer, isDelta: false };

      // Codex item.completed
      if (parsed.type === 'item.completed' && parsed.item && typeof parsed.item.text === 'string') {
        return { content: parsed.item.text, isDelta: false };
      }

      // Priority 2: Deltas (isDelta: true)

      // Gemini message (streaming format with role: assistant)
      // Gemini CLI outputs: { type: 'message', role: 'assistant', content: [...] }
      if (parsed.type === 'message' && parsed.role === 'assistant') {
        const text = this.extractGeminiContent(parsed.content);
        if (text) {
          // Check if this is a delta (partial) or complete message
          const isDelta = parsed.delta !== false && parsed.finished !== true;
          return { content: text, isDelta };
        }
      }

      // Gemini message_delta (alternative format)
      if (
        parsed.type === 'message_delta' &&
        parsed.delta &&
        typeof parsed.delta.text === 'string'
      ) {
        return { content: parsed.delta.text, isDelta: true };
      }

      // Qwen stream wrapper
      if (parsed.type === 'stream_event' && parsed.event && parsed.event.delta) {
        const text = parsed.event.delta.text || parsed.event.delta.thinking;
        if (typeof text === 'string') {
          return { content: text, isDelta: true };
        }
      }

      // Qwen content_block_delta (direct)
      if (parsed.type === 'content_block_delta' && parsed.delta) {
        const text = parsed.delta.text || parsed.delta.thinking;
        if (typeof text === 'string') {
          return { content: text, isDelta: true };
        }
      }

      // Generic Delta Fields
      if (parsed.delta) {
        if (typeof parsed.delta === 'string') return { content: parsed.delta, isDelta: true };
        if (typeof parsed.delta.text === 'string')
          return { content: parsed.delta.text, isDelta: true };
      }

      if (typeof parsed.text === 'string') return { content: parsed.text, isDelta: true };
      if (typeof parsed.completion === 'string')
        return { content: parsed.completion, isDelta: true };

      // Priority 3: Legacy/Fallbacks (Assume Delta or Complete based on field?)
      // "payload.message" from old Codex - assuming complete for safety
      if (parsed.payload && typeof parsed.payload.message === 'string') {
        return { content: parsed.payload.message, isDelta: false };
      }

      // Aggregated content arrays (rarely used in stream-json but handling just in case)
      const segments: string[] = [];
      const collect = (val: any) => {
        if (typeof val === 'string') segments.push(val);
        else if (val && typeof val.text === 'string') segments.push(val.text);
      };

      if (Array.isArray(parsed.output)) parsed.output.forEach(collect);
      if (parsed.message && Array.isArray(parsed.message.content))
        parsed.message.content.forEach(collect);
      if (Array.isArray(parsed.content)) parsed.content.forEach(collect);

      if (segments.length > 0) {
        // If we found content in arrays, treat as complete replacement (usually how these formats work)
        return { content: segments.join('\n'), isDelta: false };
      }
    } catch {
      // ignore non-JSON lines
    }

    return null;
  }

  private agentService?: AgentManagementService;
  private orchestratorService?: ChatOrchestratorService;

  /**
   * Extract text content from Gemini's content array format.
   * Gemini outputs: { content: [{ type: 'text', text: '...' }] } or { content: '...' }
   */
  private extractGeminiContent(content: any): string | null {
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      const textParts = content
        .filter((item: any) => item && (typeof item === 'string' || item.type === 'text'))
        .map((item: any) => (typeof item === 'string' ? item : item.text))
        .filter(Boolean);
      return textParts.length > 0 ? textParts.join('') : null;
    }
    if (content && typeof content === 'object' && typeof content.text === 'string') {
      return content.text;
    }
    return null;
  }

  private prepareCompressedImageFile(
    base64Data: string,
    mimeType: string,
    sessionPath: string,
    originalPath: string
  ): string {
    try {
      const attachmentsDir = path.join(sessionPath, 'image-analyze');
      fs.mkdirSync(attachmentsDir, { recursive: true });

      // Determine file extension from mime type
      const extMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'image/bmp': '.bmp',
      };
      const ext = extMap[mimeType] || path.extname(originalPath) || '.jpg';
      const fileName = `${Date.now()}-compressed${ext}`;
      const destinationPath = path.join(attachmentsDir, fileName);

      // Write the compressed base64 data as binary
      const buffer = Buffer.from(base64Data, 'base64');
      fs.writeFileSync(destinationPath, buffer);
      return destinationPath;
    } catch (error) {
      console.warn(
        '[ImageAnalysisTool] Failed to write compressed image to session directory:',
        error
      );
      // Fall back to original file
      return originalPath;
    }
  }
}
