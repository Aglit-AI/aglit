import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { delay, inject, singleton } from 'tsyringe';
import sharp from 'sharp';

import type { VisualFrame } from '@aglit-ai/types';
import { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { FileStorageManager } from '../file-storage-manager';

/** Magic bytes for supported image formats */
const IMAGE_MAGIC_BYTES = {
  jpeg: [0xff, 0xd8, 0xff],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  webp: [0x52, 0x49, 0x46, 0x46], // 'RIFF' followed by WebP signature
} as const;

/** Maximum frame size in bytes (5MB) */
const MAX_FRAME_SIZE = 5 * 1024 * 1024;

/** Allowed MIME types */
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

type RemoteCameraStreamStatus = 'pending' | 'running' | 'stopped' | 'error';

export interface RemoteCameraStreamState {
  streamId: string;
  employeeId: string;
  sessionId: string;
  label: string;
  fps: number;
  width?: number;
  height?: number;
  status: RemoteCameraStreamStatus;
  deviceLabel?: string;
  facingMode?: 'user' | 'environment';
  startedAt: string;
  updatedAt: string;
  outputDir: string;
  frameCount: number;
  // Latest captured frame (if any). Both paths are useful:
  // - sessionAsset URI for fast UI/tool consumption
  // - absolute path for browser select_file and file operations
  latestFrameSessionAssetUri?: string;
  latestFrameAbsolutePath?: string;
  latestFrameTimestamp?: number;
}

export interface RemoteCameraStartParams {
  employeeId: string;
  sessionId: string;
  streamId?: string;
  fps?: number;
  width?: number;
  height?: number;
  label?: string;
  facingMode?: 'user' | 'environment';
}

export interface RemoteCameraConfirmParams {
  streamId: string;
  deviceLabel?: string;
  fps?: number;
  width?: number;
  height?: number;
}

export interface FrameUploadResult {
  success: boolean;
  frameId?: string;
  error?: string;
}

export interface ImageValidationResult {
  valid: boolean;
  mimeType?: string;
  width?: number;
  height?: number;
  error?: string;
}

@singleton()
export class RemoteCameraService {
  private readonly streams = new Map<string, RemoteCameraStreamState>();

  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    @inject(delay(() => LiveStreamControllerService))
    private readonly liveStreamController: LiveStreamControllerService
  ) {}

  /**
   * Create a pending remote camera stream (before client confirms)
   */
  async createPendingStream(params: RemoteCameraStartParams): Promise<RemoteCameraStreamState> {
    const streamId = params.streamId ?? randomUUID();
    const outputDir = this.storageManager.getFullFilePath(
      ['sessions', params.sessionId, 'remote-camera', streamId, 'frames'],
      { ensureDirectory: true }
    );

    const now = new Date().toISOString();
    const label = params.label?.trim() || 'Camera';
    const streamState: RemoteCameraStreamState = {
      streamId,
      employeeId: params.employeeId,
      sessionId: params.sessionId,
      label,
      fps: params.fps ?? 5,
      width: params.width,
      height: params.height,
      facingMode: params.facingMode,
      status: 'pending',
      startedAt: now,
      updatedAt: now,
      outputDir,
      frameCount: 0,
    };

    this.streams.set(streamId, streamState);
    return streamState;
  }

  /**
   * Confirm that the remote client has started capturing
   */
  async confirmStreamStarted(
    params: RemoteCameraConfirmParams
  ): Promise<RemoteCameraStreamState | null> {
    const stream = this.streams.get(params.streamId);
    if (!stream) {
      return null;
    }

    const updated: RemoteCameraStreamState = {
      ...stream,
      status: 'running',
      deviceLabel: params.deviceLabel ?? stream.deviceLabel,
      fps: params.fps ?? stream.fps,
      width: params.width ?? stream.width,
      height: params.height ?? stream.height,
      updatedAt: new Date().toISOString(),
    };

    this.streams.set(params.streamId, updated);
    await this.publishStreamStatus(updated, 'running');
    return updated;
  }

  /**
   * Validate and process an uploaded frame
   */
  async validateImage(data: Buffer, contentType?: string): Promise<ImageValidationResult> {
    // Check size limit
    if (data.length > MAX_FRAME_SIZE) {
      return {
        valid: false,
        error: `Frame too large: ${data.length} bytes (max ${MAX_FRAME_SIZE})`,
      };
    }

    // Validate magic bytes
    const detectedType = this.detectImageType(data);
    if (!detectedType) {
      return {
        valid: false,
        error: 'Invalid image: unrecognized format (must be JPEG, PNG, or WebP)',
      };
    }

    // If content type provided, verify it matches
    if (contentType && !ALLOWED_MIME_TYPES.includes(contentType as any)) {
      return { valid: false, error: `Invalid content type: ${contentType}` };
    }

    // Use sharp to validate and get dimensions
    try {
      const metadata = await sharp(data).metadata();
      if (!metadata.width || !metadata.height) {
        return { valid: false, error: 'Could not read image dimensions' };
      }

      return {
        valid: true,
        mimeType: `image/${detectedType}`,
        width: metadata.width,
        height: metadata.height,
      };
    } catch (err) {
      return {
        valid: false,
        error: `Image validation failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }
  }

  /**
   * Process and store an uploaded frame
   */
  async processFrame(
    streamId: string,
    data: Buffer,
    timestamp?: number,
    providedWidth?: number,
    providedHeight?: number
  ): Promise<FrameUploadResult> {
    const stream = this.streams.get(streamId);
    if (!stream) {
      return { success: false, error: 'Stream not found' };
    }

    if (stream.status !== 'running') {
      return { success: false, error: `Stream not running (status: ${stream.status})` };
    }

    // Validate the image
    const validation = await this.validateImage(data);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    const frameTimestamp = timestamp ?? Date.now();
    const frameId = `frame-${frameTimestamp}-${randomUUID().slice(0, 8)}`;
    const extension =
      validation.mimeType === 'image/png'
        ? 'png'
        : validation.mimeType === 'image/webp'
          ? 'webp'
          : 'jpg';
    const filename = `${frameId}.${extension}`;
    const framePath = path.join(stream.outputDir, filename);

    try {
      // Re-encode the image through sharp to sanitize it
      // This strips any potentially malicious metadata and ensures valid image data
      const sanitizedBuffer = await sharp(data)
        .toFormat(extension === 'png' ? 'png' : extension === 'webp' ? 'webp' : 'jpeg', {
          quality: 85,
        })
        .toBuffer();

      await fs.writeFile(framePath, sanitizedBuffer);

      // Update stream state
      stream.frameCount++;
      stream.updatedAt = new Date().toISOString();
      stream.latestFrameAbsolutePath = framePath;

      const width = validation.width ?? providedWidth ?? 640;
      const height = validation.height ?? providedHeight ?? 480;

      // Create session asset URI
      const assetPath = this.toSessionAssetUri(framePath) ?? framePath;
      stream.latestFrameSessionAssetUri = assetPath;
      stream.latestFrameTimestamp = frameTimestamp;
      const frameEntry: VisualFrame = {
        type: 'visual',
        path: assetPath,
        timestamp: frameTimestamp,
        captureWidth: width,
        captureHeight: height,
        viewportWidth: width,
        viewportHeight: height,
      };

      // Publish to live stream
      await this.liveStreamController.publishEvent(stream.employeeId, stream.sessionId, {
        streamId: stream.streamId,
        sessionId: stream.sessionId,
        employeeId: stream.employeeId,
        appId: 'remote-camera',
        appName: 'Camera',
        windowId: stream.streamId,
        windowName: stream.deviceLabel ?? stream.label,
        timestamp: frameTimestamp,
        frames: [frameEntry],
      });

      // Persist snapshot
      await this.liveStreamController.persistStreamSnapshot({
        employeeId: stream.employeeId,
        sessionId: stream.sessionId,
        streamId: stream.streamId,
        streamType: 'app',
        snapshot: {
          streamId: stream.streamId,
          sessionId: stream.sessionId,
          employeeId: stream.employeeId,
          appId: 'remote-camera',
          appName: 'Camera',
          windowId: stream.streamId,
          windowName: stream.deviceLabel ?? stream.label,
          timestamp: frameTimestamp,
          updatedAt: frameTimestamp,
          status: 'running',
          frames: [frameEntry],
        },
      });

      return { success: true, frameId };
    } catch (err) {
      return {
        success: false,
        error: `Failed to save frame: ${err instanceof Error ? err.message : 'unknown error'}`,
      };
    }
  }

  /**
   * Stop a remote camera stream
   */
  async stopStream(
    streamId: string,
    reason: 'user_stopped' | 'permission_denied' | 'device_disconnected' | 'error' = 'user_stopped'
  ): Promise<boolean> {
    const stream = this.streams.get(streamId);
    if (!stream) {
      return false;
    }

    const newStatus: RemoteCameraStreamStatus = reason === 'error' ? 'error' : 'stopped';
    const updated: RemoteCameraStreamState = {
      ...stream,
      status: newStatus,
      updatedAt: new Date().toISOString(),
    };
    this.streams.set(streamId, updated);

    await this.publishStreamStatus(updated, reason === 'error' ? 'error' : 'ended');
    return true;
  }

  /**
   * Stop all streams for a session
   */
  async stopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    const targets = Array.from(this.streams.values()).filter(
      stream => stream.employeeId === employeeId && stream.sessionId === sessionId
    );

    for (const stream of targets) {
      try {
        await this.stopStream(stream.streamId);
        this.streams.delete(stream.streamId);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /**
   * Get stream by ID
   */
  getStream(streamId: string): RemoteCameraStreamState | null {
    return this.streams.get(streamId) ?? null;
  }

  /**
   * List all active remote camera streams
   */
  listStreams(): RemoteCameraStreamState[] {
    return Array.from(this.streams.values());
  }

  /**
   * Detect image type from magic bytes
   */
  private detectImageType(data: Buffer): 'jpeg' | 'png' | 'webp' | null {
    if (data.length < 12) {
      return null;
    }

    // Check PNG
    if (this.matchesMagicBytes(data, IMAGE_MAGIC_BYTES.png)) {
      return 'png';
    }

    // Check JPEG
    if (this.matchesMagicBytes(data, IMAGE_MAGIC_BYTES.jpeg)) {
      return 'jpeg';
    }

    // Check WebP (RIFF....WEBP)
    if (
      this.matchesMagicBytes(data, IMAGE_MAGIC_BYTES.webp) &&
      data[8] === 0x57 && // W
      data[9] === 0x45 && // E
      data[10] === 0x42 && // B
      data[11] === 0x50 // P
    ) {
      return 'webp';
    }

    return null;
  }

  private matchesMagicBytes(data: Buffer, magic: readonly number[]): boolean {
    for (let i = 0; i < magic.length; i++) {
      if (data[i] !== magic[i]) {
        return false;
      }
    }
    return true;
  }

  private async publishStreamStatus(
    stream: RemoteCameraStreamState,
    status: 'running' | 'ended' | 'error'
  ): Promise<void> {
    const timestamp = Date.now();
    await this.liveStreamController.publishEvent(stream.employeeId, stream.sessionId, {
      streamId: stream.streamId,
      sessionId: stream.sessionId,
      employeeId: stream.employeeId,
      appId: 'remote-camera',
      appName: 'Camera',
      windowId: stream.streamId,
      windowName: stream.deviceLabel ?? stream.label,
      timestamp,
      status,
    });

    await this.liveStreamController.persistStreamSnapshot({
      employeeId: stream.employeeId,
      sessionId: stream.sessionId,
      streamId: stream.streamId,
      streamType: 'app',
      snapshot: {
        streamId: stream.streamId,
        sessionId: stream.sessionId,
        employeeId: stream.employeeId,
        appId: 'remote-camera',
        appName: 'Camera',
        windowId: stream.streamId,
        windowName: stream.deviceLabel ?? stream.label,
        timestamp,
        updatedAt: timestamp,
        status: status === 'running' ? 'running' : status === 'error' ? 'error' : 'ended',
      },
    });
  }

  private toSessionAssetUri(hostPath: string | null | undefined): string | undefined {
    if (!hostPath) {
      return undefined;
    }
    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManager.userDataPath);
    if (!normalizedHost.startsWith(userDataRoot)) {
      return undefined;
    }
    const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
    if (!relative) {
      return undefined;
    }

    const match = relative.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/?(.*)$/);
    if (match) {
      const [, employeeId, sessionId, remaining] = match;
      const encodedAgent = encodeURIComponent(employeeId);
      const encodedSession = encodeURIComponent(sessionId);
      const encodedRest = remaining
        ? remaining
            .split('/')
            .map(segment => encodeURIComponent(segment))
            .join('/')
        : '';
      return encodedRest
        ? `/session-assets/sessions/${encodedSession}/${encodedRest}`
        : `/session-assets/sessions/${encodedSession}`;
    }
    return undefined;
  }
}
