import * as path from 'node:path';

import { PathManager } from './path-manager';

describe('PathManager.shouldUsePackagedUserDataInDev', () => {
  const original = process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA;
  const originalManaged = process.env.AGLIT_MANAGED_DEVICE;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA;
    } else {
      process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA = original;
    }
    if (originalManaged === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManaged;
    }
  });

  it('does not share the packaged store just because this is a managed device', () => {
    delete process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    expect(PathManager.shouldUsePackagedUserDataInDev()).toBe(false);
  });

  it('shares the packaged store only when explicitly requested', () => {
    process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA = '1';
    process.env.AGLIT_MANAGED_DEVICE = '1';
    expect(PathManager.shouldUsePackagedUserDataInDev()).toBe(true);
  });

  it('honors an explicit opt-out', () => {
    process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA = '0';
    process.env.AGLIT_MANAGED_DEVICE = '1';
    expect(PathManager.shouldUsePackagedUserDataInDev()).toBe(false);
  });
});

describe('PathManager.getFfmpegBinaryCandidates', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('includes the installed platform package from the current workspace', () => {
    const workspaceRoot = path.resolve('/tmp/aglit-ffmpeg-workspace');
    const binaryName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    jest.spyOn(PathManager, 'findWorkspaceRoot').mockReturnValue(workspaceRoot);

    expect(PathManager.getFfmpegBinaryCandidates()).toContain(
      path.resolve(
        path.join(
          workspaceRoot,
          'node_modules',
          '@ffmpeg-installer',
          `${process.platform}-${process.arch}`,
          binaryName
        )
      )
    );
  });
});
