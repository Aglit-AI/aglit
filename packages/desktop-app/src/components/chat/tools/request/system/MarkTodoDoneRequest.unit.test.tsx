import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { MarkTodoDoneRequest } from './MarkTodoDoneRequest';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: Array<string | null | undefined>) => paths.find(Boolean) ?? null,
  SecureImage: ({ alt, className, src }: Record<string, string>) => (
    <img alt={alt} className={className} src={src} />
  ),
}));

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

const renderRequest = (element: ReactElement) => renderToStaticMarkup(element);

describe('MarkTodoDoneRequest', () => {
  it('renders image proof as the primary request preview', () => {
    const markup = renderRequest(
      <MarkTodoDoneRequest
        args={{
          todoId: 'todo-1',
          toolExecutionId: 'exec-proof-1',
          proof: {
            imageAssetUri: '/session-assets/sessions/test/proof.png',
            caption: 'Finished result',
          },
        }}
      />
    );

    expect(markup).toContain('src="/session-assets/sessions/test/proof.png"');
    expect(markup).toContain('alt="chat.markTodoDone"');
    expect(markup).not.toContain('todo-1');
    expect(markup).not.toContain('toolRequest.labels.todoId');
    expect(markup).not.toContain('exec-proof-1');
    expect(markup).not.toContain('Finished result');
    expect(markup).not.toContain('emerald');
  });

  it('uses assetUri image proof without showing todo or proof IDs', () => {
    const markup = renderRequest(
      <MarkTodoDoneRequest
        args={{
          todoId: 'todo-1',
          toolExecutionId: 'exec-proof-2',
          proof: {
            assetUri: '/session-assets/agent/session/proof.webp',
          },
        }}
      />
    );

    expect(markup).toContain('src="/session-assets/agent/session/proof.webp"');
    expect(markup).not.toContain('todo-1');
    expect(markup).not.toContain('toolRequest.labels.todoId');
    expect(markup).not.toContain('exec-proof-2');
  });

  it('uses neutral metadata when image proof is unavailable', () => {
    const markup = renderRequest(
      <MarkTodoDoneRequest
        args={{
          todoId: 'todo-1',
          toolExecutionId: 'exec-proof-3',
          proof: { caption: 'Finished result' },
        }}
      />
    );

    expect(markup).not.toContain('todo-1');
    expect(markup).not.toContain('toolRequest.labels.todoId');
    expect(markup).not.toContain('exec-proof-3');
    expect(markup).toContain('Finished result');
    expect(markup).toContain('border-neutral-200');
    expect(markup).toContain('bg-neutral-50');
    expect(markup).not.toContain('bg-slate-900/60');
    expect(markup).not.toContain('bg-emerald-50');
  });

  it('renders cancellation types as human-readable text', () => {
    const markup = renderRequest(
      <MarkTodoDoneRequest
        args={{
          cancelledType: 'no_longer_needed',
          cancelledReason: 'The follow-up narrowed the request.',
        }}
      />
    );

    expect(markup).toContain('No longer needed');
    expect(markup).not.toContain('no_longer_needed');
    expect(markup).not.toContain('<code');
  });

  it('always renders a meaningful completion summary instead of an empty preview', () => {
    const markup = renderRequest(
      <MarkTodoDoneRequest
        args={{
          todoId: 'todo-1',
          x_aglit_ai_tool_reason: 'Complete policy review',
        }}
      />
    );

    expect(markup).toContain('data-testid="todo-completion-request-summary"');
    expect(markup).toContain('Complete policy review');
    expect(markup).not.toContain('todo-1');
  });

  it('renders a useful default when persisted executions have no descriptive metadata', () => {
    const markup = renderRequest(<MarkTodoDoneRequest args={{ todoId: 'todo-1' }} />);

    expect(markup).toContain('This todo will be marked complete.');
    expect(markup).not.toContain('todo-1');
  });
});
