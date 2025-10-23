import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import type { FileStorageManager } from '../services/core/file-storage-manager';

export interface SessionLiveStreamRouterDependencies {
  storageManager: FileStorageManager;
}

interface SessionLiveStreamState {
  [streamId: string]: unknown;
}

const readSessionLiveStreamState = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string
): SessionLiveStreamState => {
  try {
    const baseDir = storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'live-streams'],
      { ensureDirectory: true }
    );
    const statePath = path.join(baseDir, 'state.json');

    if (!fs.existsSync(statePath)) {
      return {};
    }

    const raw = fs.readFileSync(statePath, 'utf-8');
    if (!raw.trim()) {
      return {};
    }

    const parsed = JSON.parse(raw) as SessionLiveStreamState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    console.warn(
      `⚠️ [SessionLiveStreamRouter] Failed to read live stream state for agent=${agentId} session=${sessionId}:`,
      error
    );
    return {};
  }
};

export function createSessionLiveStreamRouter(
  deps: SessionLiveStreamRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-live-streams',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  const { storageManager } = deps;

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId',
    method: 'GET',
    handler: async (req: Request, res: Response) => {
      const { agentId, sessionId } = req.params;
      if (!agentId || !sessionId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'agentId and sessionId are required',
        });
        return;
      }

      const state = readSessionLiveStreamState(storageManager, agentId, sessionId);
      const requestedStreamId =
        typeof req.query.streamId === 'string' && req.query.streamId.trim().length > 0
          ? req.query.streamId.trim()
          : undefined;

      if (requestedStreamId) {
        const streamEntry = state[requestedStreamId];
        if (!streamEntry) {
          res.status(404).json({
            success: false,
            error: 'stream_not_found',
            message: `Stream ${requestedStreamId} not found for session`,
          });
          return;
        }
        res.json({
          success: true,
          agentId,
          sessionId,
          streamId: requestedStreamId,
          stream: streamEntry,
        });
        return;
      }

      res.json({
        success: true,
        agentId,
        sessionId,
        streams: state,
      });
    },
  });

  baseRouter.registerRoute({
    path: '/:agentId/:sessionId/streams/:streamId',
    method: 'GET',
    handler: async (req: Request, res: Response) => {
      const { agentId, sessionId, streamId } = req.params;
      if (!agentId || !sessionId || !streamId) {
        res.status(400).json({
          success: false,
          error: 'missing_parameters',
          message: 'agentId, sessionId, and streamId are required',
        });
        return;
      }

      const decodedStreamId = decodeURIComponent(streamId);
      const state = readSessionLiveStreamState(storageManager, agentId, sessionId);
      const streamEntry = state[decodedStreamId];

      if (!streamEntry) {
        res.status(404).json({
          success: false,
          error: 'stream_not_found',
          message: `Stream ${decodedStreamId} not found for session`,
        });
        return;
      }

      res.json({
        success: true,
        agentId,
        sessionId,
        streamId: decodedStreamId,
        stream: streamEntry,
      });
    },
  });

  return baseRouter.getRouter();
}
