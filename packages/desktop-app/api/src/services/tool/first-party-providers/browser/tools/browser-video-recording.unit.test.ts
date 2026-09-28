import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { SessionManager } from '../../../../core/session-manager';
import { PathManager } from '../../../../../utils/path-manager';
import { BrowserVideoRecordingTool } from './browser-video-recording';

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return {
    ...actual,
    execFile: jest.fn(
      (
        binary: string,
        args: string[],
        options: unknown,
        callback: (error: null, stdout: string, stderr: string) => void
      ) => {
        require('fs').writeFileSync(args[args.length - 1], 'test video');
        callback(null, '', '');
      }
    ),
  };
});

describe('BrowserVideoRecordingTool', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-video-recording-'));
  const context = { agentId: 'agent-1', sessionId: 'session-1' };

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  afterEach(() => jest.restoreAllMocks());

  const createTool = (failCapture = false) => {
    jest.spyOn(PathManager, 'getFfmpegBinaryPath').mockReturnValue('ffmpeg');
    const screenshot = jest.fn(
      async (
        _sessionId: string,
        savePath: string,
        _options: { tabId: number; allowFocus: boolean }
      ) => {
        if (failCapture) return { success: false, error: 'tab capture unavailable' };
        fs.writeFileSync(savePath, 'frame');
        return { success: true, screenshotPath: savePath };
      }
    );
    const browserService = {
      ensureSessionForAgent: jest.fn(async () => ({ tabId: 42 })),
      screenshot,
      toSessionAssetUri: jest.fn(
        (filePath: string) => `/session-assets/agent-1/session-1/${path.basename(filePath)}`
      ),
    } as unknown as BrowserService;
    const sessionManager = {
      getSessionPath: jest.fn(() => root),
    } as unknown as SessionManager;
    return {
      tool: new BrowserVideoRecordingTool(browserService, sessionManager),
      browserService,
      screenshot,
    };
  };

  it('requires an explicit tab target', () => {
    const { tool } = createTool();
    expect(() => tool.validateArgs({})).toThrow('explicit positive tabId');
    expect(() => tool.validateArgs({ tabId: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      'explicit positive tabId'
    );
    expect(() => tool.validateArgs({ tabId: 42 })).not.toThrow();
  });


  it('records the owned tab without focusing Chrome and returns a scoped video', async () => {
    const { tool, browserService, screenshot } = createTool();
    const started = await tool.execute({ action: 'start_video_recording', tabId: 42 }, context);
    expect(started.isError).toBe(false);
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith({ ...context, tabId: 42 });
    for (let attempt = 0; screenshot.mock.calls.length < 2 && attempt < 20; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const stopped = await tool.execute({ action: 'stop_video_recording', tabId: 42 }, context);
    expect(stopped.isError).toBe(false);
    expect(
      screenshot.mock.calls.every(call => call[2].tabId === 42 && call[2].allowFocus === false)
    ).toBe(true);
    expect((stopped.structuredContent as any).videoAssetUri).toMatch(
      /^\/session-assets\/agent-1\/session-1\//
    );
    expect(fs.existsSync((stopped.structuredContent as any).filePath)).toBe(true);
  });

  it('does not stop a different tab or hide a capture failure', async () => {
    const { tool } = createTool();
    await tool.execute({ action: 'start_video_recording', tabId: 42 }, context);
    const wrongTab = await tool.execute({ action: 'stop_video_recording', tabId: 43 }, context);
    expect(wrongTab.isError).toBe(true);
    await tool.execute({ action: 'stop_video_recording', tabId: 42 }, context);

    const failed = createTool(true).tool;
    const result = await failed.execute({ action: 'start_video_recording', tabId: 42 }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: 'tab capture unavailable' });
  });
});
