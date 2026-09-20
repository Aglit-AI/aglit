import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { ListToolsResponse } from './index';

jest.mock('./CustomToolResponse', () => ({ CustomToolResponse: () => null }));
jest.mock('@xterm/xterm', () => ({ Terminal: jest.fn() }));
jest.mock('../../../shared/executeToolsModel', () => ({
  buildExecuteToolsChildren: () => [],
}));
jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: Array<string | null | undefined>) => paths.find(Boolean) ?? null,
}));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, values?: Record<string, number>) => {
      if (key === 'toolResponse.toolsFound') return `Found ${values?.count ?? 0} tools`;
      if (key === 'toolResponse.listFailed') return 'Could not list tools';
      return key;
    },
  }),
}));

describe('ListToolsResponse', () => {
  it('renders schemas as a compact horizontal tool rail instead of JSON', () => {
    const markup = renderToStaticMarkup(
      <ListToolsResponse
        args={{ action: 'list_tools' }}
        result={{
          tools: [
            {
              name: 'p1_browser',
              displayName: 'Browser',
              description: 'Automate browser sessions.',
              categories: ['Core'],
              inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
            },
            {
              name: 'p1_passwords',
              displayName: 'Passwords',
              description: 'Find a configured credential.',
              categories: ['Security'],
              inputSchema: { type: 'object' },
            },
          ],
          total: 28,
        }}
      />
    );

    expect(markup).toContain('28');
    expect(markup).toContain('Browser');
    expect(markup).toContain('Passwords');
    expect(markup).toContain('overflow-x-auto');
    expect(markup).not.toContain('inputSchema');
    expect(markup).not.toContain('properties');
  });
});
