import { applyRemoteForegroundDefaults } from './first-party-tools-provider-service';
import type { ToolExecutionContext } from './tool-provider-types';

describe('applyRemoteForegroundDefaults', () => {
  const remoteContext: ToolExecutionContext = {
    id: 'tool-1',
    agentId: 'root-agent',
    sessionId: 'session-1',
    isRemoteSession: true,
  };

  it('foregrounds remote browser navigate by default', () => {
    expect(
      applyRemoteForegroundDefaults(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
        remoteContext
      )
    ).toMatchObject({
      action: 'navigate',
      url: 'https://example.com',
      openInBackground: false,
    });
  });

  it('foregrounds remote browser open_tab by default', () => {
    expect(
      applyRemoteForegroundDefaults(
        'p1_browser',
        { action: 'open_tab', url: 'https://example.com' },
        remoteContext
      )
    ).toMatchObject({
      action: 'open_tab',
      url: 'https://example.com',
      openInBackground: false,
    });
  });

  it('preserves explicit remote browser background preference', () => {
    expect(
      applyRemoteForegroundDefaults(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com', background: true },
        remoteContext
      )
    ).toEqual({
      action: 'navigate',
      url: 'https://example.com',
      background: true,
    });
  });

  it('activates remote desktop app open by default', () => {
    expect(
      applyRemoteForegroundDefaults(
        'p1_desktop',
        { action: 'open', appName: 'Notes' },
        remoteContext
      )
    ).toMatchObject({
      action: 'open',
      appName: 'Notes',
      activateApp: true,
    });
  });

  it('preserves explicit remote desktop non-activation preference', () => {
    expect(
      applyRemoteForegroundDefaults(
        'p1_desktop',
        { action: 'open', appName: 'Notes', activateApp: false },
        remoteContext
      )
    ).toEqual({
      action: 'open',
      appName: 'Notes',
      activateApp: false,
    });
  });

  it('does not alter local browser launches', () => {
    const localContext: ToolExecutionContext = {
      ...remoteContext,
      isRemoteSession: false,
    };
    expect(
      applyRemoteForegroundDefaults(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
        localContext
      )
    ).toEqual({ action: 'navigate', url: 'https://example.com' });
  });
});
