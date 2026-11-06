import { randomUUID } from 'crypto';
import * as path from 'path';
import { delay, inject, singleton } from 'tsyringe';

import type { VisualFrame } from '@aglit-ai/types';
import { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { FileStorageManager } from '../file-storage-manager';
import { CameraCaptureWorker, type CameraDevice } from './camera-capture-worker';

type CameraStreamStatus = 'running' | 'stopped' | 'error';

export type CameraStreamState = {
  streamId: string;
  deviceId: string;
  fps: number;
  width?: number;
  height?: number;
  label: string;
  outputDir: string;
  status: CameraStreamStatus;
  startedAt: string;
  updatedAt: string;
  employeeId: string;
  sessionId: string;
  latestFrameSessionAssetUri?: string;
  latestFrameAbsolutePath?: string;
  latestFrameTimestamp?: number;
};

@singleton()
export class CameraCaptureService {
  private readonly worker = new CameraCaptureWorker();
  private readonly streams = new Map<string, CameraStreamState>();

  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    @inject(delay(() => LiveStreamControllerService))
    private readonly liveStreamController: LiveStreamControllerService
  ) {
    this.worker.setFrameHandler(event => {
      void this.handleFrame(event.streamId, event.path, event.width, event.height, event.timestamp);
    });
  }

  async listDevices(): Promise<CameraDevice[]> {
    return await this.worker.listDevices();
  }

  listStreams(): CameraStreamState[] {
    return Array.from(this.streams.values());
  }

  getStream(streamId: string): CameraStreamState | null {
    return this.streams.get(streamId) ?? null;
  }

  async startStream(params: {
    employeeId: string;
    sessionId: string;
    deviceId?: string;
    fps?: number;
    width?: number;
    height?: number;
    label?: string;
    streamId?: string;
  }): Promise<CameraStreamState> {
    const streamId = params.streamId ?? randomUUID();
    const outputDir = this.storageManager.getFullFilePath(
      ['sessions', params.sessionId, 'camera', streamId, 'frames'],
      { ensureDirectory: true }
    );

    const response = await this.worker.startCapture({
      streamId,
      deviceId: params.deviceId,
      fps: params.fps,
      width: params.width,
      height: params.height,
      outputDir,
    });

    const now = new Date().toISOString();
    const label = params.label?.trim() || 'Camera';
    const streamState: CameraStreamState = {
      streamId: response.streamId,
      deviceId: response.deviceId,
      fps: response.fps,
      width: response.width ?? params.width,
      height: response.height ?? params.height,
      label,
      outputDir: response.outputDir,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      employeeId: params.employeeId,
      sessionId: params.sessionId,
    };

    this.streams.set(streamState.streamId, streamState);

    await this.publishStreamStatus(streamState, 'running');

    return streamState;
  }

  async updateStream(params: {
    streamId: string;
    deviceId?: string;
    fps?: number;
    width?: number;
    height?: number;
    label?: string;
  }): Promise<CameraStreamState | null> {
    const existing = this.streams.get(params.streamId);
    if (!existing) {
      return null;
    }

    const nextLabel = params.label?.trim() || existing.label;
    const needsRestart =
      params.deviceId !== undefined ||
      params.fps !== undefined ||
      params.width !== undefined ||
      params.height !== undefined;

    let updated = { ...existing, label: nextLabel };

    if (needsRestart) {
      await this.worker.stopCapture(existing.streamId).catch(() => undefined);
      const response = await this.worker.startCapture({
        streamId: existing.streamId,
        deviceId: params.deviceId ?? existing.deviceId,
        fps: params.fps ?? existing.fps,
        width: params.width ?? existing.width,
        height: params.height ?? existing.height,
        outputDir: existing.outputDir,
      });

      updated = {
        ...updated,
        deviceId: response.deviceId,
        fps: response.fps,
        width: response.width ?? updated.width,
        height: response.height ?? updated.height,
        status: 'running',
        updatedAt: new Date().toISOString(),
      };

      await this.publishStreamStatus(updated, 'running');
    } else {
      updated = {
        ...updated,
        updatedAt: new Date().toISOString(),
      };
    }

    this.streams.set(updated.streamId, updated);
    return updated;
  }

  async stopStream(
    streamId: string,
    options: { reason?: 'ended' | 'error'; remove?: boolean } = {}
  ): Promise<boolean> {
    const existing = this.streams.get(streamId);
    if (!existing) {
      return false;
    }

    await this.worker.stopCapture(streamId).catch(() => undefined);

    const reason = options.reason ?? 'ended';
    const updated: CameraStreamState = {
      ...existing,
      status: reason === 'error' ? 'error' : 'stopped',
      updatedAt: new Date().toISOString(),
    };
    if (options.remove) {
      this.streams.delete(streamId);
    } else {
      this.streams.set(streamId, updated);
    }

    await this.publishStreamStatus(updated, reason === 'error' ? 'error' : 'ended');

    return true;
  }

  async stopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    const targets = Array.from(this.streams.values()).filter(
      stream => stream.employeeId === employeeId && stream.sessionId === sessionId
    );

    for (const stream of targets) {
      try {
        await this.stopStream(stream.streamId, { remove: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private async handleFrame(
    streamId: string,
    hostPath: string,
    width: number,
    height: number,
    timestamp: number
  ): Promise<void> {
    const stream = this.streams.get(streamId);
    if (!stream || stream.status !== 'running') {
      return;
    }

    const assetPath = this.toSessionAssetUri(hostPath) ?? hostPath;
    stream.latestFrameAbsolutePath = hostPath;
    stream.latestFrameSessionAssetUri = assetPath;
    stream.latestFrameTimestamp = timestamp;
    const frameEntry: VisualFrame = {
      type: 'visual',
      path: assetPath,
      timestamp,
      captureWidth: width,
      captureHeight: height,
      viewportWidth: width,
      viewportHeight: height,
    };

    stream.updatedAt = new Date().toISOString();

    await this.liveStreamController.publishEvent(stream.employeeId, stream.sessionId, {
      streamId: stream.streamId,
      sessionId: stream.sessionId,
      employeeId: stream.employeeId,
      appId: 'camera',
      appName: 'Camera',
      windowId: stream.streamId,
      windowName: stream.label,
      timestamp,
      frames: [frameEntry],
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
        appId: 'camera',
        appName: 'Camera',
        windowId: stream.streamId,
        windowName: stream.label,
        timestamp,
        updatedAt: timestamp,
        status: 'running',
        frames: [frameEntry],
      },
    });
  }

  private async publishStreamStatus(
    stream: CameraStreamState,
    status: 'running' | 'ended' | 'error'
  ) {
    const timestamp = Date.now();
    await this.liveStreamController.publishEvent(stream.employeeId, stream.sessionId, {
      streamId: stream.streamId,
      sessionId: stream.sessionId,
      employeeId: stream.employeeId,
      appId: 'camera',
      appName: 'Camera',
      windowId: stream.streamId,
      windowName: stream.label,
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
        appId: 'camera',
        appName: 'Camera',
        windowId: stream.streamId,
        windowName: stream.label,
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
