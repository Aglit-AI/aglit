/// <reference types="jest" />
import { activateNativeVoiceAudio } from './nativeVoiceAudioSession';
const scope = {
  agentId: 'employee',
  sessionId: 'chat',
  deviceId: 'device',
  workspaceId: 'workspace',
};
describe('strict native background audio activation', () => {
  it('rejects unsupported builds before enabling background audio', async () => {
    const mode = jest.fn();
    await expect(activateNativeVoiceAudio(scope, { setAudioMode: mode })).rejects.toThrow(
      'does not include'
    );
    expect(mode).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    'releases recording when audio or native activation fails (mode=%s)',
    async failMode => {
      const mode = jest.fn().mockImplementationOnce(async () => {
        if (failMode) throw new Error('mode failed');
      });
      const native = {
        startVoiceSession: jest.fn(async () => ({ active: false })),
        stopVoiceSession: jest.fn(async () => true),
      };
      await expect(
        activateNativeVoiceAudio(scope, { setAudioMode: mode, module: native })
      ).rejects.toThrow();
      expect(native.stopVoiceSession).toHaveBeenCalledTimes(1);
      expect(mode).toHaveBeenLastCalledWith(
        expect.objectContaining({ allowsRecording: false, shouldPlayInBackground: false })
      );
    }
  );
  it('requires the active native session to match the requested chat', async () => {
    const native = {
      startVoiceSession: jest.fn(async () => ({ active: true, sessionId: 'other-chat' })),
      stopVoiceSession: jest.fn(),
    };
    await expect(
      activateNativeVoiceAudio(scope, { setAudioMode: jest.fn(), module: native })
    ).rejects.toThrow('this chat');
    expect(native.stopVoiceSession).toHaveBeenCalled();
  });
  it('activates native audio before returning readiness', async () => {
    const mode = jest.fn(async () => {});
    const native = {
      startVoiceSession: jest.fn(async () => ({ active: true, sessionId: scope.sessionId })),
      stopVoiceSession: jest.fn(),
    };
    await activateNativeVoiceAudio(scope, { setAudioMode: mode, module: native });
    expect(mode.mock.invocationCallOrder[0]).toBeLessThan(
      native.startVoiceSession.mock.invocationCallOrder[0]
    );
    expect(mode).toHaveBeenCalledWith(
      expect.objectContaining({ interruptionMode: 'mixWithOthers' })
    );
    expect(native.stopVoiceSession).not.toHaveBeenCalled();
  });
});
