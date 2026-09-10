import { renderToStaticMarkup } from 'react-dom/server.node';

import { TimelineToolPreviewProvider } from '../../../tool-previews/TimelineToolPreviewContext';
import { CustomToolResponse } from './CustomToolResponse';

jest.mock('@/stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (select: (state: { developerModeEnabled: boolean }) => unknown) =>
    select({ developerModeEnabled: true }),
}));
jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => null,
  SecureImage: () => null,
}));
jest.mock('../../../../AnchoredDialog', () => ({ AnchoredDialog: () => null }));
jest.mock('../../../shared/AttachmentPill', () => ({ AttachmentPill: () => null }));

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
