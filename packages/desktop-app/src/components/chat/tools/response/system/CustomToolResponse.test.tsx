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

it('keeps the Sheets outcome and document link alongside its screenshot', () => {
  const markup = renderToStaticMarkup(
    <CustomToolResponse
      args={{ action: 'invoke' }}
      result={{
        action: 'invoke',
        success: true,
        result: {
          message: 'Created sheet: Budget',
          previewPayload: {
            text: 'Created sheet: Budget',
            fields: [
              {
                name: 'url',
                type: 'link',
                label: 'Open Budget',
                value: 'https://docs.google.com/spreadsheets/d/budget/edit',
              },
            ],
            asset: { url: '/proof.png', label: 'Sheet preview' },
          },
        },
      }}
    />
  );
  expect(markup).toContain('Open Budget');
  expect(markup).toContain('Google Sheet');
  expect(markup).toContain('https://docs.google.com/spreadsheets/d/budget/edit');
  expect(markup.match(/Created sheet: Budget/g)).toHaveLength(1);
  expect(markup).toContain('<button');
});

it('rejects unsafe link fields and labels Google document assets clearly', () => {
  const markup = renderToStaticMarkup(
    <CustomToolResponse
      args={{ action: 'invoke' }}
      result={{
        action: 'invoke',
        success: true,
        result: {
          preview: {
            fields: [{ name: 'url', type: 'link', value: 'javascript:alert(1)' }],
            attachments: [
              { url: 'https://docs.google.com/document/d/doc/edit', label: 'URL' },
              { url: 'https://docs.google.com/presentation/d/slides/edit', label: 'URL' },
            ],
          },
        },
      }}
    />
  );
  expect(markup).not.toContain('href="javascript:');
  expect(markup).toContain('Open Google Doc');
  expect(markup).toContain('Open Google Slides');
});

it('does not repeat a structured outcome without screenshots', () => {
  const markup = renderToStaticMarkup(
    <TimelineToolPreviewProvider>
      <CustomToolResponse
        args={{ action: 'invoke' }}
        result={{
          action: 'invoke',
          success: true,
          result: { message: 'Updated document.', preview: { text: 'Updated document.' } },
        }}
      />
    </TimelineToolPreviewProvider>
  );
  expect(markup.match(/Updated document\./g)).toHaveLength(1);
});

it('renders legacy Docs browser proof as a titled document card', () => {
  const markup = renderToStaticMarkup(
    <CustomToolResponse
      args={{ action: 'view-doc' }}
      result={{
        action: 'view-doc',
        success: true,
        title: 'Quarterly plan',
        url: 'https://docs.google.com/document/d/plan/edit',
        screenshotPath: '/proof.png',
      }}
    />
  );
  expect(markup).toContain('Quarterly plan');
  expect(markup).toContain('Google Doc');
  expect(markup).toContain('href="https://docs.google.com/document/d/plan/edit"');
});
