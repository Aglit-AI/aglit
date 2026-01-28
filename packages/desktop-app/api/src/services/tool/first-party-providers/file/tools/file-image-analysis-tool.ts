import { AgentConfig, CallToolResult, Provider, normalizeProviderInput } from '@aglit-ai/types';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as https from 'https';

import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import {
  ChatOrchestratorService,
  ProviderInvocationHandle,
} from '../../../../chat/chat-orchestrator-service';
import { readSessionConfig } from '../../../../chat/chat-history-service';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  prepareImageAttachment,
  resolveModelForSession,
} from '../../common/capture-analysis-helper';
import { SystemSettingsService } from '../../../../system-settings-service';
import { ToolsProviderService } from '../../../tools-provider-service';
import { VISION_ANALYSIS_AGENT_ID } from '../../../../agent/system-agents';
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
    if (args.provider && typeof args.provider !== 'string') {
      throw new Error('provider must be a string when provided.');
    }
    if (args.model && typeof args.model !== 'string') {
      throw new Error('model must be a string when provided.');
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
          : typeof rawArgs.windowId === 'number'
            ? String(rawArgs.windowId)
            : undefined;

      const { sessionId: ensuredSessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        requestedTerminalId
      );

      const agentId = context?.agentId?.trim();
      if (!agentId) {
        throw new Error('Agent context is required to analyze files.');
      }
      sessionId = ensuredSessionId;
      resolvedTerminalId = windowId;
      const sessionPath = this.ensureSessionPath(agentId, sessionId);
      const normalizedInputPath = normalizeInputPath(args.file_path);
      if (!normalizedInputPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      let resolvedFilePath = resolveAbsoluteFilePath(
        normalizedInputPath,
        terminalService,
        windowId
      );

      if (!fs.existsSync(resolvedFilePath)) {
        // Try to download remote images when given an http/https URL
        if (this.looksLikeUrl(normalizedInputPath)) {
          resolvedFilePath = await this.downloadUrlToSession(
            normalizedInputPath,
            sessionPath,
            'download'
          );
        } else {
          // Fall back to the latest compressed image in session/image-analyze if present
          const fallback = this.findLatestSessionImage(sessionPath);
          if (fallback) {
            resolvedFilePath = fallback;
          }
        }
      }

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

      const sessionConfig = sessionPath ? readSessionConfig(sessionPath) : null;
      let systemVisionProvider: Provider | null = null;
      let systemVisionModel: string | null = null;
      let systemProvider: Provider | null = null;
      try {
        const settings = await container.resolve(SystemSettingsService).getSettings();
        systemProvider =
          normalizeProviderInput(settings.providerSettings?.chatProvider ?? undefined) ?? null;
        systemVisionProvider =
          normalizeProviderInput(settings.providerSettings?.visionProvider ?? undefined) ??
          systemProvider ??
          null;
        systemVisionModel =
          typeof settings.providerSettings?.visionModel === 'string' &&
          settings.providerSettings.visionModel.trim().length > 0
            ? settings.providerSettings.visionModel.trim()
            : null;
      } catch {
        // best effort fallback
      }

      const requestedProvider =
        typeof rawArgs.provider === 'string' && rawArgs.provider.trim().length > 0
          ? rawArgs.provider.trim()
          : 'default';
      const normalizedRequestedProvider =
        requestedProvider === 'default'
          ? null
          : (normalizeProviderInput(requestedProvider) ?? null);

      const requestedModel =
        typeof rawArgs.model === 'string' && rawArgs.model.trim().length > 0
          ? rawArgs.model.trim()
          : 'default';

      const agentVisionProvider = normalizeProviderInput(
        agentConfig.providerSettings?.visionProvider as string | undefined
      ) as Provider | undefined;
      const agentChatProvider = normalizeProviderInput(
        agentConfig.providerSettings?.chatProvider as string | undefined
      ) as Provider | undefined;
      const agentVisionModel = agentConfig.providerSettings?.visionModel;
      const agentChatModel = agentConfig.providerSettings?.chatModel;

      const contextVisionProvider =
        (context?.visionProvider as Provider | undefined) ??
        (sessionConfig?.visionProvider
          ? (normalizeProviderInput(sessionConfig.visionProvider as string) ?? undefined)
          : undefined);
      const provider =
        normalizedRequestedProvider ??
        contextVisionProvider ??
        agentVisionProvider ??
        agentChatProvider ??
        systemVisionProvider ??
        systemProvider ??
        'claude';
      const model =
        requestedModel === 'default' || requestedModel.length === 0
          ? (context?.visionModel ??
            (typeof sessionConfig?.visionModel === 'string'
              ? sessionConfig.visionModel
              : sessionConfig?.visionModel === null
                ? null
                : null) ??
            agentVisionModel ??
            agentChatModel ??
            systemVisionModel ??
            (await resolveModelForSession(agentConfig, sessionPath)))
          : requestedModel;

      // Prepare the image without resizing or compression so the provider sees full detail
      const preparedImage = await prepareImageAttachment(filePath);
      console.log(
        `[ImageAnalysisTool:${executionId}] Image prepared: original=${formatFileSize(stats.size)}, ` +
          `final=${preparedImage.sizeLabel}`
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
        originalWidth: preparedImage.originalWidth,
        originalHeight: preparedImage.originalHeight,
        textContent: undefined,
        base64Content: preparedImage.base64,
      });

      // Write the original image data to a temp file for providers that need file paths
      const imageAttachmentPath = this.prepareCompressedImageFile(
        preparedImage.base64,
        preparedImage.mimeType,
        sessionPath,
        filePath
      );

      // Use vision analysis agent with session-based invocation to leverage prewarming
      const answer = await this.invokeVisionAnalysis({
        provider,
        model,
        prompt,
        imageAttachment: {
          path: imageAttachmentPath,
          mimeType,
        },
        originalAgentId: agentId,
        originalSessionId: sessionId,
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

      return baseResult;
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
    originalWidth?: number;
    originalHeight?: number;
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
        params.originalWidth && params.originalHeight
          ? `• Dimensions: ${params.originalWidth}×${params.originalHeight}`
          : null,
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
   * Invoke vision analysis using the prewarmed vision-analysis agent.
   * This uses high-level p1_chat tool instead of low-level startInvocation
   * to leverage prewarmed sessions and avoid 15s cold start.
   */
  private async invokeVisionAnalysis(options: {
    provider: Provider;
    model?: string | null;
    prompt: string;
    imageAttachment: { path: string; mimeType?: string };
    originalAgentId: string;
    originalSessionId: string;
  }): Promise<string> {
    const toolsProvider = this.getToolsProviderService();

    // Build the message with image attachment info
    // The vision agent will receive the image as an attachment via the provider
    const message = `${options.prompt}

IMAGE ATTACHMENT: ${options.imageAttachment.path}
MIME TYPE: ${options.imageAttachment.mimeType}`;

    try {
      // Use p1_chat to invoke the vision analysis agent
      // This will reuse a prewarmed session if available
      const chatResult = await toolsProvider.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message,
          agentId: VISION_ANALYSIS_AGENT_ID,
          await_response: true,
          // TODO: Support image attachments in p1_chat tool
          // For now, the provider will need to read the image from the path
        },
        {
          id: `vision-analysis:${options.originalSessionId}`,
          agentId: options.originalAgentId,
          sessionId: options.originalSessionId,
          visionProvider: options.provider,
          visionModel: options.model ?? undefined,
        }
      );

      // Extract text response from chat result
      const contentArray = Array.isArray(chatResult.content) ? chatResult.content : [];
      const textContent = contentArray
        .filter((c: any) => c.type === 'text')
        .map((c: any) => c.text)
        .join('\n');

      if (!textContent || textContent.trim().length === 0) {
        throw new Error('Vision analysis returned no text response');
      }

      return textContent.trim();
    } catch (error) {
      console.error('❌ [ImageAnalysisTool] Vision analysis via p1_chat failed:', error);
      throw error;
    }
  }

  /**
   * LEGACY: Low-level provider invocation (kept for fallback if needed).
   * Invoke a provider synchronously and capture its response.
   * Uses startInvocation directly (not invokeSession) because we need to capture stdout.
   * This is a short-lived synchronous invocation that cleans up in the finally block.
   */
  private async invokeProviderLegacy(options: {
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
      // Mark as sub-invocation so it doesn't emit session_stop when exiting.
      // This process runs within the context of the main session and shouldn't
      // affect the main session's lifecycle.
      isSubInvocation: true,
    });

    try {
      return await this.captureAssistantResponse(handle);
    } finally {
      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('⚠️ [ImageAnalysisTool] Failed to cleanup provider invocation:', error);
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
  private toolsProviderService?: ToolsProviderService;

  private getToolsProviderService(): ToolsProviderService {
    if (!this.toolsProviderService) {
      this.toolsProviderService = container.resolve('ToolsProviderService') as ToolsProviderService;
    }
    return this.toolsProviderService;
  }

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

  private looksLikeUrl(value: string): boolean {
    return /^https?:\/\//i.test(value.trim());
  }

  private async downloadUrlToSession(
    url: string,
    sessionPath: string,
    prefix: string
  ): Promise<string> {
    const parsed = new URL(url);
    const extFromUrl = path.extname(parsed.pathname) || '.jpg';
    const fileName = `${Date.now()}-${prefix}${extFromUrl}`;
    const targetDir = path.join(sessionPath, 'image-analyze');
    const targetPath = path.join(targetDir, fileName);
    fs.mkdirSync(targetDir, { recursive: true });

    const client = url.startsWith('https') ? https : http;
    await new Promise<void>((resolve, reject) => {
      const req = client.get(url, res => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode} while downloading image`));
          res.resume();
          return;
        }
        const stream = fs.createWriteStream(targetPath);
        res.pipe(stream);
        stream.on('finish', () => stream.close(() => resolve()));
        stream.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(15000, () => {
        req.destroy(new Error('Timeout downloading image'));
      });
    });

    return targetPath;
  }

  private findLatestSessionImage(sessionPath: string): string | null {
    try {
      const dir = path.join(sessionPath, 'image-analyze');
      const entries = fs.readdirSync(dir);
      let latest: { path: string; mtime: number } | null = null;
      for (const entry of entries) {
        const full = path.join(dir, entry);
        const stat = fs.statSync(full);
        if (stat.isFile()) {
          if (!latest || stat.mtimeMs > latest.mtime) {
            latest = { path: full, mtime: stat.mtimeMs };
          }
        }
      }
      return latest?.path ?? null;
    } catch {
      return null;
    }
  }
}
