import { EventEmitter } from 'events';
import * as fs from 'fs/promises';
import * as path from 'path';

import sharp from 'sharp';
import { container } from 'tsyringe';

import { AgentConfig } from '@aglit-ai/types';
import { AgentManagementService } from '../../../agent/agent-management-service';
import {
  ProviderInvocationHandle,
  ChatOrchestratorService,
  type ProviderIdentifier,
} from '../../../chat/chat-orchestrator-service';
import { PathManager } from '../../../../utils/path-manager';
import { formatFileSize, inferMimeTypeFromPath } from '../file/file-tool-service';
import { SystemSettingsService } from '../../../system-settings-service';

export const TARGET_IMAGE_BYTES = 30 * 1024; // Keep attachments ≤30KB to protect Codex context windows

export interface PreparedImageAttachment {
  base64: string;
  sizeBytes: number;
  sizeLabel: string;
  mimeType: string;
  targetBytes: number;
  wasResized: boolean;
  metTarget: boolean;
}

interface PrepareOptions {
  targetBytes?: number;
  initialQuality?: number;
  minQuality?: number;
  qualityStep?: number;
}

interface AnalyzeParams {
  agentId: string;
  sessionId: string;
  query: string;
  imagePath: string;
}

export async function resolveModelForSession(
  agentConfig: AgentConfig | null | undefined,
  _sessionPath: string
): Promise<string | null> {
  // Model precedence: agentConfig.model > systemDefaultModel
  // We deliberately ignore sessionConfig.model because it may contain stale values
  // from when the session was initialized. The source of truth is always system settings.
  const agentModel =
    typeof agentConfig?.model === 'string' && agentConfig.model.trim().length > 0
      ? agentConfig.model.trim()
      : null;

  if (agentModel) {
    return agentModel;
  }

  // Read current model from system settings
  try {
    const systemSettingsService = container.resolve(SystemSettingsService);
    const settings = await systemSettingsService.getSettings();
    return typeof settings.model === 'string' && settings.model.trim().length > 0
      ? settings.model.trim()
      : null;
  } catch {
    return null;
  }
}

export async function prepareImageAttachment(
  imagePath: string,
  options: PrepareOptions = {}
): Promise<PreparedImageAttachment> {
  const targetBytes = options.targetBytes ?? TARGET_IMAGE_BYTES;
  let workingBuffer = Buffer.from(await fs.readFile(imagePath));

  if (workingBuffer.length === 0) {
    throw new Error('Screenshot file is empty.');
  }

  if (workingBuffer.length <= targetBytes) {
    const mimeType = inferMimeTypeFromPath(imagePath) ?? 'image/png';
    return {
      base64: workingBuffer.toString('base64'),
      sizeBytes: workingBuffer.length,
      sizeLabel: formatFileSize(workingBuffer.length),
      mimeType,
      targetBytes,
      wasResized: false,
      metTarget: true,
    };
  }

  let wasResized = false;
  try {
    const resized = await resizeBufferIfNeeded(workingBuffer, targetBytes);
    if (resized !== workingBuffer) {
      wasResized = true;
      workingBuffer = Buffer.from(resized);
    }
  } catch (error) {
    console.warn('[CaptureAnalysisHelper] Failed to resize screenshot before compression:', error);
  }

  const prepared = await compressToLimit(workingBuffer, {
    initialQuality: options.initialQuality ?? 70,
    minQuality: options.minQuality ?? 35,
    qualityStep: options.qualityStep ?? 10,
    targetBytes,
  });

  if (!prepared.metTarget) {
    console.warn(
      `⚠️ [CaptureAnalysisHelper] Screenshot still ${formatFileSize(prepared.buffer.length)} after compression (target ${formatFileSize(targetBytes)}). Returning best effort.`
    );
  }

  return {
    base64: prepared.buffer.toString('base64'),
    sizeBytes: prepared.buffer.length,
    sizeLabel: formatFileSize(prepared.buffer.length),
    mimeType: prepared.mimeType,
    targetBytes,
    wasResized,
    metTarget: prepared.metTarget,
  };
}

export async function analyzeImageAttachment(params: AnalyzeParams): Promise<string> {
  if (!params.query.trim()) {
    throw new Error('query must be a non-empty string.');
  }

  console.log('[CaptureAnalysisHelper] Starting visual analysis:', {
    agentId: params.agentId,
    sessionId: params.sessionId,
    query: params.query,
    imagePath: params.imagePath,
  });

  const agentService = container.resolve('AgentManagementService') as AgentManagementService;
  const orchestrator = container.resolve(ChatOrchestratorService);

  const agentConfig = await agentService.getAgent(params.agentId);
  if (!agentConfig) {
    throw new Error(`Agent '${params.agentId}' is not registered.`);
  }

  const provider = (agentConfig?.provider as ProviderIdentifier | undefined) || 'claude';
  const sessionPath = await ensureSessionDirectory(params.agentId, params.sessionId);
  const mimeType = inferMimeTypeFromPath(params.imagePath) || 'image/png';
  const model = await resolveModelForSession(agentConfig, sessionPath);

  const imageAttachment = {
    path: params.imagePath,
    mimeType,
  };

  console.log('[CaptureAnalysisHelper] Calling startInvocation with:', {
    provider,
    query: params.query,
    imageAttachment,
    model,
  });

  try {
    // Using startInvocation directly (not invokeSession) because we need to capture stdout.
    // This is a short-lived synchronous invocation that cleans up in the finally block.
    const handle = await orchestrator.startInvocation({
      provider,
      agentId: params.agentId,
      sessionId: params.sessionId,
      sessionPath,
      prompt: params.query,
      workingDirectory: sessionPath,
      agentConfig,
      model: model ?? null,
      imageAttachment,
    });

    try {
      const response = await captureProviderResponse(handle);
      console.log('[CaptureAnalysisHelper] Provider response:', {
        responseLength: response?.length || 0,
        preview: response?.substring(0, 100),
      });
      return response;
    } finally {
      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('[CaptureAnalysisHelper] Failed to cleanup provider invocation:', error);
      }
    }
  } catch (error) {
    const normalizedError =
      error instanceof Error
        ? error
        : new Error(typeof error === 'string' ? error : 'Unknown error');
    console.error('[CaptureAnalysisHelper] Visual analysis error:', normalizedError);
    throw new Error(`Visual analysis failed with provider ${provider}: ${normalizedError.message}`);
  }
}

async function ensureSessionDirectory(agentId: string, sessionId: string): Promise<string> {
  const sessionPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId
  );
  await fs.mkdir(sessionPath, { recursive: true });
  return sessionPath;
}

function captureProviderResponse(handle: ProviderInvocationHandle): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdoutBuffer = '';
    let fullResponse = '';

    const processChunk = (chunk: string | Buffer) => {
      stdoutBuffer += chunk.toString();
      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        const extracted = extractAssistantLine(line);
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
        console.warn('[CaptureAnalysisHelper] provider stderr:', message.trim());
      }
    };

    const detach = () => {
      (handle.stdout as EventEmitter | undefined)?.removeListener('data', handleStdout);
      (handle.stderr as EventEmitter | undefined)?.removeListener('data', handleStderr);
    };

    (handle.stdout as EventEmitter | undefined)?.on('data', handleStdout);
    (handle.stderr as EventEmitter | undefined)?.on('data', handleStderr);

    handle.onError(error => {
      detach();
      reject(error);
    });

    handle.onExit((code, signal) => {
      if (stdoutBuffer.trim().length > 0) {
        const extracted = extractAssistantLine(stdoutBuffer);
        if (extracted) {
          if (extracted.isDelta) {
            fullResponse += extracted.content;
          } else {
            fullResponse = extracted.content;
          }
        }
        stdoutBuffer = '';
      }
      detach();

      if (code !== 0) {
        reject(
          new Error(`Provider exited with code ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}`)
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

function extractAssistantLine(line: string): { content: string; isDelta: boolean } | null {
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

    // Gemini message_delta
    if (parsed.type === 'message_delta' && parsed.delta && typeof parsed.delta.text === 'string') {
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
    if (typeof parsed.completion === 'string') return { content: parsed.completion, isDelta: true };

    // Priority 3: Aggregated arrays (Assume Complete)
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
      return { content: segments.join('\n'), isDelta: false };
    }
  } catch {
    // ignore non-JSON lines
  }

  return null;
}

const MAX_ANALYSIS_DIMENSION = 640;
const MIN_ANALYSIS_DIMENSION = 256;

async function resizeBufferIfNeeded(buffer: Buffer, targetBytes: number): Promise<Buffer> {
  try {
    const metadata = await sharp(buffer).metadata();
    if (!metadata.width || !metadata.height) {
      return buffer;
    }

    const needsDownscale =
      metadata.width > MAX_ANALYSIS_DIMENSION || metadata.height > MAX_ANALYSIS_DIMENSION;
    const bytesTooLarge = buffer.length > targetBytes * 2;

    if (!needsDownscale && !bytesTooLarge) {
      return buffer;
    }

    const scale = Math.min(
      MAX_ANALYSIS_DIMENSION / metadata.width,
      MAX_ANALYSIS_DIMENSION / metadata.height,
      1
    );
    const width = Math.max(MIN_ANALYSIS_DIMENSION, Math.floor(metadata.width * scale));
    const height = Math.max(MIN_ANALYSIS_DIMENSION, Math.floor(metadata.height * scale));

    return await sharp(buffer)
      .resize({ width, height, fit: 'inside', withoutEnlargement: true })
      .toBuffer();
  } catch (error) {
    console.warn('[CaptureAnalysisHelper] Unable to downscale screenshot:', error);
    return buffer;
  }
}

async function compressToLimit(
  buffer: Buffer,
  options: { targetBytes: number; initialQuality: number; minQuality: number; qualityStep: number }
): Promise<{ buffer: Buffer; mimeType: string; metTarget: boolean }> {
  let quality = options.initialQuality;
  let lastBuffer: Buffer = buffer;

  while (quality >= options.minQuality) {
    const candidate = await sharp(buffer).jpeg({ quality, mozjpeg: true }).toBuffer();

    lastBuffer = candidate;
    if (candidate.length <= options.targetBytes) {
      return { buffer: candidate, mimeType: 'image/jpeg', metTarget: true };
    }
    quality -= options.qualityStep;
    buffer = candidate;
  }

  return {
    buffer: Buffer.from(lastBuffer),
    mimeType: 'image/jpeg',
    metTarget: lastBuffer.length <= options.targetBytes,
  };
}

export { TARGET_IMAGE_BYTES as MAX_IMAGE_EMBED_BYTES };
