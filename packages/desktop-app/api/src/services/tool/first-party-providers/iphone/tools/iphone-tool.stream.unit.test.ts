import { IphoneTool } from './iphone-tool';
import { registerIphoneToolStream } from '../../../../devices/iphone-tool-stream';

jest.mock('../../base-tool', () => ({
  BaseTool: class {
    createSuccessResult(payload: unknown) {
      return { content: [], structuredContent: payload };
    }
    createErrorResult(error: unknown) {
      return { content: [], isError: true, error };
    }
  },
}));
jest.mock('../../common/tart-guest-gateway', () => ({
  rewriteTartGuestBridgeUrl: (url: string) => url,
}));
jest.mock('../../../../devices/iphone-tool-stream', () => ({
  registerIphoneToolStream: jest.fn(),
}));

describe('iPhone native action stream handoff', () => {
  const context = { id: 'call', agentId: 'agent', sessionId: 'chat' };
  const target = { udid: 'native-phone', bridgeUrl: 'http://bridge' };
  const stream = {
    appId: 'desktop',
    streamId: 'device:phone',
    windowId: 'device:phone',
    sessionId: 'chat',
    registeredDeviceId: 'phone',
  };
  beforeEach(() => jest.clearAllMocks());
  it('registers before native input and attaches stream metadata and captured proof afterward', async () => {
    const tool = new IphoneTool();
    const native = jest.spyOn(tool as any, 'executeAction').mockResolvedValue({
      ok: true,
      sessionAssetUri: '/session-assets/agent/chat/iphone/proof.png',
    });
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    (registerIphoneToolStream as jest.Mock).mockResolvedValue(stream);
    const result = await tool.execute({ action: 'tap', bundleId: 'ai.aglit.mobile' }, context);
    expect(registerIphoneToolStream).toHaveBeenNthCalledWith(1, target, context);
    expect((registerIphoneToolStream as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      native.mock.invocationCallOrder[0]
    );
    expect(native).toHaveBeenCalledWith(
      'tap',
      {
        action: 'tap',
        bundleId: 'ai.aglit.mobile',
        udid: target.udid,
      },
      target.bridgeUrl,
      context,
      target.udid
    );
    expect(registerIphoneToolStream).toHaveBeenNthCalledWith(
      2,
      target,
      context,
      '/session-assets/agent/chat/iphone/proof.png'
    );
    expect(result._meta).toMatchObject({
      appId: 'desktop',
      streamId: 'device:phone',
      registeredDeviceId: 'phone',
    });
  });
  it('leaves discovery actions without a stream and preserves successful unassigned actions', async () => {
    const tool = new IphoneTool();
    jest.spyOn(tool as any, 'executeAction').mockResolvedValue({ ok: true });
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    const resolve = jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    await tool.execute({ action: 'status' }, context);
    expect(resolve).not.toHaveBeenCalled();
    expect(registerIphoneToolStream).not.toHaveBeenCalled();
    (registerIphoneToolStream as jest.Mock).mockResolvedValue(null);
    expect((await tool.execute({ action: 'tap' }, context)).isError).toBeUndefined();
  });
});
