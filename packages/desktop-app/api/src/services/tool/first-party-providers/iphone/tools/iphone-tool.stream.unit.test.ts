import { IphoneTool } from './iphone-tool';
import { registerIphoneToolStream } from '../../../../devices/iphone-tool-stream';
import fs from 'fs';
import os from 'os';
import path from 'path';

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
  it('keeps explicit screenshots and publishes a scoped copy using passive capture', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agli-2732-proof-'));
    try {
      const tool = new IphoneTool();
      const outputPath = path.join(dir, 'requested.png');
      const proofPath = path.join(dir, 'scoped', 'proof.png');
      const sessionAssetUri = '/session-assets/agent/chat/iphone/proof.png';
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
        'base64'
      );
      const request = jest
        .spyOn(tool as any, 'request')
        .mockResolvedValue({ ok: true, pngBase64: bytes.toString('base64') });
      jest
        .spyOn(tool as any, 'defaultScreenshotTarget')
        .mockReturnValue({ outputPath: proofPath, sessionAssetUri });
      const result = await (tool as any).captureScreenshot(
        target.bridgeUrl,
        target.udid,
        outputPath,
        context
      );
      expect(result).toMatchObject({ outputPath, sessionAssetUri });
      expect(result.pngBase64).toBeUndefined();
      expect(fs.readFileSync(outputPath)).toEqual(bytes);
      expect(fs.readFileSync(proofPath)).toEqual(bytes);
      expect(request).toHaveBeenCalledWith(
        target.bridgeUrl,
        'POST',
        '/screenshot',
        { udid: target.udid, allowWda: false, systemUi: false },
        expect.anything()
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('publishes the latest successful sequence image when the final capture fails', async () => {
    const tool = new IphoneTool();
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    jest
      .spyOn(tool as any, 'captureScreenshot')
      .mockResolvedValueOnce({
        ok: true,
        sessionAssetUri: '/session-assets/agent/chat/iphone/first.png',
      })
      .mockRejectedValueOnce(new Error('busy'));
    const result = await tool.execute(
      { action: 'screenshot_series', outputPrefix: '/unused', count: 2, intervalMs: 0 },
      context
    );
    expect(result.structuredContent).toMatchObject({
      success: true,
      sessionAssetUri: '/session-assets/agent/chat/iphone/first.png',
    });
    expect(registerIphoneToolStream).toHaveBeenLastCalledWith(
      target,
      context,
      '/session-assets/agent/chat/iphone/first.png'
    );
  });
  it('adds a passive scoped image to status-only native controls', async () => {
    const tool = new IphoneTool();
    const native = jest.spyOn(tool as any, 'executeAction').mockResolvedValue({ ok: true });
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    const capture = jest.spyOn(tool as any, 'captureScreenshot').mockResolvedValue({
      ok: true,
      outputPath: '/proof.png',
      sessionAssetUri: '/session-assets/agent/chat/iphone/proof.png',
    });
    const result = await tool.execute({ action: 'tap' }, context);
    expect(capture).toHaveBeenCalledWith(target.bridgeUrl, target.udid, undefined, context, 10000);
    expect(native.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[0]);
    expect(result.structuredContent).toMatchObject({
      success: true,
      outputPath: '/proof.png',
      sessionAssetUri: '/session-assets/agent/chat/iphone/proof.png',
    });
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('preserves successful input if passive capture fails', async () => {
    const tool = new IphoneTool();
    const native = jest.spyOn(tool as any, 'executeAction').mockResolvedValue({ ok: true });
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    jest.spyOn(tool as any, 'captureScreenshot').mockRejectedValue(new Error('busy'));
    const result = await tool.execute({ action: 'press' }, context);
    expect(result.isError).toBeUndefined();
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('does not capture failed, hidden or non-persisted controls', async () => {
    const tool = new IphoneTool();
    const native = jest.spyOn(tool as any, 'executeAction').mockResolvedValue({ ok: true });
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    const capture = jest.spyOn(tool as any, 'captureScreenshot');
    for (const overrides of [
      { sessionId: 'hidden' },
      { hiddenFromConversation: true },
      { persistExecution: false },
      { abortSignal: AbortSignal.abort() },
    ]) {
      await tool.execute({ action: 'tap' }, { ...context, ...overrides });
    }
    native.mockResolvedValueOnce({ ok: false, error: 'failed' });
    await tool.execute({ action: 'tap' }, context);
    expect(capture).not.toHaveBeenCalled();
  });
  it('registers before native input and attaches stream metadata and captured proof afterward', async () => {
    const tool = new IphoneTool();
    const native = jest.spyOn(tool as any, 'executeAction').mockResolvedValue({
      ok: true,
      sessionAssetUri: '/session-assets/agent/chat/iphone/proof.png',
    });
    const capture = jest.spyOn(tool as any, 'captureScreenshot');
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
    expect(capture).not.toHaveBeenCalled();
  });
  it('leaves discovery actions without a stream and preserves successful unassigned actions', async () => {
    const tool = new IphoneTool();
    jest.spyOn(tool as any, 'executeAction').mockResolvedValue({ ok: true });
    jest.spyOn(tool as any, 'captureScreenshot').mockRejectedValue(new Error('busy'));
    jest.spyOn(tool as any, 'resolveBridgeUrl').mockReturnValue(target.bridgeUrl);
    const resolve = jest.spyOn(tool as any, 'resolveUdid').mockResolvedValue(target.udid);
    await tool.execute({ action: 'status' }, context);
    expect(resolve).not.toHaveBeenCalled();
    expect(registerIphoneToolStream).not.toHaveBeenCalled();
    (registerIphoneToolStream as jest.Mock).mockResolvedValue(null);
    expect((await tool.execute({ action: 'tap' }, context)).isError).toBeUndefined();
  });
});
