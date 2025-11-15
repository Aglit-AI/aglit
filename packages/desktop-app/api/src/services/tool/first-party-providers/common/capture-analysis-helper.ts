import { EventEmitter } from 'events';
import * as fs from 'fs/promises';
import * as path from 'path';

import sharp from 'sharp';
import { container } from 'tsyringe';

import { AgentManagementService } from '../../../agent/agent-management-service';
import {
  ProviderInvocationHandle,
  SessionOrchestratorService,
  type ProviderIdentifier,
} from '../../../session/session-orchestrator-service';
import { PathManager } from '../../../../utils/path-manager';
import { formatFileSize, inferMimeTypeFromPath } from '../terminal/tools/file-tool-utils';

const TARGET_IMAGE_BYTES = 50 * 1024;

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
  attachmentLabel: string;
  attachment: PreparedImageAttachment;
  promptPreamble: string;
  extraContextLines?: string[];
  providerOverride?: 'claude' | 'codex';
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

  const agentService = container.resolve('AgentManagementService') as AgentManagementService;
  const orchestrator = container.resolve(SessionOrchestratorService);

  const agentConfig = await agentService.getAgent(params.agentId);
  if (!agentConfig) {
    throw new Error(`Agent '${params.agentId}' is not registered.`);
  }

  const preferredProvider =
    params.providerOverride ||
    (agentConfig?.provider as ProviderIdentifier | undefined) ||
    'claude';

  const providersToTry: ProviderIdentifier[] = [preferredProvider];
  if (!params.providerOverride) {
    const fallbackProvider: ProviderIdentifier =
      preferredProvider === 'claude' ? 'codex' : 'claude';
    if (!providersToTry.includes(fallbackProvider)) {
      providersToTry.push(fallbackProvider);
    }
  }

  const sessionPath = await ensureSessionDirectory(params.agentId, params.sessionId);
  const prompt = buildImagePrompt(params, params.attachment);

  let lastError: Error | null = null;

  for (const provider of providersToTry) {
    try {
      const handle = await orchestrator.startInvocation({
        provider,
        agentId: params.agentId,
        sessionId: params.sessionId,
        sessionPath,
        prompt,
        workingDirectory: sessionPath,
        agentConfig,
      });

      try {
        const response = await captureProviderResponse(handle);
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
      lastError = normalizedError;
      console.warn(
        `[CaptureAnalysisHelper] Provider ${provider} failed during visual analysis:`,
        normalizedError.message
      );
    }
  }

  throw lastError ?? new Error('Visual analysis failed without a provider response.');
}

function buildImagePrompt(params: AnalyzeParams, attachment: PreparedImageAttachment): string {
  const sections: string[] = [];
  sections.push(params.promptPreamble.trim());
  sections.push(`User query:\n${params.query.trim()}`);

  if (params.extraContextLines && params.extraContextLines.length > 0) {
    sections.push(params.extraContextLines.join('\n'));
  }

  sections.push(
    [
      'Attachment details:',
      `• Label: ${params.attachmentLabel}`,
      `• Size: ${attachment.sizeLabel} (${attachment.sizeBytes} bytes)`,
      `• MIME: ${attachment.mimeType}`,
    ].join('\n')
  );

  sections.push('Base64-encoded image data (decode mentally as needed):');
  sections.push(attachment.base64);
  sections.push('Respond directly to the user query using only this screenshot.');
  return sections.join('\n\n');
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
    let lastAssistantMessage = '';

    const processChunk = (chunk: string | Buffer) => {
      stdoutBuffer += chunk.toString();
      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        const latest = extractAssistantLine(line);
        if (latest) {
          lastAssistantMessage = latest;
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
        const latest = extractAssistantLine(stdoutBuffer);
        if (latest) {
          lastAssistantMessage = latest;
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

      if (!lastAssistantMessage) {
        reject(new Error('Provider finished without returning any assistant response.'));
        return;
      }

      resolve(lastAssistantMessage.trim());
    });
  });
}

function extractAssistantLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    const segments: string[] = [];

    const maybePush = (value?: unknown) => {
      if (typeof value === 'string' && value.trim().length > 0) {
        segments.push(value.trim());
      }
    };

    maybePush(parsed.text);
    maybePush(parsed.completion);
    maybePush(parsed.response);
    maybePush(parsed.answer);
    maybePush(parsed.delta);

    if (Array.isArray(parsed.output)) {
      parsed.output.forEach((item: any) => {
        if (typeof item === 'string') {
          maybePush(item);
        } else if (item && typeof item.text === 'string') {
          maybePush(item.text);
        }
      });
    }

    if (Array.isArray(parsed.content)) {
      parsed.content.forEach((entry: any) => {
        if (typeof entry === 'string') {
          maybePush(entry);
        } else if (entry && typeof entry.text === 'string') {
          maybePush(entry.text);
        }
      });
    }

    if (segments.length > 0) {
      return segments.join('\n');
    }
  } catch {
    // ignore non-JSON lines
  }

  return null;
}

async function resizeBufferIfNeeded(buffer: Buffer, targetBytes: number): Promise<Buffer> {
  const MIN_DIMENSION = 360;
  try {
    const metadata = await sharp(buffer).metadata();
    if (!metadata.width || !metadata.height) {
      return buffer;
    }

    let workingBuffer = buffer;
    let width = metadata.width;
    let height = metadata.height;

    while (
      workingBuffer.length > targetBytes * 4 &&
      width > MIN_DIMENSION &&
      height > MIN_DIMENSION
    ) {
      width = Math.max(MIN_DIMENSION, Math.floor(width * 0.85));
      height = Math.max(MIN_DIMENSION, Math.floor(height * 0.85));
      workingBuffer = await sharp(workingBuffer)
        .resize({ width, height, fit: 'inside', withoutEnlargement: true })
        .toBuffer();
    }

    return Buffer.from(workingBuffer);
  } catch (error) {
    console.warn('[CaptureAnalysisHelper] Unable to downscale screenshot:', error);
    return Buffer.from(buffer);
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
