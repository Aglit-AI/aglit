import { applyRemoteBackgroundDefaults } from './first-party-tools-provider-service';
import type { ToolExecutionContext } from './tool-provider-types';

describe('applyRemoteBackgroundDefaults', () => {
  const remoteContext: ToolExecutionContext = {
    id: 'tool-1',
    agentId: 'root-agent',
    sessionId: 'session-1',
    isRemoteSession: true,
  };

  it('keeps remote browser navigate in the background by default', () => {
    expect(
      applyRemoteBackgroundDefaults(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
        remoteContext
      )
    ).toMatchObject({
      action: 'navigate',
      url: 'https://example.com',
      openInBackground: true,
    });
  });

  it('keeps remote browser open_tab in the background by default', () => {
    expect(
      applyRemoteBackgroundDefaults(
        'p1_browser',
        { action: 'open_tab', url: 'https://example.com' },
        remoteContext
      )
    ).toMatchObject({
      action: 'open_tab',
      url: 'https://example.com',
      openInBackground: true,
    });
  });

  it('preserves explicit remote browser background preference', () => {
    expect(
      applyRemoteBackgroundDefaults(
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

  it('does not activate a remote desktop app by default', () => {
    expect(
      applyRemoteBackgroundDefaults(
        'p1_desktop',
        { action: 'open', appName: 'Notes' },
        remoteContext
      )
    ).toMatchObject({
      action: 'open',
      appName: 'Notes',
      activateApp: false,
    });
  });

  it('preserves explicit remote desktop non-activation preference', () => {
    expect(
      applyRemoteBackgroundDefaults(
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
      applyRemoteBackgroundDefaults(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
        localContext
      )
    ).toEqual({ action: 'navigate', url: 'https://example.com' });
  });
});
