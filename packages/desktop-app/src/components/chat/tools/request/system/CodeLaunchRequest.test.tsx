import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it } from '@jest/globals';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

import { CodeLaunchRequest } from './index';

const renderRequest = async (element: ReactElement) => {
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

describe('CodeLaunchRequest', () => {
  it('renders project path and task', async () => {
    const { host, cleanup } = await renderRequest(
      <CodeLaunchRequest
        args={{
          action: 'launch',
          provider: 'codex',
          projectPath: '/Users/allen/Projects/aglit-ai',
          task: 'Implement Yahoo stock tool',
        }}
      />
    );

    expect(host.textContent).toContain('Project Path');
    expect(host.textContent).toContain('~/Projects/aglit-ai');
    expect(host.textContent).toContain('Task');
    expect(host.textContent).toContain('Implement Yahoo stock tool');
    expect(host.textContent).not.toContain('codex');

    await cleanup();
  });

  it('supports project_path fallback key', async () => {
    const { host, cleanup } = await renderRequest(
      <CodeLaunchRequest
        args={{
          project_path: '/Users/allen/Projects/aglit-ai',
          task: 'Fix request renderer',
        }}
      />
    );

    expect(host.textContent).toContain('~/Projects/aglit-ai');
    expect(host.textContent).toContain('Fix request renderer');

    await cleanup();
  });

  it('truncates long paths in the visible label', async () => {
    const longPath =
      '/Users/allen/Projects/aglit-ai/some/really/long/path/that/needs/truncation/for/preview';
    const { host, cleanup } = await renderRequest(
      <CodeLaunchRequest
        args={{
          projectPath: longPath,
          task: 'Run tests',
        }}
      />
    );

    const pathNode = host.querySelector('[title="~/Projects/aglit-ai/some/really/long/path/that/needs/truncation/for/preview"]');
    expect(pathNode).not.toBeNull();
    expect(pathNode?.textContent).toContain('...');
    expect(pathNode?.textContent).toContain('/preview');

    await cleanup();
  });
});
