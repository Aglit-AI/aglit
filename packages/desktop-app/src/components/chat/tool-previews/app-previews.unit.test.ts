import { describe, expect, it, jest } from '@jest/globals';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { AppViewPreview } from './app-previews';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, values?: { name?: string }) =>
      key === 'toolPreviews.app.viewAppWithName' ? `View ${values?.name}` : key,
  }),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  SecureImage: ({ src, alt }: { src: string; alt: string }) => createElement('img', { src, alt }),
}));

jest.mock('../live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: () => null,
}));

describe('AppViewPreview', () => {
  it('uses the screenshot without rendering app or window metadata rows', () => {
    const Preview = AppViewPreview as ComponentType<Record<string, unknown>>;
    const markup = renderToStaticMarkup(
      createElement(Preview, {
        appId: 'com.apple.Notes',
        appName: 'Notes',
        screenshotUrl: '/session-assets/notes.png',
        windowTitle: 'Project Notes',
      })
    );

    expect(markup).toContain('View Notes');
    expect(markup).toContain('/session-assets/notes.png');
    expect(markup).not.toContain('com.apple.Notes');
    expect(markup).not.toContain('Project Notes');
  });
});
