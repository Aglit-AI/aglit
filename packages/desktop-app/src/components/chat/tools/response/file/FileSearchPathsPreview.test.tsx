import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import type { ReactElement } from 'react';

import { FileSearchRequest } from '../../request/file';
import { FileSearchResponse } from './index';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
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
    'tools/response/file/FileSearchPathsPreview.test.tsx\n' +
    'tools/response/system/AddTodosResponse.test.tsx',
};

const expectedSearchPathsIcon =
  process.platform === 'win32'
    ? '/icons/file-explorer-windows.svg'
    : '/icons/finder-app-macos.png';
const expectedSearchPathsLabel = process.platform === 'win32' ? 'File Explorer' : 'Finder';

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
    const { host, cleanup } = await renderPreview(<FileSearchRequest args={sampleSearchPathsRequestArgs} />);

    expect(host.textContent).toContain('Search Files');
    expect(host.textContent).toContain(expectedSearchPathsLabel);
    expect(host.textContent).toContain(sampleSearchPathsRequestArgs.file_pattern);
    expect(host.querySelector(`img[src="${expectedSearchPathsIcon}"]`)).not.toBeNull();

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
    expect(host.textContent).toContain('FileSearchPathsPreview.test.tsx');
    expect(host.querySelector(`img[src="${expectedSearchPathsIcon}"]`)).not.toBeNull();

    await cleanup();
  });
});
