import * as path from 'node:path';

import { PathManager } from './path-manager';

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
