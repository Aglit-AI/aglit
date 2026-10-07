import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import type { ToolPresentationModel } from '../../../../stores/toolPresentationStore';
import { ToolPreviewPresentationProvider } from '../../shared/ToolPreviewPresentation';
import { ToolPreviewBodyProvider, ToolPreviewHeader } from './ToolPreviewHeader';

jest.mock('../../shared/ToolIcon', () => ({ ToolIcon: () => <svg aria-label="File icon" /> }));

it('keeps one canonical identity and reason while retaining artifact details and controls', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const presentation = {
    displayName: 'Files',
    operationLabel: 'View',
    reason: 'Inspect current output',
  } as ToolPresentationModel;
  const render = (detail: string) =>
    root.render(
      <ToolPreviewPresentationProvider presentation={presentation}>
        <ToolPreviewHeader title="Fallback" />
        <ToolPreviewBodyProvider value={true}>
          <ToolPreviewHeader
            title="Different legacy title"
            reason="Duplicate reason"
            detail={detail}
            action={<button>Copy</button>}
          />
        </ToolPreviewBodyProvider>
      </ToolPreviewPresentationProvider>
    );
  try {
    await act(async () => render('file.ts'));
    const header = host.querySelector('[data-tool-preview-header]');
    expect(host.querySelectorAll('[data-tool-preview-header]')).toHaveLength(1);
    expect(header?.textContent).toBe('Files(View)Inspect current output');
    expect(header?.querySelector('svg')).not.toBeNull();
    expect(host.textContent).not.toContain('Different legacy title');
    expect(host.textContent).not.toContain('Duplicate reason');
    expect(host.querySelector('[data-tool-preview-artifact-details]')?.textContent).toBe(
      'file.tsCopy'
    );
    await act(async () => render('updated.ts'));
    expect(host.querySelector('[data-tool-preview-header]')).toBe(header);
    expect(host.querySelector('button')?.textContent).toBe('Copy');
    expect(host.textContent).toContain('updated.ts');
  } finally {
    await act(async () => root.unmount());
  }
});
