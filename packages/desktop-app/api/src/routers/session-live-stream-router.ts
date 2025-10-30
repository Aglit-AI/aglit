import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import type { TerminalService } from '../services/core/terminal-service';
import { sanitizeStreamId } from '../utils/stream-snapshot-utils';

export interface SessionLiveStreamRouterDependencies {
  storageManager: FileStorageManager;
  terminalService: TerminalService;
}

interface SessionLiveStreamState {
  [streamId: string]: unknown;
}

const readSessionLiveStreamState = (
  storageManager: FileStorageManager,
  terminalService: TerminalService,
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
      const empty: SessionLiveStreamState = {};
      enrichWithTerminalBacklogs(storageManager, terminalService, agentId, sessionId, empty);
      return empty;
    }

    const raw = fs.readFileSync(statePath, 'utf-8');
    if (!raw.trim()) {
      return {};
    }

    const parsed = JSON.parse(raw) as SessionLiveStreamState;
    const state = parsed && typeof parsed === 'object' ? parsed : {};

    enrichWithTerminalBacklogs(storageManager, terminalService, agentId, sessionId, state);

    return state;
  } catch (error) {
    console.warn(
      `⚠️ [SessionLiveStreamRouter] Failed to read live stream state for agent=${agentId} session=${sessionId}:`,
      error
    );
    const fallback: SessionLiveStreamState = {};
    enrichWithTerminalBacklogs(storageManager, terminalService, agentId, sessionId, fallback);
    return fallback;
  }
};

const enrichWithTerminalBacklogs = (
  storageManager: FileStorageManager,
  terminalService: TerminalService,
  agentId: string,
  sessionId: string,
  state: SessionLiveStreamState
) => {
  try {
    const terminalsDir = storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'terminals'],
      { ensureDirectory: false }
    );

    if (!fs.existsSync(terminalsDir)) {
      return;
    }

    const terminalIds = fs
      .readdirSync(terminalsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .filter(name => name && !name.startsWith('.'));

    for (const terminalId of terminalIds) {
      const terminalJsonPath = path.join(terminalsDir, terminalId, 'terminal.json');
      if (!fs.existsSync(terminalJsonPath)) {
        continue;
      }

      let parsed: Record<string, unknown> | null = null;
      try {
        const raw = fs.readFileSync(terminalJsonPath, 'utf-8');
        parsed = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : null;
      } catch (error) {
        console.warn(
          `⚠️ [SessionLiveStreamRouter] Failed to parse terminal backlog for ${terminalId}:`,
          error
        );
        continue;
      }

      if (!parsed) {
        continue;
      }

      const metadataRecord =
        parsed.metadata && typeof parsed.metadata === 'object'
          ? (parsed.metadata as Record<string, unknown>)
          : {};
      const backlogRecord =
        parsed.terminalBacklog && typeof parsed.terminalBacklog === 'object'
          ? (parsed.terminalBacklog as Record<string, unknown>)
          : null;
      const backlogContent =
        typeof backlogRecord?.content === 'string'
          ? backlogRecord.content
          : typeof backlogRecord === 'string'
            ? backlogRecord
            : '';

      if (!backlogContent || backlogContent.trim().length === 0) {
        continue;
      }

      const sanitizedTerminalId = sanitizeStreamId(terminalId);
      const streamId = `${sessionId}:terminal_${sanitizedTerminalId}`;

      const existingEntry = state[streamId];
      if (existingEntry && typeof existingEntry === 'object') {
        const existingMedia = (existingEntry as Record<string, unknown>).media;
        if (
          existingMedia &&
          typeof existingMedia === 'object' &&
          (existingMedia as Record<string, unknown>).kind === 'text' &&
          typeof (existingMedia as Record<string, unknown>).text === 'string' &&
          ((existingMedia as Record<string, unknown>).text as string).trim().length > 0
        ) {
          continue;
        }
      }

      const updatedAtRaw = backlogRecord?.updatedAt;
      const updatedAt =
        typeof updatedAtRaw === 'string'
          ? Date.parse(updatedAtRaw) || Date.now()
          : typeof updatedAtRaw === 'number' && Number.isFinite(updatedAtRaw)
            ? updatedAtRaw
            : Date.now();

      const terminalTitle =
        (typeof metadataRecord.terminalTitle === 'string' && metadataRecord.terminalTitle.trim()) ||
        (typeof metadataRecord.terminalProfileName === 'string' &&
          metadataRecord.terminalProfileName.trim()) ||
        'Terminal';

      const terminalMetadata: Record<string, unknown> = {
        ...metadataRecord,
        terminalSessionId: terminalId,
        terminalStreamId: sanitizedTerminalId,
        isTerminalStream: true,
        streamSubtype:
          typeof metadataRecord.streamSubtype === 'string'
            ? metadataRecord.streamSubtype
            : 'terminal_log',
        source:
          typeof metadataRecord.source === 'string' ? metadataRecord.source : 'terminal',
        provider:
          typeof metadataRecord.provider === 'string' ? metadataRecord.provider : 'terminal',
      };

      // Check if terminal is still running before setting status
      const isLive = terminalService.hasLiveSession(terminalId);

      state[streamId] = {
        streamId,
        streamType: 'terminal',
        title: terminalTitle,
        toolName: terminalTitle,
        status: isLive ? 'running' : 'ended',
        updatedAt,
        media: {
          kind: 'text',
          text: backlogContent,
          label: terminalTitle,
          format: 'ansi',
          metadata: terminalMetadata,
        }, 
        interaction: {
          actions: ['type'],
          target: 'terminal',
          requiresFocus: true,
        },
      };
    }
  } catch (error) {
    console.warn(
      `⚠️ [SessionLiveStreamRouter] Failed to enrich terminal backlogs for agent=${agentId} session=${sessionId}:`,
      error
    );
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

  const { storageManager, terminalService } = deps;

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

      const state = readSessionLiveStreamState(storageManager, terminalService, agentId, sessionId);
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
      const state = readSessionLiveStreamState(storageManager, terminalService, agentId, sessionId);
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
