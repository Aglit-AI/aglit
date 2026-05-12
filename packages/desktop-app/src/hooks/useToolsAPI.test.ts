import { shouldUseRootAgentForRemoteUiBootstrap } from './useToolsApiRemoteBootstrap';

describe('shouldUseRootAgentForRemoteUiBootstrap', () => {
  it('routes remote UI orchestration tools through root-agent', () => {
    expect(shouldUseRootAgentForRemoteUiBootstrap('p1_task')).toBe(false);
    expect(shouldUseRootAgentForRemoteUiBootstrap('p1_photos')).toBe(true);
  });

  it('does not reroute agent-scoped or unrelated tools', () => {
    expect(shouldUseRootAgentForRemoteUiBootstrap('p1_chat')).toBe(false);
    expect(shouldUseRootAgentForRemoteUiBootstrap('p1_browser')).toBe(false);
    expect(shouldUseRootAgentForRemoteUiBootstrap('p1_desktop')).toBe(false);
  });
});
