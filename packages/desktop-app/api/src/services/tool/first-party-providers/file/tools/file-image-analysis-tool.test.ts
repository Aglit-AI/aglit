/// <reference types="jest" />

import { describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'events';

import type { ProviderInvocationHandle } from '../../../../chat/chat-orchestrator-service';
import { ImageAnalysisTool } from './file-image-analysis-tool';

describe('ImageAnalysisTool', () => {
  it('times out and kills the provider if no response is received', async () => {
    const tool = new ImageAnalysisTool();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();

    const kill: ProviderInvocationHandle['kill'] = jest.fn(() => undefined);

    const handle: ProviderInvocationHandle = {
      provider: 'gemini',
      stdout,
      stderr,
      onExit: () => undefined,
      onError: () => undefined,
      kill,
      cleanup: jest.fn(async () => undefined),
      displayCommand: 'test',
      requiresContainer: false,
    };

    const promise = (tool as any).captureAssistantResponse(handle, 30);

    await expect(promise).rejects.toThrow('timed out');
    expect(handle.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
