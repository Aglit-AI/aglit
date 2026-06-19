import * as fs from 'fs';
import * as path from 'path';

import { LiveStream, ManagedStreamType, VisualFrame, getDefaultAppName } from '@aglit-ai/types';

import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../../../../config/app-scheme';
import { PathManager } from '../../../../../utils/path-manager';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type EmitLiveStreamInput = {
  appId: string;
  windowId: string;
  appName?: string;
  windowName?: string;
  display_name?: string;
  displayName?: string;
  alias?: string;
  streamId?: string;
  streamType?: string;
  status?: 'running' | 'ended' | 'error';
  framePath?: string;
  frameBase64?: string;
  frameFormat?: 'jpeg' | 'png';
  frameTimestamp?: number;
};

type EmitLiveStreamOutput = {
  success: boolean;
  streamId: string;
  framePath: string;
  appId: string;
  windowId: string;
  status: 'running' | 'ended' | 'error';
};

const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

const normalizeBase64 = (value: string): string => {
  const marker = 'base64,';
  const index = value.indexOf(marker);
  return index >= 0 ? value.slice(index + marker.length) : value;
};

const resolveSessionAssetUri = (
  agentId: string,
  sessionId: string,
  relativeSegments: string[]
): string => {
  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedSegments = relativeSegments.map(segment =>
    encodeURIComponent(segment).replace(/%2F/gi, '/')
  );
  return `/session-assets/sessions/${encodedSession}/${encodedSegments.join('/')}`;
};

const resolveSessionAssetHostPath = (
  agentId: string,
  sessionId: string,
  relativeSegments: string[]
): string => {
  return path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    ...relativeSegments
  );
};

const parseSessionAssetToHostPath = (
  agentId: string,
  sessionId: string,
  assetPath: string
): string | null => {
  if (isAnySessionAssetUri(assetPath)) {
    const withoutScheme = stripAnySessionAssetScheme(assetPath);
    if (withoutScheme) {
      const match = withoutScheme.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
      if (match) {
        const [, matchedAgent, matchedSession, rest] = match;
        if (matchedAgent === agentId && matchedSession === sessionId) {
          return resolveSessionAssetHostPath(agentId, sessionId, rest.split('/'));
        }
      }
    }
  }

  const match = assetPath.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (match) {
    const [, matchedAgent, matchedSession, rest] = match;
    if (matchedAgent === agentId && matchedSession === sessionId) {
      return resolveSessionAssetHostPath(agentId, sessionId, rest.split('/'));
    }
  }

  return null;
};

const normalizeStreamType = (value?: string): ManagedStreamType => {
  switch (value) {
    case 'browser':
    case 'desktop':
    case 'app':
    case 'terminal':
    case 'file':
      return value;
    default:
      return 'app';
  }
};

export class EmitLiveStreamTool extends BaseTool {
  constructor(private readonly liveStreamController: LiveStreamControllerService) {
    super();
  }

  get id(): string {
    return 'internal_livestream_emit_frame';
  }

  get name(): string {
    return 'internal_livestream_emit_frame';
  }

  get description(): string {
    return 'Emit a live stream frame from a tool by uploading an image and tagging it with app and window metadata.';
  }

  get shortDescription(): string {
    return 'Emit a live stream frame';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(args: EmitLiveStreamInput, context?: ToolExecutionContext) {
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;
    if (!agentId || !sessionId) {
      return this.createErrorResult('Session context required to emit a live stream frame.');
    }

    const appId = args.appId?.trim();
    const windowId = args.windowId?.trim();
    if (!appId || !windowId) {
      return this.createErrorResult('appId and windowId are required.');
    }

    const streamId =
      args.streamId?.trim() || sanitizeForPath(`${appId}-${windowId}-${Date.now().toString(36)}`);
    const timestamp = typeof args.frameTimestamp === 'number' ? args.frameTimestamp : Date.now();
    const status = args.status ?? 'running';
    const frameFormat = args.frameFormat ?? 'jpeg';

    const sanitizedAppId = sanitizeForPath(appId);
    const sanitizedWindowId = sanitizeForPath(windowId);
    const fileName = `frame-${timestamp}.${frameFormat === 'png' ? 'png' : 'jpg'}`;
    const assetSegments = ['live-streams', sanitizedAppId, sanitizedWindowId, fileName];
    const sessionAssetPath = resolveSessionAssetUri(agentId, sessionId, assetSegments);
    const hostPath = resolveSessionAssetHostPath(agentId, sessionId, assetSegments);

    try {
      fs.mkdirSync(path.dirname(hostPath), { recursive: true });

      if (args.frameBase64) {
        const normalized = normalizeBase64(args.frameBase64);
        fs.writeFileSync(hostPath, Buffer.from(normalized, 'base64'));
      } else if (args.framePath) {
        const existingHostPath = parseSessionAssetToHostPath(agentId, sessionId, args.framePath);
        if (existingHostPath) {
          fs.copyFileSync(existingHostPath, hostPath);
        } else {
          const resolvedPath = path.resolve(args.framePath);
          if (!fs.existsSync(resolvedPath)) {
            return this.createErrorResult(`Frame path not found: ${args.framePath}`);
          }
          fs.copyFileSync(resolvedPath, hostPath);
        }
      } else {
        return this.createErrorResult('frameBase64 or framePath is required.');
      }
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to write live stream frame.');
    }

    const appName = args.appName?.trim() || getDefaultAppName(appId);
    const windowName = args.windowName?.trim() || appName || appId;
    const displayName =
      (typeof args.displayName === 'string' && args.displayName.trim()) ||
      (typeof args.display_name === 'string' && args.display_name.trim()) ||
      undefined;
    const alias =
      typeof args.alias === 'string' && args.alias.trim() ? args.alias.trim() : undefined;

    const frame: VisualFrame = {
      type: 'visual',
      path: sessionAssetPath,
      timestamp,
    };

    const snapshot: LiveStream = {
      streamId,
      ...(displayName ? { displayName } : {}),
      ...(alias ? { alias } : {}),
      sessionId,
      agentId,
      appId,
      appName,
      windowId,
      windowName,
      status,
      timestamp,
      updatedAt: timestamp,
      frames: [frame],
    };

    try {
      await this.liveStreamController.publishEvent(agentId, sessionId, snapshot);
      await this.liveStreamController.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: normalizeStreamType(args.streamType),
        snapshot,
      });
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to publish live stream frame.');
    }

    const output: EmitLiveStreamOutput = {
      success: true,
      streamId,
      framePath: sessionAssetPath,
      appId,
      windowId,
      status,
    };

    return this.createSuccessResult(output);
  }
}
