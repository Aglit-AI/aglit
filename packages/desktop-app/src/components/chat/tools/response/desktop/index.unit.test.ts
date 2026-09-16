import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { DesktopListOpenApplicationsResponse, DesktopWindowResponse } from './index';

jest.mock('../../../../shared/ExpandableSecureMedia', () => ({
  openExpandableMediaDialog: jest.fn(),
}));

describe('desktop recording responses', () => {
  it('renders persisted stop_recording metadata as a recording result', () => {
    const markup = renderToStaticMarkup(
      createElement(DesktopWindowResponse, {
        args: { action: 'stop_recording' },
        _meta: {
          action: 'stop_recording',
          recordingPath: '/session-assets/agent/session/desktop/recording.mov',
          thumbnailPath: '/session-assets/agent/session/desktop/recording-thumbnail.png',
          durationMs: 8_000,
          data: { duration: 8, display: 1 },
        },
      })
    );

    expect(markup).toContain('Recording saved');
    expect(markup).toContain('8s');
    expect(markup).toContain('Display 1');
    expect(markup).toContain('Open recording');
    expect(markup).not.toContain('No open apps reported.');
  });

  it('preserves the legitimate empty application-list state', () => {
    const markup = renderToStaticMarkup(
      createElement(DesktopListOpenApplicationsResponse, {
        args: { action: 'list_apps' },
        result: { apps: [] },
      })
    );

    expect(markup).toContain('Opened apps · 0');
    expect(markup).toContain('No open apps reported.');
  });
});
