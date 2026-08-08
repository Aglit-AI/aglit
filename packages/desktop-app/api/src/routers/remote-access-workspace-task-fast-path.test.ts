/// <reference types="jest" />
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

const streamWeb = require('node:stream/web') as {
  ReadableStream?: typeof globalThis.ReadableStream;
  WritableStream?: typeof globalThis.WritableStream;
  TransformStream?: typeof globalThis.TransformStream;
};
const workerThreads = require('node:worker_threads') as {
  MessagePort?: typeof globalThis.MessagePort;
  MessageChannel?: typeof globalThis.MessageChannel;
};
if (typeof globalThis.ReadableStream === 'undefined' && streamWeb.ReadableStream) {
  (globalThis as any).ReadableStream = streamWeb.ReadableStream;
}
if (typeof globalThis.WritableStream === 'undefined' && streamWeb.WritableStream) {
  (globalThis as any).WritableStream = streamWeb.WritableStream;
}
if (typeof globalThis.TransformStream === 'undefined' && streamWeb.TransformStream) {
  (globalThis as any).TransformStream = streamWeb.TransformStream;
}
if (typeof globalThis.MessagePort === 'undefined' && workerThreads.MessagePort) {
  (globalThis as any).MessagePort = workerThreads.MessagePort;
}
if (typeof globalThis.MessageChannel === 'undefined' && workerThreads.MessageChannel) {
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}

const mockTaskService = {
  createTask: jest.fn(async (payload: any) => ({
    id: 'task-created',
    ticketId: 'AGLE-900',
    createdAt: '2026-07-14T17:00:00.000Z',
    updatedAt: '2026-07-14T17:00:00.000Z',
    ...payload,
  })),
  getTaskForExecution: jest.fn(async (taskId: string, workspaceId?: string) => ({
    id: taskId,
    name: 'SOTA Basic Eval',
    source: `workspace:${workspaceId ?? '46fb942c6f30c888a746928b04a33b7a'}`,
    workspaceId,
    requestedByEmail: 'owner@example.com',
    status: 'active',
    trigger: [],
    sequence: {},
  })),
  getTask: jest.fn(async (taskId: string) => ({
    id: taskId,
    name: 'SOTA Basic Eval',
    source: 'workspace:46fb942c6f30c888a746928b04a33b7a',
    status: 'active',
    trigger: [],
    sequence: {},
  })),
  listTasks: jest.fn(async () => [
    {
      id: 'xai-sample-benchmark-on-demand',
      name: 'SOTA Basic Eval',
      source: 'workspace:46fb942c6f30c888a746928b04a33b7a',
      status: 'active',
      trigger: [],
      sequence: {},
    },
  ]),
  getTaskRunList: jest.fn(async () => ({
    success: true,
    taskId: 'xai-sample-benchmark-on-demand',
    runs: [{ id: 'run-1', taskId: 'xai-sample-benchmark-on-demand', status: 'running' }],
  })),
  getTaskRunDetail: jest.fn(async () => ({
    success: true,
    taskId: 'xai-sample-benchmark-on-demand',
    run: {
      id: 'run-1',
      taskId: 'xai-sample-benchmark-on-demand',
      status: 'running',
      logs: [],
    },
  })),
};

const mockTaskSchedulerService = {
  runTaskNow: jest.fn(async () => ({
    runId: 'run-1',
    sessionId: 'task-session-1',
  })),
};

const mockAgentManagementService = {
  sendTaskCreatedPushNotification: jest.fn(async () => undefined),
};

const taskImageStorageRoots: string[] = [];
const mockFileStorageManager = {
  getFullFilePath: jest.fn((segments: string[]) => {
    const root = taskImageStorageRoots[0];
    if (!root) throw new Error('Task image test storage is not initialized');
    return path.join(root, ...segments);
  }),
};

jest.mock('../middleware/remote-api-access-security-middleware.js', () => ({
  remoteAccessSecurity: jest.fn(),
}));
jest.mock('../config/remote-config.js', () => ({
  getRemoteInfraConfig: () => ({
    managementApiUrl: 'https://app.aglit.ai/api',
    features: { publicChatEnabled: true },
  }),
}));
jest.mock('../services/core/datadog-metrics.js', () => ({
  getDatadogMetricsClient: () => ({ enabled: false, send: jest.fn() }),
}));
jest.mock('./remote-camera-subrouter.js', () => ({ addRemoteCameraRoutes: jest.fn() }));
jest.mock('./voice-subrouter.js', () => ({ addVoiceRoutes: jest.fn() }));
jest.mock('./mimic-subrouter.js', () => ({ addMimicRoutes: jest.fn() }));
jest.mock('./remote-access-assets-server', () => ({
  RemoteAccessAssetsServer: {
    loadChatResources: jest.fn(),
    setPublicChatSessionCookie: jest.fn(),
    clearPublicChatSessionCookie: jest.fn(),
    renderChatPage: jest.fn(),
  },
}));
jest.mock('../services/package/aglit-reference-api-key-service.js', () => ({
  validateAgentOrAglitApiKey: jest.fn(),
  resolveAglitReferenceAccessByReferenceId: jest.fn(),
}));
jest.mock('../utils/public-api-client.js', () => ({
  createDesktopPublicApiClient: () => ({ invoke: jest.fn(async () => ({ ok: true })) }),
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'TaskService' || token === 'TaskService') {
        return mockTaskService;
      }
      if (token?.name === 'TaskSchedulerService' || token === 'TaskSchedulerService') {
        return mockTaskSchedulerService;
      }
      if (token?.name === 'AgentManagementService' || token === 'AgentManagementService') {
        return mockAgentManagementService;
      }
      if (token?.name === 'FileStorageManager' || token === 'FileStorageManager') {
        return mockFileStorageManager;
      }
      return {};
    }),
    isRegistered: jest.fn(() => false),
    register: jest.fn(),
    registerSingleton: jest.fn(),
    resolveAll: jest.fn(() => []),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

import { __testOnly__ } from './remote-access-workspace-task-fast-path';

describe('remote-access-workspace-task-fast-path', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    taskImageStorageRoots.push(fs.mkdtempSync(path.join(os.tmpdir(), 'task-fast-path-image-')));
  });

  afterEach(() => {
    for (const root of taskImageStorageRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists authenticated origin scope and notifies the exact creating session', async () => {
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:create',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'create',
          name: 'Verify rich notification routing',
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
          requestedByEmail: 'Allen@aglit.ai',
          allowedNotificationRecipientEmails: ['Allen@aglit.ai'],
          status: 'active',
        },
      },
    };
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    const handled = await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
      payload as any,
      '5c380cb04542b8c3a1d56ae108cd7c7d',
      response,
      { agentId: 'aglit-agle-agent', sessionId: 'creating-session' }
    );

    expect(handled).toBe(true);
    expect(mockTaskService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        requestedByEmail: 'allen@aglit.ai',
        allowedNotificationRecipientEmails: ['allen@aglit.ai'],
        sequence: expect.objectContaining({
          tool: expect.objectContaining({
            config: expect.objectContaining({ agentId: 'aglit-agle-agent' }),
          }),
        }),
      })
    );
    expect(mockAgentManagementService.sendTaskCreatedPushNotification).toHaveBeenCalledWith(
      'aglit-agle-agent',
      'Agle',
      'task-created',
      'Verify rich notification routing',
      expect.objectContaining({
        workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        allowedNotificationRecipientEmails: ['allen@aglit.ai'],
      })
    );
    expect(mockTaskService.createTask).toHaveBeenCalledWith(
      expect.not.objectContaining({ chatSessionId: expect.anything() })
    );
    expect(mockAgentManagementService.sendTaskCreatedPushNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.not.objectContaining({ sessionId: expect.anything() })
    );
  });

  it('materializes task images and preserves them in task, preview, and notification payloads', async () => {
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:create-image',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'create',
          name: 'Verify visual task context',
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
          images: [
            {
              dataUrl: `data:image/png;base64,${pngBase64}`,
              name: 'context.png',
              mimeType: 'image/png',
            },
          ],
        },
      },
    };
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    const handled = await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
      payload as any,
      '5c380cb04542b8c3a1d56ae108cd7c7d',
      response,
      { agentId: 'aglit-agle-agent', sessionId: 'creating-session' }
    );

    expect(handled).toBe(true);
    const createPayload = mockTaskService.createTask.mock.calls.at(-1)?.[0] as any;
    expect(createPayload.imageAttachments).toEqual([
      expect.objectContaining({
        imageAssetUri: expect.stringMatching(
          /^\/session-assets\/aglit-agle-agent\/creating-session\/task-images\/[^/]+\.png$/
        ),
        name: 'context.png',
        mimeType: 'image/png',
      }),
    ]);
    expect(createPayload.sequence.tool.config.metadata).toEqual(
      expect.objectContaining({
        taskImageAttachments: createPayload.imageAttachments,
        uiPreview: expect.objectContaining({
          imageUrl: createPayload.imageAttachments[0].imageAssetUri,
        }),
      })
    );
    expect(createPayload.sequence.tool.config.arguments.attachments).toContainEqual({
      path: createPayload.imageAttachments[0].imageAssetUri,
      label: 'context.png',
    });
    expect(mockAgentManagementService.sendTaskCreatedPushNotification).toHaveBeenCalledWith(
      'aglit-agle-agent',
      'Agle',
      'task-created',
      'Verify visual task context',
      expect.objectContaining({
        imageUrl: createPayload.imageAttachments[0].imageAssetUri,
      })
    );
  });

  it('returns a direct JSON-RPC success payload for workspace task runs', async () => {
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:test',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'xai-sample-benchmark-on-demand',
          workspaceId: '46fb942c6f30c888a746928b04a33b7a',
          defaultWorkspaceId: '46fb942c6f30c888a746928b04a33b7a',
          requestedByEmail: 'allen@aglit.ai',
        },
      },
    };

    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    const handled = await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
      payload as any,
      '46fb942c6f30c888a746928b04a33b7a',
      response
    );

    expect(handled).toBe(true);
    expect(mockTaskSchedulerService.runTaskNow).toHaveBeenCalledTimes(1);
    expect(mockTaskSchedulerService.runTaskNow).toHaveBeenCalledWith(
      'xai-sample-benchmark-on-demand',
      expect.objectContaining({
        runtime: expect.objectContaining({
          taskExecution: expect.objectContaining({
            autoApproveTools: false,
          }),
          toolExecutionContext: expect.objectContaining({
            requestedByEmail: 'allen@aglit.ai',
            remoteAuth: { authMode: 'email', userEmail: 'allen@aglit.ai' },
          }),
        }),
      })
    );
    expect(mockTaskService.getTaskForExecution).toHaveBeenCalledWith(
      'xai-sample-benchmark-on-demand',
      '46fb942c6f30c888a746928b04a33b7a'
    );
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: '2.0',
        id: 'tool:test',
        result: expect.objectContaining({
          isError: false,
          _meta: expect.objectContaining({
            result: expect.objectContaining({
              success: true,
              action: 'run',
              taskId: 'xai-sample-benchmark-on-demand',
              runId: 'run-1',
              sessionId: 'task-session-1',
            }),
          }),
        }),
      })
    );
  });

  it('returns durable task state without hydrating runs on the list hot path', async () => {
    mockTaskService.listTasks.mockResolvedValueOnce([
      {
        id: 'xai-sample-benchmark-on-demand',
        name: 'SOTA Basic Eval',
        source: 'workspace:46fb942c6f30c888a746928b04a33b7a',
        status: 'draft',
        trigger: [],
        sequence: {},
        latestRun: {
          id: 'run-heavy',
          actionSnapshot: { logs: ['detail that belongs in get/get_run'] },
        },
        latestRunStatus: 'running',
      },
    ]);
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:list',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'list',
          workspaceId: '46fb942c6f30c888a746928b04a33b7a',
          defaultWorkspaceId: '46fb942c6f30c888a746928b04a33b7a',
        },
      },
    };

    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    const handled = await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
      payload as any,
      '46fb942c6f30c888a746928b04a33b7a',
      response
    );

    expect(handled).toBe(true);
    expect(mockTaskService.listTasks).toHaveBeenCalledWith({
      workspaceId: '46fb942c6f30c888a746928b04a33b7a',
      includeLatestRuns: false,
      includeFastRunState: false,
    });
    expect(mockTaskService.getTaskRunList).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        result: expect.objectContaining({
          _meta: expect.objectContaining({
            result: expect.objectContaining({
              tasks: [
                expect.objectContaining({
                  id: 'xai-sample-benchmark-on-demand',
                  status: 'draft',
                }),
              ],
            }),
          }),
        }),
      })
    );
    const listedTask = response.json.mock.calls[0][0].result._meta.result.tasks[0];
    expect(listedTask.latestRunStatus).toBe('running');
    expect(listedTask.latestRun).toBeUndefined();
  });

  it('bounds and paginates the direct task list fast path', async () => {
    mockTaskService.listTasks.mockResolvedValueOnce(
      Array.from({ length: 12 }, (_, index) => ({
        id: `task-${index}`,
        name: `Task ${index}`,
        source: 'workspace:46fb942c6f30c888a746928b04a33b7a',
        status: 'active',
        trigger: [],
        sequence: {},
      }))
    );
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:list-page',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'list',
          workspaceId: '46fb942c6f30c888a746928b04a33b7a',
          limit: 5,
          cursor: 'offset:5',
        },
      },
    };
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() } as any;

    expect(
      await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
        payload as any,
        '46fb942c6f30c888a746928b04a33b7a',
        response
      )
    ).toBe(true);
    const result = response.json.mock.calls[0][0].result._meta.result;
    expect(result).toMatchObject({ total: 12, hasMore: true, nextCursor: 'offset:10' });
    expect(result.tasks.map((task: { id: string }) => task.id)).toEqual([
      'task-5',
      'task-6',
      'task-7',
      'task-8',
      'task-9',
    ]);
  });

  it('preserves explicit task autopilot requests', async () => {
    const payload = {
      jsonrpc: '2.0',
      id: 'tool:test-autopilot',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'xai-sample-benchmark-on-demand',
          workspaceId: '46fb942c6f30c888a746928b04a33b7a',
          autoApproveTools: true,
        },
      },
    };

    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    const handled = await __testOnly__.tryHandleDirectWorkspaceTaskToolExecution(
      payload as any,
      '46fb942c6f30c888a746928b04a33b7a',
      response
    );

    expect(handled).toBe(true);
    expect(mockTaskSchedulerService.runTaskNow).toHaveBeenCalledWith(
      'xai-sample-benchmark-on-demand',
      expect.objectContaining({
        runtime: expect.objectContaining({
          taskExecution: expect.objectContaining({
            autoApproveTools: true,
          }),
        }),
      })
    );
  });

  it('parses canonical session frame asset paths', () => {
    const canonical = __testOnly__.parseSessionAssetFramePath(
      '/session-assets/sessions/chat-session-2/desktop/display-1/live-stream/frame-456.png',
      'fallback-agent'
    );
    expect(canonical).toEqual({
      frameAgentId: 'fallback-agent',
      frameSessionId: 'chat-session-2',
      relativeFramePath: 'desktop/display-1/live-stream/frame-456.png',
      isWorkspaceSessionFirstShape: true,
    });
  });

  it('normalizes app-scheme session frame paths to session-assets paths', () => {
    const normalized = __testOnly__.normalizePreviewFramePathForRemote(
      'aglit-ai://session/sessions/chat-session-3/desktop/display-1/live-stream/frame-789.png',
      'fallback-agent',
      'chat-session-3'
    );
    expect(normalized).toBe(
      '/session-assets/sessions/chat-session-3/desktop/display-1/live-stream/frame-789.png'
    );

    const parsed = __testOnly__.parseSessionAssetFramePath(normalized!, 'fallback-agent');
    expect(parsed).toEqual({
      frameAgentId: 'fallback-agent',
      frameSessionId: 'chat-session-3',
      relativeFramePath: 'desktop/display-1/live-stream/frame-789.png',
      isWorkspaceSessionFirstShape: true,
    });
  });

  it('does not rewrite canonical session-assets frame paths', () => {
    const normalized = __testOnly__.normalizePreviewFramePathForRemote(
      '/session-assets/sessions/task-xai-sample-1/desktop/display-1/live-stream/frame-foo.png?cache=swr',
      'fallback-agent',
      'task-xai-sample-1'
    );
    expect(normalized).toBe(
      '/session-assets/sessions/task-xai-sample-1/desktop/display-1/live-stream/frame-foo.png?cache=swr'
    );

    const parsed = __testOnly__.parseSessionAssetFramePath(normalized!, 'fallback-agent');
    expect(parsed).toEqual({
      frameAgentId: 'fallback-agent',
      frameSessionId: 'task-xai-sample-1',
      relativeFramePath: 'desktop/display-1/live-stream/frame-foo.png',
      isWorkspaceSessionFirstShape: true,
    });
  });

  it('rejects legacy session-assets frame paths', () => {
    const canonical = __testOnly__.parseSessionAssetFramePath(
      '/session-assets/sessions/task-xai-sample-1/desktop/display-1/live-stream/frame-foo.png',
      'fallback-agent'
    );
    expect(canonical).toEqual({
      frameAgentId: 'fallback-agent',
      frameSessionId: 'task-xai-sample-1',
      relativeFramePath: 'desktop/display-1/live-stream/frame-foo.png',
      isWorkspaceSessionFirstShape: true,
    });

    const legacy = __testOnly__.parseSessionAssetFramePath(
      '/session-assets/agents/legacy-agent/sessions/task-xai-sample-1/desktop/display-1/live-stream/frame-foo.png',
      'fallback-agent'
    );
    expect(legacy).toBeNull();
  });

  it('normalizes duplicated stream path for session-first desktop frame assets', () => {
    const workspaceFirstDuplicate = __testOnly__.parseSessionAssetFramePath(
      '/session-assets/sessions/task-xai-sample-desktop-session/desktop/display-1/live-stream/desktop/display-1/frame-foo.png',
      'fallback-agent'
    );
    expect(workspaceFirstDuplicate).toEqual({
      frameAgentId: 'fallback-agent',
      frameSessionId: 'task-xai-sample-desktop-session',
      relativeFramePath: 'desktop/display-1/live-stream/desktop/display-1/frame-foo.png',
      isWorkspaceSessionFirstShape: true,
    });
  });
});
