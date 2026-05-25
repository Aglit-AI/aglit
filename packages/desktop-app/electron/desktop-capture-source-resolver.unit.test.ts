import { describe, expect, it } from '@jest/globals';

import { matchDesktopCaptureScreenSource } from './desktop-capture-source-resolver';

describe('matchDesktopCaptureScreenSource', () => {
  it('maps display index 1 to the primary Electron display id on Windows', () => {
    const match = matchDesktopCaptureScreenSource({
      platform: 'win32',
      requestedDisplayId: '1',
      displays: [
        { id: 2528732444, primary: true },
        { id: 3371911122, primary: false },
      ],
      sources: [
        { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Display 1' },
        { id: 'screen:3371911122:0', display_id: '3371911122', name: 'Display 2' },
      ],
    });

    expect(match).toEqual(
      expect.objectContaining({
        id: 'screen:2528732444:0',
        display_id: '2528732444',
      })
    );
  });

  it('maps display index 1 to the primary Electron display id on macOS', () => {
    const match = matchDesktopCaptureScreenSource({
      platform: 'darwin',
      requestedDisplayId: '1',
      displays: [
        { id: 69733248, primary: true },
        { id: 69733249, primary: false },
      ],
      sources: [
        { id: 'screen:69733248:0', display_id: '69733248', name: 'Built-in Retina Display' },
        { id: 'screen:69733249:0', display_id: '69733249', name: 'Studio Display' },
      ],
    });

    expect(match).toEqual(
      expect.objectContaining({
        id: 'screen:69733248:0',
        display_id: '69733248',
      })
    );
  });

  it('preserves exact display id matches before applying Windows fallback mapping', () => {
    const match = matchDesktopCaptureScreenSource({
      platform: 'win32',
      requestedDisplayId: '3371911122',
      displays: [
        { id: 2528732444, primary: true },
        { id: 3371911122, primary: false },
      ],
      sources: [
        { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Display 1' },
        { id: 'screen:3371911122:0', display_id: '3371911122', name: 'Display 2' },
      ],
    });

    expect(match).toEqual(
      expect.objectContaining({
        id: 'screen:3371911122:0',
        display_id: '3371911122',
      })
    );
  });

  it('falls back to macOS screen source order when source display ids are unavailable', () => {
    const match = matchDesktopCaptureScreenSource({
      platform: 'darwin',
      requestedDisplayId: '1',
      displays: [{ id: 69733248, primary: true }],
      sources: [{ id: 'screen:0:0', name: 'Entire Screen' }],
    });

    expect(match).toEqual(
      expect.objectContaining({
        id: 'screen:0:0',
      })
    );
  });

  it('matches nested macOS source display identity objects', () => {
    const match = matchDesktopCaptureScreenSource({
      platform: 'darwin',
      requestedDisplayId: '69733248',
      displays: [{ id: { id: 69733248 } as any, primary: true }],
      sources: [
        {
          id: { id: 'screen:69733248:0' } as any,
          display_id: { id: 69733248 } as any,
          name: 'Built-in Retina Display',
        },
      ],
    });

    expect(match).toEqual(
      expect.objectContaining({
        name: 'Built-in Retina Display',
      })
    );
  });
});
