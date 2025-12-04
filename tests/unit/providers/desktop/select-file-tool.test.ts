import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals';
import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import type { DesktopService } from '../../../../packages/desktop-app/api/src/services/core/desktop-automation-service';
import { DesktopSelectFileTool } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/select-file';
import { execFile } from 'child_process';

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const util = jest.requireActual('util');

  const execFileMock = jest.fn(
    (_command: string, _args?: ReadonlyArray<string>, _options?: any, callback?: (...cbArgs: any[]) => void) => {
      if (typeof callback === 'function') {
        callback(null, '', '');
      }
    }
  );

  execFileMock[util.promisify.custom] = (command: string, args?: ReadonlyArray<string>, options?: any) => {
    execFileMock(command, args, options);
    return Promise.resolve({ stdout: '', stderr: '' });
  };

  return {
    ...actual,
    execFile: execFileMock,
  };
});

describe('DesktopSelectFileTool', () => {
  const execFileMock = execFile as jest.MockedFunction<typeof execFile>;
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let desktopServiceMock: DesktopService;
  let tempDir: string;
  let tempFile: string;

  beforeAll(async () => {
    Object.defineProperty(process, 'platform', {
      value: 'darwin',
    });
  });

  afterAll(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
  });

  beforeEach(async () => {
    execFileMock.mockClear();
    desktopServiceMock = {
      checkPlatformSupported: jest.fn(),
    } as unknown as DesktopService;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'select-file-tool-'));
    tempFile = path.join(tempDir, 'upload.txt');
    await fs.writeFile(tempFile, 'contents');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const extractScript = (): string => {
    expect(execFileMock).toHaveBeenCalled();
    const lastCall = execFileMock.mock.calls[execFileMock.mock.calls.length - 1];
    const argsArray = lastCall[1] as string[];
    return argsArray[argsArray.length - 1];
  };

  it('constructs a JXA script using filePath inputs and confirms selection', async () => {
    const tool = new DesktopSelectFileTool(desktopServiceMock);

    await tool.execute({
      filePath: tempFile,
      waitForDialogMs: 100,
      waitAfterNavigateMs: 200,
      postSelectionWaitMs: 300,
    });

    const script = extractScript();

    expect(script).toContain(tempDir);
    expect(script).toContain(path.basename(tempFile));
    expect(script).toContain('const shouldConfirm = true');
    expect(script).toContain('const reactivateWithShortcut = false');
    expect(script).toContain('const postSelectionDelay = 0.3');
  });

  it('supports folderPath + fileName inputs with dialog reactivation and no confirmation', async () => {
    const tool = new DesktopSelectFileTool(desktopServiceMock);

    await tool.execute({
      folderPath: tempDir,
      fileName: path.basename(tempFile),
      confirmSelection: false,
      reactivateDialogWithOpenShortcut: true,
    });

    const script = extractScript();

    expect(script).toContain(`systemEvents.keystroke('o', { using: ['command down'] })`);
    expect(script).toContain('const shouldConfirm = false');
    expect(script).toContain(tempDir);
    expect(script).toContain(path.basename(tempFile));
  });
});
