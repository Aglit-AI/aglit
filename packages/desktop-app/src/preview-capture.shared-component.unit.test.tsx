jest.mock('react-router-dom', () => ({
  MemoryRouter: ({ children }: any) => children,
}));
jest.mock('./components/chat/FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: ({ execution, showResponse }: any) => (
    <section data-canonical-preview>
      <h2>{execution.metadata?.displayName}</h2>
      <p>{showResponse ? execution.result?.message : execution.arguments?.text}</p>
      {execution.metadata?.latestFrame ? (
        <img src={execution.metadata.latestFrame.path} alt="Canonical frame" />
      ) : null}
    </section>
  ),
  hasMeaningfulFormattedRequest: () => true,
}));
jest.mock('./components/chat/ApprovalRequestFallback', () => ({
  ApprovalRequestFallback: () => null,
}));
jest.mock('./components/chat/tool-previews/TimelineToolPreviewContext', () => ({
  TimelineToolPreviewProvider: ({ children }: any) => children,
}));
jest.mock('./i18n', () => ({}));

describe('shared component notification capture', () => {
  beforeAll(() => {
    document.body.innerHTML = '<div id="root"></div>';
    require('./preview-capture');
  });

  it.each(['p1_todo', 'p1_file', 'p1_terminal', 'custom_web_gmail'])(
    'renders only the canonical %s component without duplicate headers or summaries',
    toolName => {
      (window as any).__aglitRenderToolPreview({
        phase: 'response',
        execution: {
          toolName,
          arguments: {},
          result: { message: 'Reviewed outcome' },
          metadata: { displayName: 'Audited tool' },
        },
      });
      const preview = document.getElementById('tool-preview-capture')!;
      expect(preview.children).toHaveLength(1);
      expect(preview.firstElementChild?.hasAttribute('data-canonical-preview')).toBe(true);
      expect(preview.querySelectorAll('h2')).toHaveLength(1);
      expect(preview.textContent?.match(/Reviewed outcome/g)).toHaveLength(1);
    }
  );

  it('lets the canonical preview render its scoped frame and request together', () => {
    const execution = {
      toolName: 'p1_browser',
      arguments: { action: 'type_text', text: 'Reviewed input' },
      metadata: { displayName: 'Browser' },
    };
    const sourceImage = 'data:image/png;base64,c2NvcGVk';
    (window as any).__aglitRenderToolPreview({
      execution,
      phase: 'request',
      sourceImage,
    });
    const preview = document.getElementById('tool-preview-capture')!;
    expect(preview.querySelectorAll('img')).toHaveLength(1);
    expect(preview.querySelector('[data-canonical-preview] img')?.getAttribute('src')).toBe(
      sourceImage
    );
    expect(preview.textContent).toContain('Reviewed input');
    expect(execution.metadata).toEqual({ displayName: 'Browser' });
  });

  it.each(['metadata', 'structuredContent', 'persisted JSON'])(
    'captures structured terminal output from %s without transport identifiers',
    source => {
      const wrapper = '**Input Sent to Terminal**\nSession: private-session';
      const structuredContent = { output: '> pnpm test\nPASS regression\n> shell prompt' };
      const envelope = { content: [{ type: 'text', text: wrapper }], structuredContent };
      (window as any).__aglitRenderToolPreview({
        phase: 'response',
        execution: {
          toolName: 'p1_terminal',
          arguments: { action: 'type', text: 'pnpm test' },
          result: source === 'metadata' ? wrapper : source === 'persisted JSON' ? JSON.stringify(envelope) : envelope,
          metadata: source === 'metadata' ? { result: structuredContent } : {},
        },
      });
      expect(document.getElementById('tool-preview-capture')!.getAttribute('data-audited-response'))
        .toBe('PASS regression\n> shell prompt');
    }
  );

  it('never uses a terminal transport receipt when structured output is absent', () => {
    (window as any).__aglitRenderToolPreview({
      phase: 'response',
      execution: {
        toolName: 'p1_terminal',
        arguments: { action: 'view' },
        result: '**Input Sent to Terminal**\nSession: private-session',
        metadata: {},
      },
    });
    expect(document.getElementById('tool-preview-capture')!.getAttribute('data-audited-response')).toBe('');
  });
});
