import fs from 'node:fs';
import path from 'node:path';

const formattedPreviewSource = fs.readFileSync(
  path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'),
  'utf8'
);
const browserPreviewSource = fs.readFileSync(
  path.resolve(__dirname, './tool-previews/browser-previews.tsx'),
  'utf8'
);
const downloadFileSchemaSource = fs.readFileSync(
  path.resolve(__dirname, '../../../../types/schema/tool-schemas/browser/download_file.yaml'),
  'utf8'
);

describe('p1_browser download_file timeline preview', () => {
  it('uses backend presentation metadata and the captured frame', () => {
    expect(downloadFileSchemaSource).toContain('actionLabel: Download File');
    expect(downloadFileSchemaSource).toContain('resolvedToolId: p1_browser');
    expect(formattedPreviewSource).toContain('previewMeta?.actionLabel');
    expect(formattedPreviewSource).toContain('execution.presentation?.actionLabel');
    expect(formattedPreviewSource).toContain('previewMeta?.appIcon');
    expect(formattedPreviewSource).toContain('execution.presentation?.appIcon');
    expect(formattedPreviewSource).toContain(
      'icon={downloadIcon ? <ToolIcon src={downloadIcon} /> : null}'
    );
    expect(formattedPreviewSource).toContain('resolveSessionAssetSrc([previewFrame.path])');
  });

  it('keeps request and completed states on the same preview renderer', () => {
    expect(formattedPreviewSource).toContain("case 'download_file':");
    expect(formattedPreviewSource).toContain('return renderBrowserDownloadPreview();');
    expect(formattedPreviewSource).toContain('<BrowserDownloadPreview');
  });

  it('keeps the request visible when the completed response is added', () => {
    expect(formattedPreviewSource).toContain('showRequest?: boolean');
    expect(formattedPreviewSource).toContain('hasResponseData');
    expect(formattedPreviewSource).toContain('data-tool-preview-request');
    expect(formattedPreviewSource).toContain('data-tool-preview-response');
    expect(formattedPreviewSource).not.toContain('data-tool-preview-stack');
    expect(formattedPreviewSource).toMatch(
      /data-tool-preview-request[\s\S]*?hasResponseData \? \([\s\S]*?data-tool-preview-response/
    );
    expect(formattedPreviewSource).toContain(
      'props.execution.result != null || props.execution.isError === true'
    );
  });

  it('uses the standardized preview surface without legacy black or blue icon framing', () => {
    expect(browserPreviewSource).toContain(
      "title={title || t('toolPreviews.browser.downloadFile')}"
    );
    expect(browserPreviewSource).toContain('icon={icon}');
    expect(browserPreviewSource).toContain(
      'className="space-y-3 rounded-lg border border-border bg-background/60 px-4 py-3"'
    );
    expect(browserPreviewSource).not.toContain('border-blue-500 bg-black');
  });
});
