/// <reference types="jest" />
/** @jest-environment node */

describe('getDesktopBuildInfoSummary', () => {
  const originalPath = process.env.AGLIT_DESKTOP_BUILD_INFO_PATH;

  afterEach(() => {
    jest.resetModules();
    if (originalPath === undefined) delete process.env.AGLIT_DESKTOP_BUILD_INFO_PATH;
    else process.env.AGLIT_DESKTOP_BUILD_INFO_PATH = originalPath;
  });

  it('keeps health identity constant-size while retaining manifest totals', () => {
    const fs = require('fs') as typeof import('fs');
    const os = require('os') as typeof import('os');
    const path = require('path') as typeof import('path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-build-info-'));
    const infoPath = path.join(root, 'build-info.json');
    fs.writeFileSync(
      infoPath,
      JSON.stringify({
        buildId: 'build-1',
        fingerprint: 'fingerprint-1',
        files: [
          { path: 'a.js', sha256: 'a', bytes: 10 },
          { path: 'b.js', sha256: 'b', bytes: 20 },
        ],
      })
    );
    process.env.AGLIT_DESKTOP_BUILD_INFO_PATH = infoPath;
    jest.resetModules();
    const { getDesktopBuildInfoSummary } = require('./build-info') as typeof import('./build-info');

    expect(getDesktopBuildInfoSummary()).toEqual({
      buildId: 'build-1',
      fingerprint: 'fingerprint-1',
      fileCount: 2,
      totalBytes: 30,
    });
    fs.rmSync(root, { recursive: true, force: true });
  });
});
