/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { FormattedToolRequestAndResponse } from './FormattedToolRequestAndResponse';

jest.mock('../../api/runtime-api', () => ({ runtimeAPI: {} }));
jest.mock('../../utils/debugFlags', () => ({}));
jest.mock('./tools', () => ({}));
jest.mock('./tool-previews', () => ({
  ...jest.requireActual('./tool-previews/browser-previews'),
  getLanguageFromPath: () => 'text',
}));
jest.mock('./shared/ToolExecutionPill', () => ({ isToolExecutionHiddenFromPill: () => false }));
jest.mock('./live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: (props: any) => props.frameSrc
    ? createElement('img', { src: props.frameSrc, 'data-browser-proof': true })
    : props.emptyFallback ?? null,
}));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('./useVisibleFilePreviewExecution', () => ({
  useVisibleFilePreviewExecution: (execution: unknown) => ({ execution, previewRef: null }),
}));

const textContent = (markup: string) => {
  const element = document.createElement('div');
  element.innerHTML = markup;
  return element.textContent;
};

const execution = (result?: unknown, isError = false) => ({
  id: 'browser-without-frame', toolName: 'p1_browser_use', toolId: 'p1_browser_use',
  arguments: { action: 'execute', code: 'console.log(await cua.getState());' },
  result, isError, timestamp: 1,
});

describe('browser execution without a captured image', () => {
  it.each([false, true])('replaces code with captured proof (response=%s)', showResponse => {
    const record = {
      ...execution({ content: [{ type: 'text', text: 'Inspection completed' }] }),
      metadata: { previewKind: 'live_stream', screenshotPath: 'https://example.com/browser-proof.png' },
    };
    const markup = renderToStaticMarkup(createElement(FormattedToolRequestAndResponse, {
      execution: record as any, showResponse, showHeader: false,
    }));
    expect(markup).toContain('data-browser-proof');
    expect(textContent(markup)).not.toContain('cua.getState');
    expect(textContent(markup)).not.toContain('Inspection completed');
  });

  it('shows approval code once without reporting a missing screenshot', () => {
    const markup = renderToStaticMarkup(createElement(FormattedToolRequestAndResponse, {
      execution: execution() as any, showResponse: false, showHeader: false,
      showApprovalFallback: true,
    }));
    expect(textContent(markup)?.match(/cua\.getState/g)).toHaveLength(1);
    expect(textContent(markup)).not.toMatch(/screenshot|Request details/i);
    expect(markup).toContain('max-h-36');
    expect(markup).not.toContain('class="h-36');
  });
  it('shows the code before a response exists', () => {
    const markup = renderToStaticMarkup(createElement(FormattedToolRequestAndResponse, {
      execution: execution() as any, showResponse: false, showHeader: false,
    }));
    expect(textContent(markup)).toContain('cua.getState');
    expect(markup).not.toContain('Waiting to run');
  });
  it('shows the original ownership error when a call fails before capture', () => {
    const error = 'Error: Tab 644971106 is already part of browser session other-session';
    const markup = renderToStaticMarkup(createElement(FormattedToolRequestAndResponse, {
      execution: execution({ content: [{ type: 'text', text: error }], isError: true }, true) as any,
      showHeader: false,
    }));
    expect(textContent(markup)).toContain(error);
    expect(markup).toContain('border-rose-500/40');
  });
  it('retains text output for browser inspection calls that have no image', () => {
    const markup = renderToStaticMarkup(createElement(FormattedToolRequestAndResponse, {
      execution: execution({ content: [{ type: 'text', text: 'Inspection found 3 browser tabs' }] }) as any,
      showHeader: false,
    }));
    expect(textContent(markup)).toContain('Inspection found 3 browser tabs');
  });
});
