import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

import express from 'express';
import { container } from 'tsyringe';

import { ApiKeyService } from '../services/auth/api-key-service';

jest.mock('mime', () => ({
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    if (type === 'json') {
      return 'application/json';
    }
    if (type === 'form' || type === 'urlencoded' || type === 'form-data') {
      return 'application/x-www-form-urlencoded';
    }
    return 'application/octet-stream';
  },
  getExtension: () => null,
}));

const request = require('supertest') as any;

// Jest in this workspace can run without web streams globals.
// Some deep imports (via base router -> undici) require these at module load time.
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

const { createPackageResourcesRouter, runPackageReferencesAutoRefresh } =
  require('./workspaces-router') as {
    createPackageResourcesRouter: typeof import('./workspaces-router').createPackageResourcesRouter;
    runPackageReferencesAutoRefresh: typeof import('./workspaces-router').runPackageReferencesAutoRefresh;
  };
const { BaseRouter } = require('../utils/base-router') as {
  BaseRouter: typeof import('../utils/base-router').BaseRouter;
};
const { TaskService } = require('../services/task/task-service') as {
  TaskService: typeof import('../services/task/task-service').TaskService;
};

const buildScopedId = (_workspaceId: string, resourceId: string) => resourceId;

const createFixturePackage = (options?: {
  plainTasks?: boolean;
  includeWidgets?: boolean;
  taskUsesManagedAgent?: boolean;
  systemEmailTask?: boolean;
  workspaceId?: string;
}): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-pointer-fixture-'));
  const defaultsRoot = path.join(root, 'dist', 'defaults');
  fs.mkdirSync(path.join(defaultsRoot, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'widgets'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'browsers'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'terminals'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'desktop-apps'), { recursive: true });

  const nowIso = new Date().toISOString();
  fs.writeFileSync(
    path.join(defaultsRoot, 'metadata.json'),
    JSON.stringify(
      {
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        slug: 'fixture-workspace',
        version: '1.0.0',
        displayName: 'Fixture Aglit',
        companyId: 'aglit.ai',
        companyName: 'Aglit AI',
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'agents', 'user-agents.json'),
    JSON.stringify(
      [
        {
          id: 'assistant',
          name: 'Fixture Assistant',
          toolIds: ['tool-a'],
          categories: ['Default'],
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  const fixtureTask = {
    id: 'daily-summary',
    name: 'Daily Summary',
    status: options?.systemEmailTask ? 'active' : 'draft',
    ...(options?.systemEmailTask
      ? {
          isSystemTask: true,
          systemTaskKey: 'enterprise-agent-email-trigger:fixture:assistant',
        }
      : {}),
    trigger: options?.systemEmailTask
      ? [
          {
            type: 'email',
            provider: 'gmail',
            mailbox: 'fixture@aglit.ai',
            to: 'fixture@aglit.ai',
            allowedFromEmailPatterns: ['*@aglit.ai'],
            allowedToEmailPatterns: ['fixture@aglit.ai'],
          },
        ]
      : [
          {
            type: 'time',
            frequency: 'once',
            startDate: '2026-01-01',
            timeOfDay: '09:00',
            timezone: 'UTC',
          },
        ],
    sequence: {
      tool: {
        id: 'task-node-1',
        type: 'call-tool',
        config: {
          toolId: options?.taskUsesManagedAgent ? 'p1_chat' : 'tool-a',
          arguments: options?.taskUsesManagedAgent
            ? {
                action: 'send_message',
                agent_id: 'assistant',
                message: 'hello from fixture task',
              }
            : {},
        },
      },
    },
  };
  const taskPayload = options?.plainTasks
    ? [fixtureTask]
    : [
        {
          id: fixtureTask.id,
          task: fixtureTask,
        },
      ];
  fs.writeFileSync(
    path.join(defaultsRoot, 'tasks', 'tasks.json'),
    JSON.stringify(taskPayload, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'tools', 'custom-tools.json'),
    JSON.stringify(
      [
        {
          id: 'tool-a',
          tool: {
            id: 'tool-a',
            name: 'Fixture Tool',
            displayName: 'Fixture Tool',
            description: 'Fixture tool',
            providerId: 'custom',
            providerType: 'local',
            providerName: 'custom',
            type: 'shell',
            categories: ['Utility'],
          },
          createdAt: nowIso,
          updatedAt: nowIso,
          testCases: [],
          version: 0,
          isLatest: true,
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'skills', 'skills.json'),
    JSON.stringify(
      [
        {
          id: 'skill-a',
          name: 'Fixture Skill',
          description: 'Fixture skill',
          kind: 'general',
          content: 'Use fixture skill.',
          actions: [],
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  const widgets = options?.includeWidgets
    ? [
        {
          id: 'widget-main',
          name: 'Fixture Widget',
          description: 'Fixture widget description',
          primitive: 'line_chart',
          dataFilePath: 'runtime://widgets/widget-main.json',
          icon: 'assets/widget-icon.png',
          enabled: true,
        },
      ]
    : [];
  fs.writeFileSync(
    path.join(defaultsRoot, 'widgets', 'widgets.json'),
    JSON.stringify(widgets, null, 2),
    'utf8'
  );
  if (options?.includeWidgets) {
    const assetsDir = path.join(defaultsRoot, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const iconBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
      'base64'
    );
    fs.writeFileSync(path.join(assetsDir, 'widget-icon.png'), iconBytes);
  }
  fs.writeFileSync(
    path.join(defaultsRoot, 'browsers', 'browser-profiles.json'),
    JSON.stringify(
      [
        {
          id: 'browser-main',
          name: 'Browser Main',
          description: 'Fixture browser profile',
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'terminals', 'terminal-profiles.json'),
    JSON.stringify(
      [
        {
          id: 'container-main',
          name: 'Container Main',
          description: 'Fixture container profile',
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'desktop-apps', 'desktop-app-profiles.json'),
    JSON.stringify(
      [
        {
          id: 'apps-main',
          name: 'Apps Main',
          description: 'Fixture desktop apps profile',
        },
      ],
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: '@aglit-ai/fixture-workspace', version: '1.0.0' }, null, 2),
    'utf8'
  );
  return root;
};

const withIsolatedWorkspaceRoot = async <T>(
  callback: (workspaceRoot: string) => Promise<T>
): Promise<T> => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-pointer-workspace-'));
  const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(workspaceRoot);
  try {
    return await callback(workspaceRoot);
  } finally {
    cwdSpy.mockRestore();
  }
};

const updateFixtureMetadataVersion = (packageRoot: string, version: string): void => {
  const metadataPath = path.join(packageRoot, 'dist', 'defaults', 'metadata.json');
  const raw = fs.readFileSync(metadataPath, 'utf8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  parsed.version = version;
  fs.writeFileSync(metadataPath, JSON.stringify(parsed, null, 2), 'utf8');
};

const initializeGitRepository = (packageRoot: string): void => {
  execFileSync('git', ['init'], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['config', 'user.name', 'Aglit Bot'], {
    cwd: packageRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  execFileSync('git', ['config', 'user.email', 'bot@aglit.ai'], {
    cwd: packageRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  execFileSync('git', ['add', '.'], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['commit', '-m', 'Initial package fixture'], {
    cwd: packageRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
};

const createBareGitRemoteFromPackage = (packageRoot: string): string => {
  const bareRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-pointer-bare-'));
  const bareRepoPath = path.join(bareRepoRoot, 'fixture-workspace.git');
  execFileSync('git', ['clone', '--bare', packageRoot, bareRepoPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return bareRepoPath;
};

const resolveWorkspaceAglitPackagePath = (): string | null => {
  const candidates = [
    path.resolve(__dirname, '../../../../../aglit-workspace'),
    path.resolve(process.cwd(), '../aglit-workspace'),
    path.resolve(process.cwd(), 'packages/aglit-workspace'),
  ];

  for (const candidate of candidates) {
    const packageJsonPath = path.join(candidate, 'package.json');
    const defaultsMetadataPath = path.join(candidate, 'dist', 'defaults', 'metadata.json');
    if (fs.existsSync(packageJsonPath) && fs.existsSync(defaultsMetadataPath)) {
      return path.resolve(candidate);
    }
  }

  return null;
};

class InMemoryStorageManager {
  private readonly databases = new Map<string, Map<string, unknown>>();
  readonly userDataPath: string;

  constructor() {
    this.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-pointer-storage-'));
  }

  async get<T>(database: string, key: string): Promise<T | null> {
    const db = this.databases.get(database);
    if (!db || !db.has(key)) {
      return null;
    }
    return db.get(key) as T;
  }

  async put<T>(database: string, key: string, value: T): Promise<void> {
    const db = this.databases.get(database) ?? new Map<string, unknown>();
    db.set(key, value);
    this.databases.set(database, db);
  }

  async delete(database: string, key: string): Promise<void> {
    const db = this.databases.get(database);
    if (!db) {
      return;
    }
    db.delete(key);
  }

  async list(database: string, prefix?: string): Promise<string[]> {
    const db = this.databases.get(database);
    if (!db) {
      return [];
    }

    const keys = Array.from(db.keys());
    if (!prefix) {
      return keys;
    }

    return keys.filter(key => key.startsWith(prefix));
  }

  getDatabaseKeys(database: string): string[] {
    const db = this.databases.get(database);
    return db ? Array.from(db.keys()) : [];
  }
}

describe('workspaces router pointer mode', () => {
  beforeEach(() => {
    if (container.isRegistered('ApiKeyService')) {
      container.reset();
    }
  });

  it('registers a pointer without creating local task/agent copies', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });

    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    expect(importResponse.body.mode).toBe('pointer');
    expect(importResponse.body.reference).toBeTruthy();
    expect(importResponse.body.reference.sourcePath).toBe(path.resolve(packagePath));
    const referenceId = String(importResponse.body.reference.id || '').trim();
    expect(referenceId).toBeTruthy();

    // Pointer mode should only write tracking records, not local tasks/agents databases.
    expect(storage.getDatabaseKeys('tasks')).toEqual([]);
    expect(storage.getDatabaseKeys('workspaces')).toEqual(
      expect.arrayContaining([`reference:${referenceId}`])
    );
  });

  it('imports workspace aglit-workspace package as a tracked pointer reference', async () => {
    const packagePath = resolveWorkspaceAglitPackagePath();
    expect(packagePath).toBeTruthy();
    if (!packagePath) {
      return;
    }

    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      companyLogoUrl: 'https://app.aglit.ai/logo.png',
    });

    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    expect(importResponse.body.mode).toBe('pointer');
    expect(importResponse.body.reference).toEqual(
      expect.objectContaining({
        sourcePath: packagePath,
        companyId: 'aglit.ai',
      })
    );

    const referencesResponse = await request(app).get('/workspaces');
    expect(referencesResponse.status).toBe(200);
    expect(referencesResponse.body.success).toBe(true);
    expect(referencesResponse.body.references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourcePath: packagePath,
          sourceType: 'local_path',
          companyId: 'aglit.ai',
          companyName: 'Aglit AI',
        }),
      ])
    );

    // Pointer mode should not copy imported resources into local tasks/agents databases.
    expect(storage.getDatabaseKeys('tasks')).toEqual([]);
    expect(storage.getDatabaseKeys('agents')).toEqual([]);
  });

  it('filters listed references by requested workspace and scope filters', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const baseRecord = {
      sourceType: 'zip_url',
      sourceReference: 'https://example.com/workspace.zip',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: '2026-03-25T00:00:00.000Z',
      lastSyncedAt: '2026-03-25T00:00:00.000Z',
      contentHash: 'hash',
      counts: {
        agents: 0,
        tasks: 0,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 0,
        skills: 0,
        widgets: 0,
      },
      origin: 'server' as const,
    };

    await storage.put('workspaces', 'reference:ws_team_alpha', {
      ...baseRecord,
      id: 'ws_team_alpha',
      slug: 'alpha-workspace',
      displayName: 'Alpha Workspace',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });
    await storage.put('workspaces', 'reference:ws_team_beta', {
      ...baseRecord,
      id: 'ws_team_beta',
      slug: 'beta-workspace',
      displayName: 'Beta Workspace',
      scopeType: 'team',
      scopeId: 'team-beta',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-beta',
    });
    await storage.put('workspaces', 'reference:ws_unscoped', {
      ...baseRecord,
      id: 'ws_unscoped',
      slug: 'unscoped-workspace',
      displayName: 'Unscoped Workspace',
    });

    const scopedResponse = await request(app).get(
      '/workspaces?workspaceId=ws_team_alpha&teamId=team-alpha'
    );
    expect(scopedResponse.status).toBe(200);
    expect(scopedResponse.body?.success).toBe(true);
    expect(scopedResponse.body?.references).toEqual([
      expect.objectContaining({
        id: 'ws_team_alpha',
        teamId: 'team-alpha',
      }),
    ]);

    const workspaceOnlyResponse = await request(app).get('/workspaces?workspaceId=ws_unscoped');
    expect(workspaceOnlyResponse.status).toBe(200);
    expect(workspaceOnlyResponse.body?.success).toBe(true);
    expect(workspaceOnlyResponse.body?.references).toEqual([
      expect.objectContaining({
        id: 'ws_unscoped',
      }),
    ]);
  });

  it('prefers managed pointer tasks over legacy local package-import copies and prunes orphan runtime state', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ plainTasks: true });
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);

    const workspaceId = importResponse.body?.reference?.id as string;
    const originalTaskId = 'daily-summary';
    const managedTaskId = buildScopedId(workspaceId, originalTaskId);
    const legacyTaskId = 'importlegacy_daily-summary';
    const nowIso = new Date().toISOString();

    await storage.put('tasks', `task:${legacyTaskId}`, {
      id: legacyTaskId,
      name: 'Daily Summary',
      status: 'active',
      categories: ['legacy'],
      trigger: [],
      sequence: {
        tool: {
          id: 'legacy-node',
          type: 'call-tool',
          config: {
            toolId: 'tool-a',
            arguments: {},
          },
        },
      },
      importSource: {
        taskId: originalTaskId,
        importedAt: nowIso,
        sourceUrl: 'package:@aglit-ai/fixture-workspace',
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await storage.put('managed-task-runtime', `runtime:${managedTaskId}`, {
      updatedAt: nowIso,
      lastRunAt: nowIso,
    });
    await storage.put('managed-task-runtime', 'runtime:orphan-task-id', {
      updatedAt: nowIso,
    });

    const taskService = new TaskService(storage as any);
    const tasks = await taskService.listTasks();

    expect(tasks.some((task: any) => task.id === managedTaskId)).toBe(true);
    expect(tasks.some((task: any) => task.id === legacyTaskId)).toBe(false);
    expect(tasks.filter((task: any) => task.name === 'Daily Summary')).toHaveLength(1);
    expect(storage.getDatabaseKeys('tasks')).not.toContain(`task:${legacyTaskId}`);
    expect(storage.getDatabaseKeys('managed-task-runtime')).toContain(`runtime:${managedTaskId}`);
    expect(storage.getDatabaseKeys('managed-task-runtime')).not.toContain('runtime:orphan-task-id');
  });

  it('keeps managed task agent_id references on the original agent id', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ plainTasks: true, taskUsesManagedAgent: true });
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);

    const workspaceId = importResponse.body?.reference?.id as string;
    const taskService = new TaskService(storage as any);
    const tasks = await taskService.listTasks();
    const managedTask = tasks.find(
      (task: any) => task.id === buildScopedId(workspaceId, 'daily-summary')
    ) as any;

    expect(managedTask).toBeTruthy();
    expect(managedTask.sequence?.tool?.config?.toolId).toBe('p1_chat');
    expect(managedTask.sequence?.tool?.config?.arguments?.agent_id).toBe('assistant');
  });

  it('flattens exported task templates before applying managed task status rules', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ systemEmailTask: true, taskUsesManagedAgent: true });
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);

    const workspaceId = importResponse.body?.reference?.id as string;
    const taskService = new TaskService(storage as any);
    const tasks = await taskService.listTasks();
    const managedTask = tasks.find(
      (task: any) => task.id === buildScopedId(workspaceId, 'daily-summary')
    ) as any;

    expect(managedTask).toBeTruthy();
    expect(managedTask.task).toBeUndefined();
    expect(managedTask.name).toBe('Daily Summary');
    expect(managedTask.status).toBe('active');
    expect(managedTask.isSystemTask).toBe(true);
    expect(managedTask.systemTaskKey).toBe('enterprise-agent-email-trigger:fixture:assistant');
    expect(managedTask.trigger?.[0]?.type).toBe('email');
    expect(managedTask.sequence?.tool?.config?.arguments?.agent_id).toBe('assistant');
  });

  it('serves a reference icon from a relative package path after validating image bytes', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const logoDir = path.join(packagePath, 'dist', 'defaults', 'assets');
    fs.mkdirSync(logoDir, { recursive: true });
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
      'base64'
    );
    fs.writeFileSync(path.join(logoDir, 'company.png'), pngBytes);

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyLogoUrl: 'assets/company.png',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const iconResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/icon`
    );
    expect(iconResponse.status).toBe(200);
    expect(iconResponse.header['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(iconResponse.body)).toBe(true);
  });

  it('rejects reference icons when the resolved file is not a valid image type', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const logoDir = path.join(packagePath, 'dist', 'defaults', 'assets');
    fs.mkdirSync(logoDir, { recursive: true });
    fs.writeFileSync(path.join(logoDir, 'company.txt'), 'not-an-image', 'utf8');

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyLogoUrl: 'assets/company.txt',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const iconResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/icon`
    );
    expect(iconResponse.status).toBe(415);
    expect(iconResponse.body.success).toBe(false);
  });

  it('proxies remote logo URLs through the icon endpoint as same-origin bytes', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyLogoUrl: 'https://example.com/logo.png',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const originalFetch = global.fetch;
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
      'base64'
    );
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-length' ? `${pngBytes.length}` : null,
      },
      arrayBuffer: async () =>
        pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    });
    (global as any).fetch = fetchMock;

    try {
      const iconResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/icon`
      );
      expect(iconResponse.status).toBe(200);
      expect(iconResponse.header['content-type']).toContain('image/png');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://example.com/logo.png',
        expect.objectContaining({
          method: 'GET',
        })
      );
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('returns home widgets with media entries and serves runtime media files', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ includeWidgets: true });
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const widgetsDir = path.join(storage.userDataPath, 'widgets');
    fs.mkdirSync(path.join(widgetsDir, 'media'), { recursive: true });
    const runtimeImagePath = path.join(widgetsDir, 'media', 'screenshot.png');
    const imageBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
      'base64'
    );
    fs.writeFileSync(runtimeImagePath, imageBytes);
    fs.writeFileSync(
      path.join(widgetsDir, 'widget-main.json'),
      JSON.stringify(
        {
          schemaVersion: '1',
          widgetId: 'widget-main',
          updatedAt: new Date().toISOString(),
          status: 'ok',
          payload: {
            series: [
              {
                name: 'Errors',
                points: [
                  { x: '2026-01-01T00:00:00Z', y: 3 },
                  { x: '2026-01-01T01:00:00Z', y: 2 },
                ],
              },
            ],
          },
          media: [
            {
              id: 'report',
              label: 'Report',
              type: 'url',
              url: 'https://example.com/report',
            },
            {
              id: 'screenshot',
              label: 'Screenshot',
              type: 'image',
              path: 'runtime://widgets/media/screenshot.png',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );

    const widgetsResponse = await request(app).get(
      `/workspaces/home-widgets?workspaceId=${encodeURIComponent(workspaceId)}`
    );
    expect(widgetsResponse.status).toBe(200);
    expect(widgetsResponse.body.success).toBe(true);
    expect(Array.isArray(widgetsResponse.body.widgets)).toBe(true);
    expect(widgetsResponse.body.widgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          media: expect.arrayContaining([
            expect.objectContaining({
              id: 'report',
              url: 'https://example.com/report',
            }),
            expect.objectContaining({
              id: 'screenshot',
              url: expect.stringContaining(
                `/workspaces/${encodeURIComponent(workspaceId)}/widgets/`
              ),
            }),
          ]),
        }),
      ])
    );

    const widgetId = widgetsResponse.body.widgets[0]?.id as string;
    expect(widgetId).toBeTruthy();

    const mediaResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(widgetId)}/media/1`
    );
    expect(mediaResponse.status).toBe(200);
    expect(mediaResponse.header['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(mediaResponse.body)).toBe(true);
  });

  it('reports managed ID conflicts when two references share the same import prefix', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const nowIso = new Date().toISOString();
    await storage.put('workspaces', 'reference:ws_conflict_a', {
      id: 'ws_shared_conflict',
      slug: 'aglit-workspace',
      sourceType: 'local_path',
      sourcePath: packagePath,
      packageRoot: packagePath,
      defaultsRoot: path.join(packagePath, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'hash-a',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });
    await storage.put('workspaces', 'reference:ws_conflict_b', {
      id: 'ws_shared_conflict',
      slug: 'aglit-workspace',
      sourceType: 'local_path',
      sourcePath: packagePath,
      packageRoot: packagePath,
      defaultsRoot: path.join(packagePath, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: new Date(Date.now() - 1_000).toISOString(),
      lastSyncedAt: new Date(Date.now() - 1_000).toISOString(),
      contentHash: 'hash-b',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });

    const response = await request(app).get('/workspaces/managed-index');
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(Array.isArray(response.body.conflicts)).toBe(true);
    expect(response.body.conflicts.length).toBeGreaterThan(0);
    expect(response.body.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          keptReferenceId: 'ws_shared_conflict',
          discardedReferenceId: 'ws_shared_conflict',
        }),
      ])
    );
  });

  it('rejects refresh when managed resource ids conflict across references', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePathA = createFixturePackage();
    const packagePathB = createFixturePackage();
    const nowIso = new Date().toISOString();

    await storage.put('workspaces', 'reference:ws_refresh_a', {
      id: 'ws_shared_refresh',
      slug: 'fixture-workspace-a',
      sourceType: 'local_path',
      sourcePath: packagePathA,
      packageRoot: packagePathA,
      defaultsRoot: path.join(packagePathA, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'hash-refresh-a',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });
    await storage.put('workspaces', 'reference:ws_refresh_b', {
      id: 'ws_shared_refresh',
      slug: 'fixture-workspace-b',
      sourceType: 'local_path',
      sourcePath: packagePathB,
      packageRoot: packagePathB,
      defaultsRoot: path.join(packagePathB, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'hash-refresh-b',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });

    const response = await request(app)
      .post('/workspaces/refresh')
      .send({ all: true, applyUpdates: true });

    expect(response.status).toBe(409);
    expect(response.body.success).toBe(false);
    expect(response.body.error).toContain('Conflicting managed resource ids detected');
    expect(response.body.error).toContain('assistant');
  });

  it('dedupes managed resources when two local references point at the same package root', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const nowIso = new Date().toISOString();

    await storage.put('workspaces', 'reference:ws_new', {
      id: 'ws_new',
      slug: 'meridian-ai-workspace',
      sourceType: 'local_path',
      sourcePath: packagePath,
      packageRoot: packagePath,
      defaultsRoot: path.join(packagePath, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'hash-new',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });
    await storage.put('workspaces', 'reference:ws_old', {
      id: 'ws_old',
      slug: 'meridian-workspace',
      sourceType: 'local_path',
      sourcePath: packagePath,
      packageRoot: packagePath,
      defaultsRoot: path.join(packagePath, 'dist', 'defaults'),
      version: '1.0.0',
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: new Date(Date.now() - 5_000).toISOString(),
      lastSyncedAt: new Date(Date.now() - 5_000).toISOString(),
      contentHash: 'hash-old',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 1,
      },
    });

    const response = await request(app).get('/workspaces/managed-index');
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(Array.isArray(response.body.managed?.tasks)).toBe(true);
    expect(response.body.managed.tasks).toHaveLength(1);
    expect(response.body.managed.tasks[0]).toEqual(
      expect.objectContaining({
        id: buildScopedId('ws_new', 'daily-summary'),
        source: expect.objectContaining({
          workspaceId: 'ws_new',
        }),
      })
    );
  });

  it('does not auto-discover local workspace aglit packages from the repo packages directory', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-workspace-'));
    const workspacePackagesRoot = path.join(workspaceRoot, 'packages');
    fs.mkdirSync(workspacePackagesRoot, { recursive: true });

    const packagePath = createFixturePackage();
    const discoveredPackageRoot = path.join(workspacePackagesRoot, 'handshake-workspace');
    fs.renameSync(packagePath, discoveredPackageRoot);
    fs.writeFileSync(
      path.join(discoveredPackageRoot, 'package.json'),
      JSON.stringify({ name: '@aglit-ai/handshake-workspace', version: '1.0.0' }, null, 2),
      'utf8'
    );

    const metadataPath = path.join(discoveredPackageRoot, 'dist', 'defaults', 'metadata.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;
    metadata.slug = 'handshake-workspace';
    metadata.displayName = 'Joinhandshake';
    metadata.companyId = 'joinhandshake.com';
    metadata.companyName = 'Handshake';
    metadata.companyLogoUrl = 'https://joinhandshake.com/favicon.ico';
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');

    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(workspaceRoot);
    try {
      const response = await request(app).get('/workspaces');
      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.references).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: 'handshake-workspace',
          }),
        ])
      );

      expect(storage.getDatabaseKeys('workspaces')).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^reference:/)])
      );
    } finally {
      cwdSpy.mockRestore();
    }
  });

  it('resolves legacy split-package paths from sibling standalone repos', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));

    await withIsolatedWorkspaceRoot(async workspaceRoot => {
      const app = express();
      app.use(express.json());
      app.use(
        '/workspaces',
        createPackageResourcesRouter(
          {
            storageManager: storage as any,
          },
          {
            prefix: 'workspaces',
          }
        )
      );

      const standaloneRepoRoot = path.join(workspaceRoot, 'meridian-ai-workspace');
      const standalonePackageRoot = path.join(standaloneRepoRoot, 'packages', 'meridian-workspace');
      const packagePath = createFixturePackage();
      fs.mkdirSync(path.dirname(standalonePackageRoot), { recursive: true });
      fs.renameSync(packagePath, standalonePackageRoot);
      fs.writeFileSync(
        path.join(standalonePackageRoot, 'package.json'),
        JSON.stringify({ name: '@aglit-ai/meridian-ai-workspace', version: '1.0.0' }, null, 2),
        'utf8'
      );

      const metadataPath = path.join(standalonePackageRoot, 'dist', 'defaults', 'metadata.json');
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;
      metadata.slug = 'meridian-ai-workspace';
      metadata.displayName = 'Meridian';
      metadata.companyId = 'meridian.ai';
      metadata.companyName = 'Meridian AI';
      metadata.companyLogoUrl = 'assets/company-logo.png';
      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');
      fs.mkdirSync(path.join(standalonePackageRoot, 'dist', 'defaults', 'assets'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(standalonePackageRoot, 'dist', 'defaults', 'assets', 'company-logo.png'),
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
          'base64'
        )
      );

      await storage.put('workspaces', 'reference:ws_meridian_legacy', {
        id: 'ws_meridian_legacy',
        slug: 'meridian-ai-workspace',
        displayName: 'Meridian',
        sourceType: 'local_path',
        sourcePath: path.join(workspaceRoot, 'packages', 'meridian-workspace'),
        sourceReference: path.join(workspaceRoot, 'packages', 'meridian-workspace'),
        packageRoot: path.join(workspaceRoot, 'packages', 'meridian-workspace'),
        defaultsRoot: path.join(
          workspaceRoot,
          'packages',
          'meridian-workspace',
          'dist',
          'defaults'
        ),
        version: '1.0.0',
        source: 'defaults',
        updatePreference: 'latest',
        enabled: true,
        lastCheckedAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        contentHash: 'legacy-hash',
        counts: {
          agents: 1,
          tasks: 1,
          browserProfiles: 0,
          terminalProfiles: 0,
          desktopAppProfiles: 0,
          customTools: 1,
        },
      });

      const response = await request(app).get('/workspaces');
      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.references).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'ws_meridian_legacy',
            slug: 'meridian-ai-workspace',
            companyName: 'Meridian AI',
            companyLogoUrl: 'assets/company-logo.png',
          }),
        ])
      );

      const iconResponse = await request(app).get('/workspaces/ws_meridian_legacy/icon');
      expect(iconResponse.status).toBe(200);
      expect(iconResponse.headers['content-type']).toMatch(/^image\//);
    });
  });

  it('resolves relative company logos from the package root when defaults do not include the asset', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const metadataPath = path.join(packagePath, 'dist', 'defaults', 'metadata.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;
    metadata.slug = 'scale-ai-workspace';
    metadata.displayName = 'Scale AI';
    metadata.companyId = 'scale.com';
    metadata.companyName = 'Scale AI';
    metadata.companyLogoUrl = 'assets/company-logo.png';
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');

    const assetsDir = path.join(packagePath, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(
      path.join(assetsDir, 'company-logo.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmM8AAAAASUVORK5CYII=',
        'base64'
      )
    );

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });

    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);

    const workspaceId = importResponse.body.reference?.id;
    expect(typeof workspaceId).toBe('string');

    const iconResponse = await request(app).get(`/workspaces/${workspaceId}/icon`);
    expect(iconResponse.status).toBe(200);
    expect(iconResponse.headers['content-type']).toMatch(/^image\//);
  });

  it('creates and resolves per-reference API keys using ApiKeyService', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      companyLogoUrl: 'https://example.com/logo.png',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const createKeyResponse = await request(app)
      .post(`/workspaces/${encodeURIComponent(workspaceId)}/api-keys`)
      .send({
        name: 'Company scope key',
      });
    expect(createKeyResponse.status).toBe(201);
    expect(createKeyResponse.body.success).toBe(true);
    expect(createKeyResponse.body.apiKey?.key).toMatch(/^sk_/);

    const rawApiKey = createKeyResponse.body.apiKey.key as string;
    const listKeysResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/api-keys`
    );
    expect(listKeysResponse.status).toBe(200);
    expect(listKeysResponse.body.success).toBe(true);
    expect(listKeysResponse.body.apiKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Company scope key',
          keyPreview: expect.any(String),
        }),
      ])
    );

    const resolveResponse = await request(app).post('/workspaces/resolve-api-key').send({
      apiKey: rawApiKey,
    });
    expect(resolveResponse.status).toBe(200);
    expect(resolveResponse.body.success).toBe(true);
    expect(resolveResponse.body.reference).toEqual(
      expect.objectContaining({
        id: workspaceId,
        companyName: 'Aglit AI',
        companyLogoUrl: 'https://example.com/logo.png',
      })
    );
  });

  it('registers IPC route for /workspaces', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    createPackageResourcesRouter(
      {
        storageManager: storage as any,
      },
      {
        prefix: 'workspaces',
      } as any
    );

    const response = await BaseRouter.handleApiRequest({
      method: 'GET',
      path: '/workspaces',
    });
    expect(response).toEqual(
      expect.objectContaining({
        success: true,
      })
    );
  });

  it('accepts workspace remote-access IPC paths for package references', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    createPackageResourcesRouter(
      {
        storageManager: storage as any,
      },
      {
        prefix: 'workspaces',
      } as any
    );

    const response = await BaseRouter.handleApiRequest({
      method: 'GET',
      path: '/remote-access/api/workspaces?includeInternal=1',
    });

    expect(response).toEqual(
      expect.objectContaining({
        success: true,
      })
    );
  });

  it('accepts consolidated remote-access IPC paths for package references', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    createPackageResourcesRouter(
      {
        storageManager: storage as any,
      },
      {
        prefix: 'workspaces',
      } as any
    );

    const response = await BaseRouter.handleApiRequest({
      method: 'GET',
      path: '/remote-access/api/workspaces?includeInternal=1',
    });

    expect(response).toEqual(
      expect.objectContaining({
        success: true,
      })
    );
  });

  it('returns resource lists for a tracked reference with workspace-scoped IDs', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });

    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    expect(importResponse.body.reference?.counts?.skills).toBe(1);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const resourcesResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/resources`
    );
    expect(resourcesResponse.status).toBe(200);
    expect(resourcesResponse.body.success).toBe(true);
    expect(resourcesResponse.body.resources).toBeTruthy();
    expect(resourcesResponse.body.resources.agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'assistant'),
          name: 'Fixture Assistant',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'daily-summary'),
          name: 'Daily Summary',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.customTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'tool-a'),
          name: 'Fixture Tool',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'skill-a'),
          name: 'Fixture Skill',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.browserProfiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'browser-main'),
          name: 'Browser Main',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.containerProfiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'container-main'),
          name: 'Container Main',
          readOnly: true,
        }),
      ])
    );
    expect(resourcesResponse.body.resources.desktopAppProfiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'apps-main'),
          name: 'Apps Main',
          readOnly: true,
        }),
      ])
    );
  });

  it('rejects resource reads when the requested scope filters do not match the workspace', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });

    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const deniedResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/resources?companyId=other.com`
    );
    expect(deniedResponse.status).toBe(404);
    expect(deniedResponse.body?.success).toBe(false);

    const allowedResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/resources?companyId=aglit.ai`
    );
    expect(allowedResponse.status).toBe(200);
    expect(allowedResponse.body?.success).toBe(true);
  });

  it('accepts plain task lists and normalizes task IDs', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ plainTasks: true });
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
    });
    expect(importResponse.status).toBe(200);
    expect(importResponse.body.success).toBe(true);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const resourcesResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/resources`
    );
    expect(resourcesResponse.status).toBe(200);
    expect(resourcesResponse.body.success).toBe(true);
    expect(resourcesResponse.body.resources.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: buildScopedId(workspaceId, 'daily-summary'),
          name: 'Daily Summary',
          readOnly: true,
        }),
      ])
    );
  });

  it('syncs customer package pointers from server effective references', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      const originalFetch = global.fetch;
      (global as any).fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              id: 'ws_server_pkg',
              scopeType: 'company',
              scopeId: 'meridian.ai',
              sourceType: 'zip_url',
              source:
                'https://app.aglit.ai/api/users/me/workspaces/ws_server_pkg/artifact?scopeType=company&scopeId=meridian.ai',
              slug: 'meridian-ai-workspace',
              displayName: 'Meridian Package',
              version: '1.0.0',
              enabled: true,
              metadata: {
                companyId: 'meridian.ai',
                companyName: 'Meridian AI',
                companyLogoUrl: 'https://www.meridian.ai/favicons/fav-256.png',
              },
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      });

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const syncResponse = await request(app).post('/workspaces/sync-server').send({});
        expect(syncResponse.status).toBe(200);
        expect(syncResponse.body.success).toBe(true);
        expect(syncResponse.body.references).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: 'ws_server_pkg',
              sourceType: 'zip_url',
              sourceReference:
                'https://app.aglit.ai/api/users/me/workspaces/ws_server_pkg/artifact?scopeType=company&scopeId=meridian.ai',
              scopeType: 'company',
              scopeId: 'meridian.ai',
            }),
          ])
        );

        const listResponse = await request(app).get('/workspaces');
        expect(listResponse.status).toBe(200);
        expect(listResponse.body.success).toBe(true);
        expect(listResponse.body.references).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: 'ws_server_pkg',
              sourceType: 'zip_url',
            }),
          ])
        );
      } finally {
        (global as any).fetch = originalFetch;
      }
    });
  });

  it('falls back to /api effective references endpoint when base URL omits /api', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      const originalFetch = global.fetch;
      const originalPublicApiBaseUrl = process.env.AGLIT_PUBLIC_API_BASE_URL;
      process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/companies/me/roles')) {
          return {
            ok: true,
            json: async () => ({ success: true, roles: [] }),
            text: async () => '',
            status: 200,
            statusText: 'OK',
          };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            effectiveReferences: [
              {
                id: 'ws_server_pkg_fallback',
                scopeType: 'company',
                scopeId: 'meridian.ai',
                sourceType: 'zip_url',
                source:
                  'https://app.aglit.ai/api/users/me/workspaces/ws_server_pkg_fallback/artifact?scopeType=company&scopeId=meridian.ai',
                slug: 'meridian-ai-workspace',
                displayName: 'Meridian Package',
                version: '1.0.0',
                enabled: true,
                metadata: {
                  companyId: 'meridian.ai',
                  companyName: 'Meridian AI',
                  companyLogoUrl: 'https://www.meridian.ai/favicons/fav-256.png',
                },
              },
            ],
          }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      });
      (global as any).fetch = fetchMock;

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const syncResponse = await request(app).post('/workspaces/sync-server').send({});
        expect(syncResponse.status).toBe(200);
        expect(syncResponse.body.success).toBe(true);
        expect(syncResponse.body.references).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: 'ws_server_pkg_fallback',
              sourceType: 'zip_url',
            }),
          ])
        );

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const effectiveFetchUrl = String(fetchMock.mock.calls[1]?.[0] || '');
        expect(effectiveFetchUrl).toContain('https://app.aglit.ai/api/users/me/workspaces');
      } finally {
        (global as any).fetch = originalFetch;
        if (originalPublicApiBaseUrl === undefined) {
          delete process.env.AGLIT_PUBLIC_API_BASE_URL;
        } else {
          process.env.AGLIT_PUBLIC_API_BASE_URL = originalPublicApiBaseUrl;
        }
      }
    });
  });

  it('reuses the same stored reference when server sync omits an explicit id', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      const originalFetch = global.fetch;
      (global as any).fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              scopeType: 'company',
              scopeId: 'meridian.ai',
              sourceType: 'zip_url',
              source:
                'https://app.aglit.ai/api/users/me/workspaces/ws_meridian_generated/artifact?scopeType=company&scopeId=meridian.ai',
              slug: 'meridian-ai-workspace',
              displayName: 'Meridian Package',
              version: '1.0.0',
              enabled: true,
              metadata: {
                companyId: 'meridian.ai',
                companyName: 'Meridian AI',
                companyLogoUrl: 'https://www.meridian.ai/favicons/fav-256.png',
              },
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      });

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const firstSyncResponse = await request(app).post('/workspaces/sync-server').send({});
        expect(firstSyncResponse.status).toBe(200);
        expect(firstSyncResponse.body.success).toBe(true);
        expect(firstSyncResponse.body.created).toBe(1);
        const firstReference = firstSyncResponse.body.references?.[0];
        expect(String(firstReference?.id || '').trim()).toBeTruthy();

        const secondSyncResponse = await request(app).post('/workspaces/sync-server').send({});
        expect(secondSyncResponse.status).toBe(200);
        expect(secondSyncResponse.body.success).toBe(true);
        expect(secondSyncResponse.body.created).toBe(0);
        expect(secondSyncResponse.body.updated).toBe(1);
        expect(secondSyncResponse.body.references).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: firstReference.id,
              sourceType: 'zip_url',
              sourceReference:
                'https://app.aglit.ai/api/users/me/workspaces/ws_meridian_generated/artifact?scopeType=company&scopeId=meridian.ai',
            }),
          ])
        );

        const listResponse = await request(app).get('/workspaces');
        expect(listResponse.status).toBe(200);
        expect(listResponse.body.success).toBe(true);
        expect(
          Array.isArray(listResponse.body.references)
            ? listResponse.body.references.filter(
                (entry: any) =>
                  entry.sourceReference ===
                  'https://app.aglit.ai/api/users/me/workspaces/ws_meridian_generated/artifact?scopeType=company&scopeId=meridian.ai'
              )
            : []
        ).toHaveLength(1);
      } finally {
        (global as any).fetch = originalFetch;
      }
    });
  });

  it('uses the pinned manifest workspace id during server sync and disables a stale generated reference', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      const packageRoot = createFixturePackage({
        workspaceId: 'fixture_sync_pinned_workspace_123456',
      });
      const metadataPath = path.join(packageRoot, 'dist', 'defaults', 'metadata.json');
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;
      metadata.companyId = 'meridian.ai';
      metadata.companyName = 'Meridian AI';
      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');

      await storage.put('workspaces', 'reference:ws_fixture_generated_sync', {
        id: 'ws_fixture_generated_sync',
        slug: 'fixture-workspace',
        displayName: 'Fixture Aglit',
        sourceType: 'local_path',
        sourcePath: packageRoot,
        sourceReference: packageRoot,
        packageRoot,
        defaultsRoot: path.join(packageRoot, 'dist', 'defaults'),
        updatePreference: 'latest',
        enabled: true,
        lastCheckedAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        contentHash: 'stale-sync-hash',
        counts: {
          agents: 1,
          tasks: 1,
          browserProfiles: 0,
          terminalProfiles: 0,
          desktopAppProfiles: 0,
          customTools: 1,
          skills: 1,
          widgets: 0,
        },
        scopeType: 'company',
        scopeId: 'meridian.ai',
        companyId: 'meridian.ai',
        companyName: 'Meridian AI',
      });

      const originalFetch = global.fetch;
      (global as any).fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              scopeType: 'company',
              scopeId: 'meridian.ai',
              sourceType: 'local_path',
              source: packageRoot,
              slug: 'fixture-workspace',
              displayName: 'Fixture Aglit',
              version: '1.0.0',
              enabled: true,
              metadata: {
                companyId: 'meridian.ai',
                companyName: 'Meridian AI',
              },
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      });

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const response = await request(app).post('/workspaces/sync-server').send({});
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.references).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: 'fixture_sync_pinned_workspace_123456',
              sourceReference: packageRoot,
            }),
          ])
        );

        const pinnedReference = await storage.get(
          'workspaces',
          'reference:fixture_sync_pinned_workspace_123456'
        );
        const staleGeneratedReference = await storage.get(
          'workspaces',
          'reference:ws_fixture_generated_sync'
        );

        expect((pinnedReference as any)?.id).toBe('fixture_sync_pinned_workspace_123456');
        expect((staleGeneratedReference as any)?.enabled).toBe(false);
      } finally {
        (global as any).fetch = originalFetch;
      }
    });
  });

  it('preserves explicit empty remote access email patterns during server sync', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      await storage.put('workspaces', 'reference:empty_patterns', {
        id: 'empty_patterns',
        slug: 'meridian-ai-aglit',
        displayName: 'Meridian',
        sourceType: 'zip_url',
        sourceReference:
          'https://app.aglit.ai/api/users/me/workspaces/empty_patterns/artifact?scopeType=company&scopeId=meridian.ai',
        origin: 'server',
        updatePreference: 'latest',
        enabled: true,
        lastCheckedAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        contentHash: 'stale-sync-hash',
        counts: {
          agents: 0,
          tasks: 0,
          browserProfiles: 0,
          terminalProfiles: 0,
          desktopAppProfiles: 0,
          customTools: 0,
          skills: 0,
          widgets: 0,
        },
        scopeType: 'company',
        scopeId: 'meridian.ai',
        companyId: 'meridian.ai',
        companyName: 'Meridian',
        remoteAccessAllowedEmailPatterns: ['*@meridian.ai'],
      });

      const originalFetch = global.fetch;
      (global as any).fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              id: 'empty_patterns',
              scopeType: 'company',
              scopeId: 'meridian.ai',
              sourceType: 'zip_url',
              source:
                'https://app.aglit.ai/api/users/me/workspaces/empty_patterns/artifact?scopeType=company&scopeId=meridian.ai',
              slug: 'meridian-ai-aglit',
              displayName: 'Meridian',
              version: '1.0.0',
              enabled: true,
              metadata: {
                companyId: 'meridian.ai',
                companyName: 'Meridian',
                remoteAccessAllowedEmailPatterns: [],
              },
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      });

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const response = await request(app).post('/workspaces/sync-server').send({});
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);

        const syncedReference = await storage.get('workspaces', 'reference:empty_patterns');
        expect((syncedReference as any)?.remoteAccessAllowedEmailPatterns ?? []).toEqual([]);
      } finally {
        (global as any).fetch = originalFetch;
      }
    });
  });

  it('prefers a pinned manifest workspace id over an existing generated local reference id', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      const packageRoot = createFixturePackage({
        workspaceId: 'fixture_pinned_workspace_123456',
      });

      const app = express();
      app.use(express.json());
      app.use(
        '/workspaces',
        createPackageResourcesRouter(
          {
            storageManager: storage as any,
          },
          {
            prefix: 'workspaces',
          }
        )
      );

      const initialCreateResponse = await request(app)
        .post('/workspaces')
        .send({ packagePath: packageRoot });
      expect(initialCreateResponse.status).toBe(201);
      expect(initialCreateResponse.body.reference?.id).toBe('fixture_pinned_workspace_123456');

      await storage.put('workspaces', 'reference:ws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
        ...(initialCreateResponse.body.reference as Record<string, unknown>),
        id: 'ws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        sourcePath: packageRoot,
        sourceReference: packageRoot,
        packageRoot,
        clonePath: packageRoot,
      });

      const importResponse = await request(app)
        .post('/workspaces/import')
        .send({ packagePath: packageRoot });
      expect(importResponse.status).toBe(200);
      expect(importResponse.body.reference?.id).toBe('fixture_pinned_workspace_123456');

      const pinnedReference = await storage.get(
        'workspaces',
        'reference:fixture_pinned_workspace_123456'
      );
      const disabledLegacyReference = await storage.get(
        'workspaces',
        'reference:ws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      );
      expect((pinnedReference as any)?.id).toBe('fixture_pinned_workspace_123456');
      expect((disabledLegacyReference as any)?.enabled).toBe(false);
    });
  });

  it('uses AGLIT_REMOTE_MANAGEMENT_URL when explicit public API base is not set', async () => {
    await withIsolatedWorkspaceRoot(async () => {
      const storage = new InMemoryStorageManager();
      container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
      await storage.put('oauth', 'sessions', {
        userSessions: {
          active: {
            session: { isActive: true },
            tokens: { accessToken: 'test-token' },
            user: { email: 'allen@aglit.ai' },
          },
        },
      });

      const originalFetch = global.fetch;
      const originalPublicApiBaseUrl = process.env.AGLIT_PUBLIC_API_BASE_URL;
      const originalRemoteManagementUrl = process.env.AGLIT_REMOTE_MANAGEMENT_URL;
      delete process.env.AGLIT_PUBLIC_API_BASE_URL;
      process.env.AGLIT_REMOTE_MANAGEMENT_URL = 'http://localhost:8787/api';

      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/companies/me/roles')) {
          return {
            ok: true,
            json: async () => ({ success: true, roles: [] }),
            text: async () => '',
            status: 200,
            statusText: 'OK',
          };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            effectiveReferences: [],
          }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      });
      (global as any).fetch = fetchMock;

      try {
        const app = express();
        app.use(express.json());
        app.use(
          '/workspaces',
          createPackageResourcesRouter(
            {
              storageManager: storage as any,
            },
            {
              prefix: 'workspaces',
            }
          )
        );

        const syncResponse = await request(app).post('/workspaces/sync-server').send({});
        expect(syncResponse.status).toBe(200);
        expect(syncResponse.body.success).toBe(true);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const effectiveFetchUrl = String(fetchMock.mock.calls[1]?.[0] || '');
        expect(effectiveFetchUrl).toContain('http://localhost:8787/api/users/me/workspaces');
      } finally {
        (global as any).fetch = originalFetch;
        if (originalPublicApiBaseUrl === undefined) {
          delete process.env.AGLIT_PUBLIC_API_BASE_URL;
        } else {
          process.env.AGLIT_PUBLIC_API_BASE_URL = originalPublicApiBaseUrl;
        }
        if (originalRemoteManagementUrl === undefined) {
          delete process.env.AGLIT_REMOTE_MANAGEMENT_URL;
        } else {
          process.env.AGLIT_REMOTE_MANAGEMENT_URL = originalRemoteManagementUrl;
        }
      }
    });
  });

  it('treats missing effective references endpoint as non-fatal', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/companies/me/roles')) {
        return {
          ok: true,
          json: async () => ({ success: true, roles: [] }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      }
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: async () => '{"error":"Not Found"}',
      };
    });
    (global as any).fetch = fetchMock;

    try {
      const app = express();
      app.use(express.json());
      app.use(
        '/workspaces',
        createPackageResourcesRouter(
          {
            storageManager: storage as any,
          },
          {
            prefix: 'workspaces',
          }
        )
      );

      const syncResponse = await request(app).post('/workspaces/sync-server').send({});

      expect(syncResponse.status).toBe(200);
      expect(syncResponse.body.success).toBe(true);
      expect(syncResponse.body.fetched).toBe(0);
      expect(syncResponse.body.created).toBe(0);
      expect(syncResponse.body.updated).toBe(0);
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('creates non-local workspace pointers via /workspaces', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const createResponse = await request(app).post('/workspaces').send({
      scopeType: 'company',
      scopeId: 'aglit.ai',
      sourceType: 'package',
      source: 'package:@aglit-ai/aglit-workspace',
      slug: 'aglit-workspace',
      displayName: 'Aglit Package Pointer',
    });

    expect(createResponse.status).toBe(201);
    expect(createResponse.body.success).toBe(true);
    expect(createResponse.body.reference).toEqual(
      expect.objectContaining({
        sourceType: 'package',
        sourceReference: 'package:@aglit-ai/aglit-workspace',
        scopeType: 'company',
        scopeId: 'aglit.ai',
      })
    );
  });

  it.skip('publishes local path sources by resolving package name from package.json', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: async () => ({
        success: true,
        reference: {
          id: workspaceId,
          scopeType: 'company',
          scopeId: 'aglit.ai',
          sourceType: 'zip_url',
          source: `https://app.aglit.ai/api/users/me/workspaces/${workspaceId}/artifact?scopeType=company&scopeId=aglit.ai`,
          slug: 'fixture-workspace',
          displayName: 'Fixture Aglit',
        },
      }),
    });
    (global as any).fetch = fetchMock;

    try {
      const publishResponse = await request(app)
        .post(`/workspaces/${encodeURIComponent(workspaceId)}/publish`)
        .send({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          companyId: 'aglit.ai',
          sourceType: 'local_path',
          source: packagePath,
        });

      expect(publishResponse.status).toBe(200);
      expect(publishResponse.body).toEqual(
        expect.objectContaining({
          success: true,
        })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [endpoint, options] = fetchMock.mock.calls[0];
      expect(String(endpoint)).toContain(
        `/users/me/workspaces/${encodeURIComponent(workspaceId)}/artifact`
      );
      expect((options as RequestInit).method).toBe('PUT');
      const headers = (options as RequestInit).headers as Record<string, string>;
      expect(headers['X-Aglit-Reference-Metadata']).toBeTruthy();
      expect(Buffer.isBuffer((options as RequestInit).body)).toBe(true);
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('does not require managed-reference auth for local path refs with scope metadata', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const nowIso = new Date().toISOString();
    await storage.put('workspaces', 'reference:ws_local_company_only', {
      id: 'ws_local_company_only',
      slug: 'aglit-local',
      displayName: 'Aglit Local',
      sourceType: 'local_path',
      sourcePath: '/tmp/does-not-exist',
      sourceReference: '/tmp/does-not-exist',
      packageRoot: '/tmp/does-not-exist',
      defaultsRoot: '/tmp/does-not-exist/dist/defaults',
      origin: 'local',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'local-hash',
      counts: {
        agents: 0,
        tasks: 0,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 0,
      },
      companyId: 'aglit.ai',
      scopeType: 'company',
      scopeId: 'aglit.ai',
    });

    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    try {
      const response = await request(app).get('/workspaces/ws_local_company_only/resources');
      expect(response.status).toBe(200);
      expect(response.body?.success).toBe(true);
      expect(response.body?.warning).toContain('not available locally');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('guards scoped reference resources behind effective-reference auth', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const createResponse = await request(app).post('/workspaces').send({
      scopeType: 'company',
      scopeId: 'aglit.ai',
      sourceType: 'package',
      source: 'package:@aglit-ai/aglit-workspace',
      slug: 'aglit-workspace',
      displayName: 'Aglit Package Pointer',
    });
    expect(createResponse.status).toBe(201);
    const workspaceId = createResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const noAuthResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/resources`
    );
    expect(noAuthResponse.status).toBe(401);
    expect(noAuthResponse.body?.success).toBe(false);

    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const originalFetch = global.fetch;
    let effectiveFetchCount = 0;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/companies/me/roles')) {
        return {
          ok: true,
          json: async () => ({ success: true, roles: [] }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      }
      if (url.includes('/users/me/workspaces')) {
        effectiveFetchCount += 1;
        const effectiveReferences =
          effectiveFetchCount >= 2
            ? [
                {
                  id: workspaceId,
                  scopeType: 'company',
                  scopeId: 'aglit.ai',
                  sourceType: 'package',
                  source: 'package:@aglit-ai/aglit-workspace',
                  slug: 'aglit-workspace',
                  displayName: 'Aglit Package Pointer',
                  enabled: true,
                },
              ]
            : [];
        return {
          ok: true,
          json: async () => ({
            success: true,
            effectiveReferences,
          }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    });
    (global as any).fetch = fetchMock;

    try {
      const unauthorizedResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/resources`
      );
      expect(unauthorizedResponse.status).toBe(403);
      expect(unauthorizedResponse.body?.success).toBe(false);

      const authorizedResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/resources`
      );
      expect(authorizedResponse.status).toBe(200);
      expect(authorizedResponse.body?.success).toBe(true);
      expect(authorizedResponse.body?.warning).toContain('not available locally yet');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const authorizedEffectiveFetchUrl = String(fetchMock.mock.calls[1]?.[0] || '');
      expect(authorizedEffectiveFetchUrl).toContain('companyId=aglit.ai');
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('guards source-zip downloads behind effective-reference auth', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const createResponse = await request(app).post('/workspaces').send({
      scopeType: 'company',
      scopeId: 'aglit.ai',
      sourceType: 'zip_url',
      source: 'https://example.com/downloads/aglit-protected.zip',
      slug: 'aglit-workspace',
      displayName: 'Aglit Protected Zip',
    });
    expect(createResponse.status).toBe(201);
    const workspaceId = createResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const originalFetch = global.fetch;
    const upstreamZipBuffer = Buffer.from('zip-content');
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              id: workspaceId,
              scopeType: 'company',
              scopeId: 'aglit.ai',
              sourceType: 'zip_url',
              source: 'https://example.com/downloads/aglit-protected.zip',
              slug: 'aglit-workspace',
              displayName: 'Aglit Protected Zip',
              enabled: true,
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () =>
          upstreamZipBuffer.buffer.slice(
            upstreamZipBuffer.byteOffset,
            upstreamZipBuffer.byteOffset + upstreamZipBuffer.byteLength
          ),
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/zip' : null),
        },
        text: async () => '',
        status: 200,
        statusText: 'OK',
      });
    (global as any).fetch = fetchMock;

    try {
      const unauthorizedResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/source-zip`
      );
      expect(unauthorizedResponse.status).toBe(403);

      const authorizedResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/source-zip`
      );
      expect(authorizedResponse.status).toBe(200);
      expect(authorizedResponse.headers['content-type']).toContain('application/zip');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('auto-refresh checks metadata first and applies updates for latest references', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    updateFixtureMetadataVersion(packagePath, '1.0.1');

    const result = await runPackageReferencesAutoRefresh(storage as any, {
      force: true,
      skipServerSync: true,
    });
    expect(result.ran).toBe(true);
    expect(result.checkedReferences).toBeGreaterThanOrEqual(1);
    expect(result.changedReferences).toBeGreaterThanOrEqual(1);
    expect(result.appliedUpdates).toBeGreaterThanOrEqual(1);

    const listResponse = await request(app).get('/workspaces');
    expect(listResponse.status).toBe(200);
    const updated = (listResponse.body?.references || []).find(
      (entry: any) => entry.id === workspaceId
    );
    expect(updated?.version).toBe('1.0.1');
  });

  it('refreshes bundled workspace references without a prior stored reference', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage({ workspaceId: 'ws_bundled_refresh' });
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-bundled-workspaces-'));
    fs.cpSync(
      path.join(packagePath, 'dist', 'defaults'),
      path.join(bundleRoot, 'fixture-workspace'),
      {
        recursive: true,
      }
    );
    const previousBundledRoot = process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = bundleRoot;

    try {
      const response = await request(app)
        .post('/workspaces/refresh')
        .send({ all: true, applyUpdates: true });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.results).toEqual(
        expect.arrayContaining([expect.objectContaining({ workspaceId: 'ws_bundled_refresh' })])
      );

      const stored = await storage.get('workspaces', 'reference:ws_bundled_refresh');
      expect(stored).toEqual(expect.objectContaining({ id: 'ws_bundled_refresh' }));
    } finally {
      if (previousBundledRoot === undefined) {
        delete process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
      } else {
        process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = previousBundledRoot;
      }
    }
  });

  it('auto-refresh skips internal aglit.ai company scope from @aglit.ai email', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/companies/me/roles')) {
        return {
          ok: true,
          json: async () => ({ success: true, roles: [] }),
          text: async () => '',
          status: 200,
          statusText: 'OK',
        };
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          effectiveReferences: [
            {
              id: 'ws_server_pkg_auto',
              scopeType: 'company',
              scopeId: 'aglit.ai',
              sourceType: 'package',
              source: 'package:@aglit-ai/aglit-workspace',
              slug: 'aglit-workspace',
              displayName: 'Aglit Package',
              version: '1.0.0',
              enabled: true,
              metadata: {
                companyName: 'Aglit AI',
                companyLogoUrl: 'https://app.aglit.ai/logo.png',
              },
            },
          ],
        }),
        text: async () => '',
        status: 200,
        statusText: 'OK',
      };
    });
    (global as any).fetch = fetchMock;

    try {
      const result = await runPackageReferencesAutoRefresh(storage as any, {
        force: true,
      });
      expect(result.ran).toBe(true);
      expect(result.syncedServerReferences).toBe(0);
      expect(
        fetchMock.mock.calls.some(call => String(call[0] || '').includes('/users/me/workspaces'))
      ).toBe(false);

      const stored = await storage.get('workspaces', 'reference:ws_server_pkg_auto');
      expect(stored).toBeNull();
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('filters internal aglit workspace references from the normal references list', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const nowIso = new Date().toISOString();
    await storage.put('workspaces', 'reference:ws_internal_local', {
      id: 'ws_internal_local',
      slug: 'aglit-workspace',
      packageName: '@aglit-ai/aglit-workspace',
      sourceType: 'package',
      sourceReference: 'package:@aglit-ai/aglit-workspace',
      sourcePath: path.join(process.cwd(), 'packages', 'aglit-workspace'),
      packageRoot: path.join(process.cwd(), 'packages', 'aglit-workspace'),
      defaultsRoot: path.join(process.cwd(), 'packages', 'aglit-workspace', 'dist', 'defaults'),
      source: 'defaults',
      updatePreference: 'latest',
      enabled: true,
      lastCheckedAt: nowIso,
      lastSyncedAt: nowIso,
      contentHash: 'hash-internal',
      counts: {
        agents: 1,
        tasks: 1,
        browserProfiles: 0,
        terminalProfiles: 0,
        desktopAppProfiles: 0,
        customTools: 0,
        skills: 0,
        widgets: 0,
      },
    });

    const response = await request(app).get('/workspaces');
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.references).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'ws_internal_local' })])
    );
  });

  it('tracks change history with actor and changed fields', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const historyResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/history`
    );
    expect(historyResponse.status).toBe(200);
    expect(historyResponse.body.success).toBe(true);
    expect(historyResponse.body.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: 'allen@aglit.ai',
          action: expect.stringMatching(/import_created|import_updated/),
          summary: expect.any(String),
          changedFields: expect.any(Array),
        }),
      ])
    );
  });

  it('includes git commit history for package-based references', async () => {
    try {
      execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return;
    }

    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    initializeGitRepository(packagePath);

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const historyResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/history`
    );
    expect(historyResponse.status).toBe(200);
    expect(historyResponse.body.success).toBe(true);
    expect(historyResponse.body.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'git',
          action: 'git_commit',
          actorEmail: 'bot@aglit.ai',
          summary: 'Initial package fixture',
        }),
      ])
    );
  });

  it('includes server audit history entries with actor user id/email', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const createResponse = await request(app).post('/workspaces').send({
      scopeType: 'company',
      scopeId: 'aglit.ai',
      sourceType: 'package',
      source: 'package:@aglit-ai/aglit-workspace',
      slug: 'aglit-workspace',
      displayName: 'Aglit Package Pointer',
    });
    expect(createResponse.status).toBe(201);
    const workspaceId = createResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        success: true,
        history: [
          {
            id: 'agraud_server_1',
            timestamp: new Date().toISOString(),
            action: 'updated',
            summary: 'Updated scoped aglit reference metadata.',
            changedFields: ['displayName'],
            actorUserId: 'google_abc123',
            actorEmail: 'builder@aglit.ai',
          },
        ],
      }),
      text: async () => '',
    });
    (global as any).fetch = fetchMock;

    try {
      const historyResponse = await request(app).get(
        `/workspaces/${encodeURIComponent(workspaceId)}/history`
      );
      expect(historyResponse.status).toBe(200);
      expect(historyResponse.body.success).toBe(true);
      expect(historyResponse.body.history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: 'server_audit',
            actorUserId: 'google_abc123',
            actorEmail: 'builder@aglit.ai',
            action: 'updated',
          }),
        ])
      );
      expect(fetchMock).toHaveBeenCalled();
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('clones a repository and maps the cloned path to the reference', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    initializeGitRepository(packagePath);
    const bareRepoPath = createBareGitRemoteFromPackage(packagePath);
    const cloneTargetPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-clone-')),
      'repo'
    );

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const cloneResponse = await request(app)
      .post(`/workspaces/${encodeURIComponent(workspaceId)}/clone`)
      .send({
        repositoryUrl: pathToFileURL(bareRepoPath).toString(),
        clonePath: cloneTargetPath,
      });

    expect(cloneResponse.status).toBe(200);
    expect(cloneResponse.body.success).toBe(true);
    expect(cloneResponse.body.clonePath).toBe(cloneTargetPath);
    expect(cloneResponse.body.reference).toEqual(
      expect.objectContaining({
        id: workspaceId,
        clonePath: cloneTargetPath,
        repositoryUrl: pathToFileURL(bareRepoPath)
          .toString()
          .replace(/\.git$/i, '.git'),
      })
    );
    expect(fs.existsSync(path.join(cloneTargetPath, 'package.json'))).toBe(true);
  });

  it('returns a diff between the live source and the mapped dev clone', async () => {
    const storage = new InMemoryStorageManager();
    container.registerInstance('ApiKeyService', new ApiKeyService(storage as any));
    await storage.put('oauth', 'sessions', {
      userSessions: {
        active: {
          session: { isActive: true },
          tokens: { accessToken: 'test-token' },
          user: { email: 'allen@aglit.ai' },
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/workspaces',
      createPackageResourcesRouter(
        {
          storageManager: storage as any,
        },
        {
          prefix: 'workspaces',
        }
      )
    );

    const packagePath = createFixturePackage();
    initializeGitRepository(packagePath);
    const bareRepoPath = createBareGitRemoteFromPackage(packagePath);
    const cloneTargetPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-diff-')),
      'repo'
    );

    const importResponse = await request(app).post('/workspaces/import').send({
      packagePath,
      updatePreference: 'latest',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
    });
    expect(importResponse.status).toBe(200);
    const workspaceId = importResponse.body?.reference?.id as string;
    expect(workspaceId).toBeTruthy();

    const cloneResponse = await request(app)
      .post(`/workspaces/${encodeURIComponent(workspaceId)}/clone`)
      .send({
        repositoryUrl: pathToFileURL(bareRepoPath).toString(),
        clonePath: cloneTargetPath,
      });
    expect(cloneResponse.status).toBe(200);

    updateFixtureMetadataVersion(cloneTargetPath, '2.0.0-dev');

    const diffResponse = await request(app).get(
      `/workspaces/${encodeURIComponent(workspaceId)}/diff`
    );

    expect(diffResponse.status).toBe(200);
    expect(diffResponse.body.success).toBe(true);
    expect(diffResponse.body.hasDiff).toBe(true);
    expect(diffResponse.body.diffText).toContain('2.0.0-dev');
    expect(diffResponse.body.diffText).toContain('live');
    expect(diffResponse.body.diffText).toContain('dev');
  });
});
