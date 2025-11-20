import { AgentConfig } from '@aglit-ai/types';
import { createAgentRouter } from '../../api/src/routers/agent-router';
import { AgentManagementService } from '../../api/src/services/agent/agent-management-service';
import { RemoteAccessService } from '../../api/src/services/remote/remote-access-service';
import { ApiKeyService } from '../../api/src/services/auth/api-key-service';
import { container } from 'tsyringe';
import express from 'express';
import request from 'supertest';
import { PathManager } from '../../api/src/utils/path-manager';
import * as os from 'os';
import * as fs from 'fs/promises';
import * as path from 'path';

// Mock dependencies
const mockAgentManagementService = {
  getAgent: jest.fn(),
  updateAgent: jest.fn(),
} as unknown as AgentManagementService;

const mockRemoteAccessService = {} as unknown as RemoteAccessService;
const mockApiKeyService = {} as unknown as ApiKeyService;

describe('Agent Router - Gemini Configuration', () => {
  let app: express.Application;

  beforeAll(() => {
    container.registerInstance(AgentManagementService, mockAgentManagementService);
    container.registerInstance(RemoteAccessService, mockRemoteAccessService);
    container.registerInstance(ApiKeyService, mockApiKeyService);
    container.registerInstance(
      'FileStorageManager',
      {}
    ); // Mock FileStorageManager if needed
    container.registerInstance(
      'WarmSessionManager',
      {}
    ); // Mock WarmSessionManager if needed
    container.registerInstance(
      'EvaluationStorageService',
      {}
    ); // Mock EvaluationStorageService if needed
    container.registerInstance(
      'SessionOrchestratorService',
      {}
    ); // Mock SessionOrchestratorService if needed

    const router = createAgentRouter(
      {
        agentManagementService: mockAgentManagementService,
        remoteAccessService: mockRemoteAccessService,
        apiKeyService: mockApiKeyService,
      },
      { prefix: '/agents' }
    );
    app = express();
    app.use(express.json());
    app.use('/agents', router);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('should configure Gemini Desktop with MCP server', async () => {
    const agentId = 'test-gemini-agent';
    const agentName = 'Test Gemini Agent';
    const mockAgent: AgentConfig = {
      id: agentId,
      name: agentName,
      systemPrompt: 'Test prompt',
      toolIds: [],
    };

    mockAgentManagementService.getAgent = jest.fn().mockResolvedValue(mockAgent);
    jest.spyOn(PathManager, 'getMCPStandalonePath').mockReturnValue('/mock/path/to/mcp-stdio-server.js');
    jest.spyOn(PathManager, 'getAppInstallationPath').mockReturnValue('/mock/path/to/app');
    jest.spyOn(os, 'homedir').mockReturnValue('/mock/home');
    jest.spyOn(fs, 'readFile').mockRejectedValue(new Error('File not found')); // No existing config
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined);

    const res = await request(app).post(`/agents/${agentId}/configure-gemini`).send({ autoRestart: false });

    expect(res.statusCode).toEqual(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toContain('Gemini Desktop has been configured');
    expect(fs.writeFile).toHaveBeenCalled();

    const expectedConfigPath = path.join(
      '/mock/home',
      'Library',
      'Application Support',
      'Gemini',
      'gemini_desktop_config.json'
    );
    expect(fs.writeFile).toHaveBeenCalledWith(
      expectedConfigPath,
      expect.stringContaining(`"command": "node",`),
      'utf8'
    );
  });
});