/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { ToolTitle, formatToolPresentationCaption } from './ToolTitle';
import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';

const nativeQuestion = (reason?: string) => resolveToolPresentationModel({ execution: {
  id: 'question', toolName: 'request_user_input', toolId: 'request_user_input',
  presentation: { resolvedToolId: 'request_user_input', displayName: 'Your input', actionLabel: null, appIcon: null, appId: null },
  arguments: { questions: [{ question: 'Enter the sign-in code', header: 'Code' }] },
  result: null, isError: false, timestamp: '', filePath: '',
  metadata: reason ? { toolReason: reason } : {},
} as any });

describe('native tool captions', () => {
  it('shows what the native input request asked', () => {
    const presentation = nativeQuestion();
    expect(presentation.reason).toBeNull();
    expect(presentation.actionTitle).toBe('Enter the sign-in code');
    const markup = renderToStaticMarkup(createElement(ToolTitle, { presentation }));
    expect(markup).toContain('Enter the sign-in code');
    expect(markup).not.toContain('unavailable');
  });
  it('preserves the original audited reason when present', () => {
    const presentation = nativeQuestion('Finish Dev sign-in');
    expect(presentation.reason).toBe('Finish Dev sign-in');
    expect(formatToolPresentationCaption(presentation)).toBe('Enter the sign-in code');
  });
  it('keeps sparse presentation records readable', () => {
    expect(formatToolPresentationCaption({ displayName: 'Your input' })).toBe('Your input');
  });
});
