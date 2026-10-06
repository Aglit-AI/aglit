import { renderToStaticMarkup } from 'react-dom/server.node';

import { FileSearchRequest } from '../tools/request/file';
import { BrowserViewLogsResponse } from '../tools/response/browser';
import { BrowserActionPreview } from './BrowserActionPreview';

jest.mock('./screenshot-preview', () => ({
  ScreenshotPreview: ({ children, title }: any) => (
    <div>
      <span>{title}</span>
      {children}
    </div>
  ),
}));
jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => null,
}));
jest.mock('../shared/FilePreviewSurface', () => ({ FilePreviewSurface: () => null }));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, args?: { count: number }) => (args ? key + ' ' + args.count : key),
  }),
}));
jest.mock('../tools/components/ToolPreviewHeader', () => ({
  ToolPreviewHeader: ({ title }: any) => <div>{title}</div>,
}));

describe('browser and file search request previews', () => {
  it('shows a modern browser action and target without a screenshot', () => {
    const html = renderToStaticMarkup(
      <BrowserActionPreview
        args={{
          action: 'get_state',
          tabId: 'mike-tab',
          x_aglit_ai_tool_reason: 'Inspecting Mike group',
        }}
      />
    );
    expect(html).toContain('Action: get state');
    expect(html).toContain('mike-tab');
  });
  it('renders direct MCP result text and errors instead of an empty response', () => {
    const html = renderToStaticMarkup(
      <BrowserActionPreview
        args={{ action: 'get_state' }}
        showResponse
        result={{ structuredContent: { success: false, error: 'Tab unavailable' } }}
      />
    );
    expect(html).toContain('Browser action failed');
    expect(html).toContain('Tab unavailable');
    expect(html).not.toContain('Completed');
    const text = renderToStaticMarkup(
      <BrowserActionPreview
        args={{ action: 'get_state' }}
        showResponse
        result={{ content: [{ type: 'text', text: 'Mike group: 3 members' }] }}
      />
    );
    expect(text).toContain('Mike group: 3 members');
  });
  it('states when a browser action returned no details', () => {
    expect(
      renderToStaticMarkup(
        <BrowserActionPreview args={{ action: 'get_state' }} showResponse result={{}} />
      )
    ).toContain('No additional details returned.');
  });
  it('preserves the search reason, full pattern, and folder', () => {
    const pattern = 'credentialConsumption|credential.consumption|credential_consumption';
    const folder = '/Users/admin/Projects/aglit-ai/packages';
    const html = renderToStaticMarkup(
      <FileSearchRequest
        args={{
          action: 'search_content',
          pattern,
          path: folder,
          glob: '*.ts',
          x_aglit_ai_tool_reason: 'Find credential handling',
        }}
      />
    );
    expect(html).toContain('Find credential handling');
    expect(html).toContain(pattern);
    expect(html).toContain(folder);
    expect(html).toContain('*.ts');
    expect(html).not.toContain('truncate');
  });
  it('handles path search and omitted folder without inventing a path', () => {
    const html = renderToStaticMarkup(
      <FileSearchRequest args={{ action: 'search_paths', file_pattern: '*preview*' }} />
    );
    expect(html).toContain('*preview*');
    expect(html).toContain('the current folder');
  });
  it('reads browser logs from the direct structured result', () => {
    const html = renderToStaticMarkup(
      <BrowserViewLogsResponse
        args={{ action: 'view_logs' }}
        result={{
          structuredContent: {
            success: true,
            logs: [{ level: 'warn', text: 'Group request timed out' }],
          },
        }}
      />
    );
    expect(html).toContain('Group request timed out');
  });
});
