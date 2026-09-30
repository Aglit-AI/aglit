import { PathManager } from '../../utils/path-manager';
import { resolveInstalledProxyHarnessProviders } from './proxy-harness-availability';

describe('installed proxy harness availability', () => {
  afterEach(() => jest.restoreAllMocks());

  it('excludes a missing CLI while retaining the installed provider', () => {
    jest.spyOn(PathManager, 'getCodexCliPath').mockReturnValue('/bundled/codex.js');
    jest.spyOn(PathManager, 'getGrokCliPath').mockImplementation(() => {
      throw new Error('not installed');
    });
    expect([...resolveInstalledProxyHarnessProviders()]).toEqual(['codex']);
  });

  it('uses both canonical native CLI resolvers without requiring login', () => {
    jest.spyOn(PathManager, 'getCodexCliPath').mockReturnValue('/bundled/codex.js');
    jest.spyOn(PathManager, 'getGrokCliPath').mockReturnValue('/installed/grok');
    expect([...resolveInstalledProxyHarnessProviders()]).toEqual(['codex', 'grok']);
  });
});
