import { jest } from '@jest/globals';

import { getRuntimeAPI } from '../../api/runtime-api';
import { createRegisteredFrameVideo } from './registeredDeviceFrameVideo';
import { createRegisteredNativeVideo } from './registeredDeviceNativeVideo';
import { createRegisteredDeviceWebRtcCapture } from './registeredDeviceWebRtcCapture';

jest.mock('../../api/runtime-api', () => ({
  getRuntimeAPI: jest.fn(),
}));

jest.mock('./registeredDeviceFrameVideo', () => ({
  createRegisteredFrameVideo: jest.fn(),
}));

jest.mock('./registeredDeviceNativeVideo', () => ({
  createRegisteredNativeVideo: jest.fn(),
}));

const target = {
  registeredDeviceId: 'phone-1',
  workspaceId: 'workspace-1',
  primaryLaptopDeviceId: 'laptop-1',
  agentId: 'agent-1',
  chatSessionId: 'chat-1',
  webrtcSessionId: 'webrtc-1',
};

const mediaStream = (name: string) => ({ name }) as unknown as MediaStream;

describe('createRegisteredDeviceWebRtcCapture', () => {
  const fetchRaw = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    fetchRaw.mockResolvedValue({
      ok: true,
      body: {} as ReadableStream<Uint8Array>,
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
    });
    (getRuntimeAPI as jest.Mock).mockReturnValue({ fetchRaw });
  });

  it('uses the authenticated frame publisher when native video stalls', async () => {
    const frameCleanup = jest.fn();
    let nativeAbort: (() => void) | undefined;
    let frameController: AbortController | undefined;

    (createRegisteredNativeVideo as jest.Mock).mockImplementation(
      (_source: ReadableStream<Uint8Array>, abort: () => void) => {
        nativeAbort = abort;
        const signal = fetchRaw.mock.calls[0]?.[3]?.signal as AbortSignal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        });
      }
    );
    (createRegisteredFrameVideo as jest.Mock).mockImplementation(
      (_target: unknown, controller: AbortController) => {
        frameController = controller;
        return Promise.resolve({ mediaStream: mediaStream('frame'), cleanup: frameCleanup });
      }
    );

    const capture = await createRegisteredDeviceWebRtcCapture(target);

    expect((capture.mediaStream as unknown as { name: string }).name).toBe('frame');
    expect(frameController?.signal.aborted).toBe(false);
    expect(nativeAbort).toBeDefined();
    expect(fetchRaw.mock.calls[0]?.[3]?.signal.aborted).toBe(true);

    capture.cleanup();
    expect(frameCleanup).toHaveBeenCalledTimes(1);
    expect(frameController?.signal.aborted).toBe(true);
  });

  it('keeps native video as the fast path and cancels frame capture', async () => {
    const nativeCleanup = jest.fn();
    let frameController: AbortController | undefined;

    (createRegisteredNativeVideo as jest.Mock).mockResolvedValue({
      mediaStream: mediaStream('native'),
      cleanup: nativeCleanup,
    });
    (createRegisteredFrameVideo as jest.Mock).mockImplementation(
      (_target: unknown, controller: AbortController) => {
        frameController = controller;
        return new Promise(() => undefined);
      }
    );

    const capture = await createRegisteredDeviceWebRtcCapture(target);

    expect((capture.mediaStream as unknown as { name: string }).name).toBe('native');
    expect(frameController?.signal.aborted).toBe(true);

    capture.cleanup();
    expect(nativeCleanup).toHaveBeenCalledTimes(1);
  });
});
