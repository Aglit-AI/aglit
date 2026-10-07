jest.mock('react-router-dom', () => ({ MemoryRouter: ({ children }: any) => children }));
jest.mock('./components/chat/FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: () => <div>Canonical terminal preview</div>,
  hasMeaningfulFormattedRequest: () => true,
}));
jest.mock('./components/chat/ApprovalRequestFallback', () => ({
  ApprovalRequestFallback: () => null,
}));
jest.mock('./components/chat/shared/ToolPreviewPresentation', () => ({
  ToolPreviewPresentationProvider: ({ children }: any) => children,
}));
jest.mock('./components/chat/tool-previews/TimelineToolPreviewContext', () => ({
  TimelineToolPreviewProvider: ({ children }: any) => children,
}));
jest.mock('./components/chat/tools/components/ToolPreviewHeader', () => ({
  ToolPreviewHeader: () => <div>Terminal</div>,
}));
jest.mock('./stores/toolPresentationStore', () => ({
  useToolPresentationStore: { getState: () => ({ resolvePresentation: () => ({}) }) },
}));
jest.mock('./i18n', () => ({}));

describe('notification capture response boundary', () => {
  beforeAll(() => {
    document.body.innerHTML = '<div id="root"></div>';
    require('./preview-capture');
  });

  it.each(['metadata', 'structuredContent', 'persisted JSON'])(
    'keeps %s terminal output and excludes raw transport summaries',
    source => {
      const output = '> pnpm test\nPASS focused regression\n> original shell prompt';
      const structuredContent = { output };
      const wrapper = '**Input Sent to Terminal**\nSession: private-session';
      const envelope = { content: [{ type: 'text', text: wrapper }], structuredContent };
      (window as any).__aglitRenderToolPreview({
        phase: 'response',
        execution: {
          id: 'source-execution',
          toolName: 'p1_terminal',
          arguments: { action: 'type', text: 'pnpm test' },
          result:
            source === 'metadata'
              ? wrapper
              : source === 'persisted JSON'
                ? JSON.stringify(envelope)
                : envelope,
          metadata: source === 'metadata' ? { result: structuredContent } : {},
        },
      });
      const preview = document.getElementById('tool-preview-capture')!;
      expect(preview.textContent).toContain('Canonical terminal preview');
      expect(preview.textContent).not.toContain('Input Sent to Terminal');
      expect(preview.textContent).not.toContain('private-session');
      expect(preview.getAttribute('data-audited-response')).toBe(
        'PASS focused regression\n> original shell prompt'
      );
    }
  );
  it('does not substitute a transport receipt when terminal output is unavailable', () => {
    (window as any).__aglitRenderToolPreview({
      phase: 'response',
      execution: {
        id: 'source-execution',
        toolName: 'p1_terminal',
        arguments: { action: 'type', text: 'pnpm test' },
        result: '**Input Sent to Terminal**\nSession: private-session',
        metadata: {},
      },
    });
    const preview = document.getElementById('tool-preview-capture')!;
    expect(preview.textContent).not.toContain('Input Sent to Terminal');
    expect(preview.textContent).not.toContain('private-session');
    expect(preview.getAttribute('data-audited-response')).toBe('');
  });
  it('preserves audited business summaries for tools with presentation-only metadata', () => {
    (window as any).__aglitRenderToolPreview({
      phase: 'response',
      execution: {
        id: 'source-execution',
        toolName: 'p1_employee',
        arguments: { action: 'get_run' },
        result: { message: 'Actual task result' },
        metadata: { result: 'Presentation receipt' },
      },
    });
    const preview = document.getElementById('tool-preview-capture')!;
    expect(preview.textContent).not.toContain('Presentation receipt');
    expect(preview.getAttribute('data-audited-response')).toBe('Actual task result');
  });
});
