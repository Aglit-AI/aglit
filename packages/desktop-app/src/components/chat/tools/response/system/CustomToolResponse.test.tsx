import { renderToStaticMarkup } from 'react-dom/server.node';

import { TimelineToolPreviewProvider } from '../../../tool-previews/TimelineToolPreviewContext';
import { CustomToolResponse } from './CustomToolResponse';

jest.mock('@/stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (select: (state: { developerModeEnabled: boolean }) => unknown) =>
    select({ developerModeEnabled: true }),
}));
jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: ([url]: string[]) =>
    url.startsWith('session://') ? 'https://device.example/session/report.xlsx' : null,
  SecureImage: () => null,
}));
jest.mock('../../../../AnchoredDialog', () => ({ AnchoredDialog: () => null }));
jest.mock('../../../shared/AttachmentPill', () => ({
  AttachmentPill: ({ name }: { name: string }) => <button>{name}</button>,
}));

describe('custom tool timeline results', () => {
  it('shows the readable outcome without duplicating internal JSON, even in developer mode', () => {
    const markup = renderToStaticMarkup(
      <TimelineToolPreviewProvider>
        <CustomToolResponse
          args={{ action: 'invoke' }}
          result={{
            action: 'invoke',
            success: true,
            result: {
              message: 'Saved the report.',
              toolExecutionId: 'internal-id',
              sessionId: 'routing-id',
            },
          }}
        />
      </TimelineToolPreviewProvider>
    );
    expect(markup).toContain('Saved the report.');
    expect(markup).not.toContain('internal-id');
    expect(markup).not.toContain('routing-id');
    expect(markup.match(/Saved the report\./g)).toHaveLength(1);
  });
});

describe('custom tool web link previews', () => {
  it('opens legacy URL assets directly with a useful destination label', () => {
    const markup = renderToStaticMarkup(
      <CustomToolResponse
        args={{ action: 'invoke' }}
        result={{
          action: 'invoke',
          success: true,
          result: {
            preview: {
              asset: { url: 'https://docs.google.com/spreadsheets/d/example/edit', label: 'URL' },
            },
          },
        }}
      />
    );
    expect(markup).toContain('href="https://docs.google.com/spreadsheets/d/example/edit"');
    expect(markup).toContain('Open Google Sheet');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).not.toContain('>URL<');
    expect(markup).not.toContain('Close attachment preview');
  });
});

it('keeps session attachments as preview buttons even when resolved through HTTPS', () => {
  const markup = renderToStaticMarkup(
    <CustomToolResponse
      args={{ action: 'invoke' }}
      result={{
        action: 'invoke',
        success: true,
        result: { preview: { asset: { url: 'session://report.xlsx', label: 'Report' } } },
      }}
    />
  );
  expect(markup).toContain('<button>Report</button>');
  expect(markup).not.toContain('href="https://device.example/session/report.xlsx"');
});
