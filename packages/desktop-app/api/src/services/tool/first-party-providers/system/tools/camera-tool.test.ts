/// <reference types="jest" />

jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(() => true),
}));

import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';
import { CameraTool } from './camera-tool';

const nowIso = () => new Date().toISOString();

describe('CameraTool', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('falls back to remote capture when desktop capture has no local camera devices', async () => {
    const desktopStart = jest.fn().mockRejectedValue(new Error('No camera devices available'));
    const desktopGet = jest.fn().mockReturnValue(null);
    const cameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: desktopGet,
      startStream: desktopStart,
      listDevices: jest.fn(),
      updateStream: jest.fn(),
      stopStream: jest.fn(),
    } as any;

    const pendingStream = {
      streamId: 'remote-stream-1',
      agentId: 'agent-1',
      sessionId: 'session-1',
      label: 'Camera',
      fps: 0.5,
      status: 'pending',
      startedAt: nowIso(),
      updatedAt: nowIso(),
      outputDir: 'C:\\tmp\\remote-camera',
      frameCount: 0,
    };
    const remoteCameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: jest.fn().mockReturnValue(null),
      createPendingStream: jest.fn().mockResolvedValue(pendingStream),
      stopStream: jest.fn().mockResolvedValue(true),
    } as any;

    const tool = new CameraTool(cameraService, remoteCameraService);
    const result = await tool.execute(
      { action: 'capture', source: 'desktop', label: 'Headshot Capture' },
      { id: 'exec-1', agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(result.content[0]?.type).toBe('text');
    expect(result.content[0]?.text).toContain('Remote camera request sent');
    expect(cameraService.startStream).toHaveBeenCalledTimes(1);
    expect(remoteCameraService.createPendingStream).toHaveBeenCalledTimes(1);
    expect(emitEventToSession).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ type: 'remote_camera_request' })
    );
  });

  it('returns a tool error (without throwing) when desktop capture fails and remote fallback is unavailable', async () => {
    const cameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: jest.fn().mockReturnValue(null),
      startStream: jest.fn().mockRejectedValue(new Error('No camera devices available')),
      listDevices: jest.fn(),
      updateStream: jest.fn(),
      stopStream: jest.fn(),
    } as any;

    const tool = new CameraTool(cameraService);
    const result = await tool.execute(
      { action: 'capture', source: 'desktop', label: 'Headshot Capture' },
      { id: 'exec-2', agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.type).toBe('text');
    expect(result.content[0]?.text).toContain('No camera devices available');
  });

  it('keeps remote stream pending and returns success when direct session emit is unavailable', async () => {
    const cameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: jest.fn().mockReturnValue(null),
      startStream: jest.fn(),
      listDevices: jest.fn(),
      updateStream: jest.fn(),
      stopStream: jest.fn(),
    } as any;

    const pendingStream = {
      streamId: 'remote-stream-emit-fallback',
      agentId: 'agent-1',
      sessionId: 'session-1',
      label: 'Camera',
      fps: 0.5,
      status: 'pending',
      startedAt: nowIso(),
      updatedAt: nowIso(),
      outputDir: 'C:\\tmp\\remote-camera',
      frameCount: 0,
    };
    const remoteCameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: jest.fn().mockReturnValue(null),
      createPendingStream: jest.fn().mockResolvedValue(pendingStream),
      stopStream: jest.fn().mockResolvedValue(true),
    } as any;

    (emitEventToSession as jest.Mock).mockReturnValueOnce(false);

    const tool = new CameraTool(cameraService, remoteCameraService);
    const result = await tool.execute(
      { action: 'capture', source: 'remote', label: 'Headshot Capture' },
      { id: 'exec-3', agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(result.content[0]?.type).toBe('text');
    expect(result.content[0]?.text).toContain('queued');
    expect(remoteCameraService.createPendingStream).toHaveBeenCalledTimes(1);
    expect(remoteCameraService.stopStream).not.toHaveBeenCalled();
  });

  it('keeps desktop capture behavior unchanged when desktop camera start succeeds', async () => {
    const desktopStream = {
      streamId: 'desktop-stream-1',
      agentId: 'agent-1',
      sessionId: 'session-1',
      label: 'Desktop Camera',
      fps: 5,
      status: 'running',
      startedAt: nowIso(),
      updatedAt: nowIso(),
      frameCount: 1,
      latestFrameTimestamp: Date.now(),
      outputDir: 'C:\\tmp\\camera',
    };

    const cameraService = {
      listStreams: jest.fn().mockReturnValue([desktopStream]),
      getStream: jest.fn().mockReturnValue(desktopStream),
      startStream: jest.fn().mockResolvedValue(desktopStream),
      listDevices: jest.fn(),
      updateStream: jest.fn(),
      stopStream: jest.fn(),
    } as any;

    const remoteCameraService = {
      listStreams: jest.fn().mockReturnValue([]),
      getStream: jest.fn().mockReturnValue(null),
      createPendingStream: jest.fn(),
      stopStream: jest.fn(),
    } as any;

    const tool = new CameraTool(cameraService, remoteCameraService);
    const result = await tool.execute(
      { action: 'capture', source: 'desktop', label: 'Headshot Capture' },
      { id: 'exec-4', agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(result.content[0]?.type).toBe('text');
    expect(result.content[0]?.text).toContain('Camera stream started');
    expect(cameraService.startStream).toHaveBeenCalledTimes(1);
    expect(remoteCameraService.createPendingStream).not.toHaveBeenCalled();
    expect(emitEventToSession).not.toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ type: 'remote_camera_request' })
    );
  });
});
