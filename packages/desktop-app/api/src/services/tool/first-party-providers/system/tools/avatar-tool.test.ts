/// <reference types="jest" />
/**
 * avatar-tool.test.ts
 *
 * Unit tests for AvatarTool - spawn objects and avatar actions.
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/avatar-tool.test.ts --runInBand
 *
 * For E2E tests with a running server, see:
 *   packages/desktop-app/tests/e2e/avatar-scene-e2e.test.ts
 */

import * as os from 'os';
import * as path from 'path';
import { AvatarTool } from './avatar-tool';

// Mock dependencies
jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(),
    isRegistered: jest.fn().mockReturnValue(false),
    register: jest.fn(),
    registerSingleton: jest.fn(),
  },
  singleton: () => (target: any) => target,
  inject: () => () => {},
  injectable: () => (target: any) => target,
  delay: () => () => {},
  Lifecycle: { Singleton: 'Singleton' },
}));

jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(),
}));

jest.mock('../../../../chat/chat-history-service', () => ({
  addSpawnedObjectToSession: jest.fn(),
  removeSpawnedObjectFromSession: jest.fn(),
  updateSessionBackground: jest.fn(),
  updateSessionLighting: jest.fn(),
}));

jest.mock('../../../../core/motion/motion-recording-service', () => ({
  MotionRecordingService: jest.fn(),
}));

jest.mock('./kokoro-bridge', () => ({
  speak: jest.fn().mockResolvedValue({ success: true }),
  playAudioFile: jest.fn(),
  getVoiceForLanguage: jest.fn().mockReturnValue({ voice: 'af_heart', lang: 'en-us' }),
  isLanguageSupported: jest.fn().mockReturnValue(true),
  warmupKokoroEnvironment: jest.fn(),
}));

jest.mock('../../../utils/session-desktop-artifacts', () => ({
  resolveSessionDirectories: jest.fn().mockReturnValue(null),
}));

jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn().mockReturnValue(path.join(os.tmpdir(), 'test-user-data')),
  },
}));

jest.mock('../../../../agent/agent-management-service');

describe('AvatarTool', () => {
  let tool: AvatarTool;

  beforeEach(() => {
    jest.clearAllMocks();
    tool = new AvatarTool();
  });

  describe('Basic properties', () => {
    it('should have correct id', () => {
      expect(tool.id).toBe('p1_avatar');
    });

    it('should have correct name', () => {
      expect(tool.name).toBe('p1_avatar');
    });

    it('should auto-execute spawn_object', () => {
      expect(tool.isReadOnly).toContain('spawn_object');
    });

    it('should auto-execute test_avatar', () => {
      expect(tool.isReadOnly).toContain('test_avatar');
    });

    it('should auto-execute list_avatars', () => {
      expect(tool.isReadOnly).toContain('list_avatars');
    });
  });

  describe('spawn_object action', () => {
    it('should default position to floor (y=0, z=-1) when not provided', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'sphere',
            color: '#ff8c00',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('position (0, 0, -1)');

      // Check event emission
      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.position).toEqual({ x: 0, y: 0, z: -1 });
    });

    it('should use provided position when specified', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'box',
            color: '#00ff00',
            position: { x: 1, y: 2, z: 3 },
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('position (1, 2, 3)');

      // Check event emission
      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.position).toEqual({ x: 1, y: 2, z: 3 });
    });

    it('should default scale to (1, 1, 1) when not provided', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'cylinder',
            color: '#0000ff',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.scale).toEqual({ x: 1, y: 1, z: 1 });
    });

    it('should generate unique object ID', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'plane',
            color: '#888888',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toMatch(/ID: obj_\d+_\w+/);
    });

    it('should use provided object ID when specified', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      await tool.execute(
        {
          action: 'spawn_object',
          object: {
            id: 'my-custom-id',
            type: 'sphere',
            color: '#ff0000',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.id).toBe('my-custom-id');
    });

    it('should require object parameter', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should require object.type parameter', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: { color: '#ff0000' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should require modelUrl for model type', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: { type: 'model' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('modelUrl is required');
    });
  });

  describe('list_avatars action', () => {
    it('should list available avatars', async () => {
      const result = await tool.execute(
        {
          action: 'list_avatars',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('available avatars');
    });
  });

  describe('remove_object action', () => {
    it('should require object.id parameter', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should not allow removing protected objects (desk)', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
          object: { id: 'office-desk-top' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      // The protected object check returns success=false in the result data
      const meta = (result as any)._meta;
      expect(meta?.result?.success).toBe(false);
      expect(meta?.result?.message).toContain('Cannot remove protected object');
    });

    it('should not allow removing protected objects (monitor)', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
          object: { id: 'office-monitor' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      // The protected object check returns success=false in the result data
      const meta = (result as any)._meta;
      expect(meta?.result?.success).toBe(false);
      expect(meta?.result?.message).toContain('Cannot remove protected object');
    });
  });

  describe('action validation', () => {
    it('should require action parameter', async () => {
      const result = await tool.execute({}, { sessionId: 'test-session', agentId: 'test-agent' });

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('action parameter is required');
    });

    it('should reject invalid action', async () => {
      const result = await tool.execute(
        {
          action: 'invalid_action',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('Invalid action');
    });
  });
});
