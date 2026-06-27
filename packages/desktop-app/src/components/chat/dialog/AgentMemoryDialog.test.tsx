import { describe, expect, it, jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react';

import { AgentMemoryDialog } from './AgentMemoryDialog';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        'common.action.edit': 'Edit',
        'common.action.delete': 'Delete',
        'common.action.remove': 'Remove',
        'agents.memories.proposals.loading': 'Loading proposals...',
      };
      return translations[key] ?? key;
    },
  }),
}));

jest.mock('../../../config/api', () => ({
  getApiUrl: () => 'http://127.0.0.1:49117',
}));

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(async () => ({
    success: false,
    error: 'remote tool unavailable',
  })),
}));

jest.mock('../../Dialog', () => ({
  Dialog: ({ isOpen, title, description, children }: any) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        <h1>{title}</h1>
        <p>{description}</p>
        {children}
      </div>
    ) : null,
}));

jest.mock('./SessionSecurityTab', () => ({
  SessionSecurityTab: () => <div>Session security profile</div>,
}));

jest.mock('./useSessionProfiles', () => ({
  useSessionProfiles: () => ({
    sessionProfileIds: {
      browserProfileId: 'browser-profile',
      terminalProfileId: 'terminal-profile',
      desktopAppProfileId: 'apps-profile',
    },
    fetchedProfiles: {
      browserProfile: { allowedOrigins: ['https://app.aglit.ai'] },
      terminalProfile: { allowedReadDirectories: ['/Users/admin/Projects/aglit-ai'] },
      desktopAppProfile: { allowedAppIds: ['com.apple.Safari'] },
    },
  }),
}));

describe('AgentMemoryDialog', () => {
  it('populates agent settings from initial config when remote tool hydration fails', async () => {
    const fetchMock = jest.fn(async () => ({
      json: async () => ({ success: false }),
    }));
    (globalThis as any).fetch = fetchMock;

    render(
      <AgentMemoryDialog
        isOpen
        onClose={jest.fn()}
        agentId="agent-1"
        agentName="Atlas"
        initialAgentConfig={{
          id: 'agent-1',
          name: 'Atlas',
          systemPrompt: 'Always explain the deployment risk before changing production.',
          toolIds: ['p1_desktop', 'p1_iphone', 'p1_passwords'] as any,
          equipment: [{ name: 'MacBook Pro' }, { name: '3D printer' }],
          securityConfig: {
            browserProfileId: 'browser-profile',
            terminalProfileId: 'terminal-profile',
            desktopAppProfileId: 'apps-profile',
          },
        }}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Agent Settings' })).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByText('Always explain the deployment risk before changing production.')
      ).toBeTruthy();
    });
    expect(screen.getByText('https://app.aglit.ai')).toBeTruthy();
    expect(screen.getByText('/Users/admin/Projects/aglit-ai')).toBeTruthy();
    expect(screen.getByText('com.apple.Safari')).toBeTruthy();
    expect(screen.getByText('p1_desktop')).toBeTruthy();
    expect(screen.getByText('p1_iphone')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('remote tool unavailable')).toBeTruthy();
    });
  });
});
