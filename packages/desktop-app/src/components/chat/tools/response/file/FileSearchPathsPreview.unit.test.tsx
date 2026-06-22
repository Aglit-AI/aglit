import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { FileSearchRequest } from '../../request/file';
import { FileSearchResponse } from './index';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => null,
}));

jest.mock('./Model3DPreview', () => ({
  Model3DPreview: () => null,
}));

const sampleSearchPathsRequestArgs = {
  action: 'search_paths',
  file_pattern: '*.test.ts',
  path: '/Users/allen/Projects/aglit-ai/packages/desktop-app/src/components/chat',
  max_results: 5,
  hidden: false,
  x_aglit_ai_tool_reason: 'Find chat test files in the desktop UI.',
};

const sampleSearchPathsResponseResult = {
  success: true,
  searchMode: 'file',
  searchPath: '/Users/allen/Projects/aglit-ai/packages/desktop-app/src/components/chat',
  matchCount: 2,
  matches:
    'tools/response/file/FileSearchPathsPreview.unit.test.tsx\n' +
    'tools/response/system/AddTodosResponse.test.tsx',
};

const sampleSessionSearchArgs = {
  action: 'search',
  path: '/Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/session-123/tool-use/files',
};

const sampleSessionSearchResponse = {
  success: true,
  searchMode: 'content',
  searchPath:
    '/Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/session-123/tool-use/files',
  matchCount: 1,
  matches:
    '/Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/session-123/tool-use/files/notes.txt:1:hello',
};

const expectedSearchPathsIcon =
  process.platform === 'win32' ? '/icons/file-explorer-windows.svg' : '/icons/finder-app-macos.png';

const renderPreview = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('FileSearchPathsPreview', () => {
  it('renders a sample search_paths request with the Finder icon', async () => {
    const { host, cleanup } = await renderPreview(
      <FileSearchRequest args={sampleSearchPathsRequestArgs} />
    );

    expect(host.textContent).toContain(sampleSearchPathsRequestArgs.file_pattern);

    await cleanup();
  });

  it('renders a sample search_paths response with the Finder icon and matches', async () => {
    const { host, cleanup } = await renderPreview(
      <FileSearchResponse
        args={sampleSearchPathsRequestArgs}
        result={sampleSearchPathsResponseResult}
        isError={false}
      />
    );

    expect(host.textContent).toContain('Search Results');
    expect(host.textContent).toContain('file');
    expect(host.textContent).toContain('FileSearchPathsPreview.unit.test.tsx');
    expect(host.querySelector(`img[src="${expectedSearchPathsIcon}"]`)).not.toBeNull();
    expect(host.querySelector('[data-testid="file-search-response-card"]')?.className).toContain(
      'bg-white/55'
    );
    expect(host.querySelector('[data-testid="file-search-response-card"]')?.className).not.toContain(
      'bg-slate-900'
    );

    await cleanup();
  });

  it('redacts session paths in search request text', async () => {
    const { host, cleanup } = await renderPreview(
      <FileSearchRequest args={sampleSessionSearchArgs} />
    );

    expect(host.textContent).toContain('[session]/tool-use/files');
    expect(host.textContent).not.toContain('/agents/root-agent/sessions/session-123');

    await cleanup();
  });

  it('redacts session paths in search response metadata and matches', async () => {
    const { host, cleanup } = await renderPreview(
      <FileSearchResponse args={sampleSessionSearchArgs} result={sampleSessionSearchResponse} />
    );

    expect(host.textContent).toContain('[session]/tool-use/files');
    expect(host.textContent).toContain('[session]/tool-use/files/notes.txt:1:hello');
    expect(host.textContent).not.toContain('/agents/root-agent/sessions/session-123');

    await cleanup();
  });
});
