import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { executeTool } from '../../../hooks/useToolsAPI';
import { useSelectedWorkspaceStore } from '../../../stores/selectedWorkspaceStore';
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
  Dialog: ({
    isOpen,
    title,
    description,
    children,
    headerContent,
    fullScreenOnCompact,
    contentClassName,
    maxWidth,
  }: any) =>
    isOpen ? (
      <div
        role="dialog"
        aria-label={title}
        data-fullscreen-on-compact={String(Boolean(fullScreenOnCompact))}
        data-content-class-name={contentClassName}
        data-max-width={maxWidth}
      >
        {headerContent}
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
      browserProfile: { allowedOrigins: ['https://console.aglit.ai'] },
      terminalProfile: { allowedReadDirectories: ['/Users/admin/Projects/aglit-ai'] },
      desktopAppProfile: { allowedAppIds: ['com.apple.Safari'] },
    },
  }),
}));

describe('AgentMemoryDialog', () => {
  const executeToolMock = executeTool as jest.MockedFunction<typeof executeTool>;

  beforeEach(() => {
    executeToolMock.mockResolvedValue({
      success: false,
      error: 'remote tool unavailable',
    });
  });

  it('hydrates agent settings as root and falls back to the initial config on failure', async () => {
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
        equipmentDevices={[
          {
            deviceId: 'atlas-mac',
            deviceName: "Atlas's MacBook Pro",
            platform: 'mac',
            registrationType: 'personal',
            isHealthy: true,
          },
        ]}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Agent Settings' })).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByText('Always explain the deployment risk before changing production.')
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Access' }));
    expect(screen.getByText('https://console.aglit.ai')).toBeTruthy();
    expect(screen.getByText('/Users/admin/Projects/aglit-ai')).toBeTruthy();
    expect(screen.getByText('com.apple.Safari')).toBeTruthy();
    expect(screen.getByText('p1_desktop')).toBeTruthy();
    expect(screen.getByText('p1_iphone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Equipment' }));
    expect(screen.getByText("Atlas's MacBook Pro")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Passwords' }));
    expect(screen.getByText('Available')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('remote tool unavailable')).toBeTruthy();
    });
    await waitFor(() => expect(executeToolMock).toHaveBeenCalledTimes(6));
    expect(executeToolMock.mock.calls.every(([request]) => request.agentId === 'root-agent')).toBe(
      true
    );
  });

  it('shows refined access, equipment, skills, and approval sections', async () => {
    executeToolMock.mockImplementation(async (request: any): Promise<any> => {
      if (request.toolName === 'p1_agent' && request.args.action === 'get') {
        return {
          success: true,
          data: {
            agent: {
              id: 'root-agent',
              name: 'Lucas',
              systemPrompt: 'Guide the user across Aglit.',
              toolIds: ['p1_desktop', 'p1_iphone'],
              enableAutopilotByDefault: true,
              equipment: ['MacBook Pro', 'Browser profile'],
              designArtifacts: [
                {
                  id: 'architecture',
                  title: 'Architecture',
                  description: 'System architecture notes.',
                  kind: 'document',
                  url: 'https://example.com/architecture',
                },
                {
                  id: 'flow',
                  title: 'Agent flow',
                  kind: 'diagram',
                  content: 'flowchart LR\n  Agent --> Access',
                },
              ],
              securityConfig: {
                browserProfileId: 'browser-profile',
                terminalProfileId: 'terminal-profile',
                desktopAppProfileId: 'apps-profile',
              },
            },
            teamEnergy: {
              poolName: 'Default team pool',
              allocatedLabel: '2 team shares',
              availableShares: 2,
              totalShares: 2,
              fiveHour: {
                label: '5 hour',
                usedPercent: 32,
                remainingLabel: '68% remaining',
                resetAt: null,
              },
              weekly: {
                label: 'Weekly',
                usedPercent: 48,
                remainingLabel: '52% remaining',
                resetAt: null,
              },
              generatedAt: null,
            },
          },
        };
      }
      return { success: false, error: 'optional data unavailable' };
    });

    render(
      <AgentMemoryDialog
        isOpen
        onClose={jest.fn()}
        agentId="root-agent"
        agentName="Lucas"
        equipmentDevices={[
          {
            deviceId: 'lucas-mac',
            deviceName: 'MacBook Pro',
            platform: 'mac',
            registrationType: 'managed',
            isHealthy: true,
          },
        ]}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Agent Settings' });
    expect(dialog.getAttribute('data-fullscreen-on-compact')).toBe('false');
    expect(dialog.getAttribute('data-max-width')).toBe('3xl');
    expect(dialog.getAttribute('data-content-class-name')).toContain('safe-area-inset-bottom');

    await waitFor(() => expect(screen.getByText('Guide the user across Aglit.')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Mishearings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Proposals' })).toBeNull();

    expect(screen.queryByRole('button', { name: 'Team Energy' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Equipment' }));
    expect(screen.getByText('MacBook Pro')).toBeTruthy();
    expect(screen.queryByText('Browser profile')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Access' }));
    expect(screen.getByText('Browser destinations')).toBeTruthy();
    expect(screen.getByText('Desktop applications')).toBeTruthy();
    expect(screen.getByText('Enabled capabilities')).toBeTruthy();

    expect(screen.queryByRole('button', { name: 'Designs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approval Settings' }));
    expect(screen.getByText('Autopilot')).toBeTruthy();
  });

  it('surfaces project CUJs with website and app skills', async () => {
    executeToolMock.mockImplementation(async (request: any): Promise<any> => {
      if (request.toolName === 'p1_agent' && request.args.action === 'get') {
        return { success: true, data: { agent: { id: 'root-agent', name: 'Lucas' } } };
      }
      if (request.toolName === 'p1_agent' && request.args.action === 'get_skills') {
        return {
          success: true,
          data: {
            skills: {
              text: 'Prefer deterministic browser actions.',
              projectRoot: '/Users/admin/Projects/aglit-ai',
              globalSkills: [
                {
                  id: 'website-skill',
                  name: 'Remote chat website',
                  description: 'Use the authenticated production route.',
                  kind: 'website',
                  website: 'console.aglit.ai',
                  content: 'Inspect the authenticated page before changing settings.',
                  readOnly: true,
                  actions: [
                    { id: 'inspect', name: 'Inspect page', content: 'Capture the actual page.' },
                  ],
                },
                {
                  id: 'app-skill',
                  name: 'Aglit iOS app',
                  kind: 'app',
                  appId: 'ai.aglit.mobile',
                },
              ],
              validationSkills: [
                {
                  id: 'project-validation:viewer.tsx.skills.md',
                  name: 'Control a live remote desktop',
                  description: 'Click and type through the real stream.',
                  kind: 'code',
                  relativePath: 'viewer.tsx.skills.md',
                  target: 'viewer.tsx',
                  excerpt: '# Control a live remote desktop',
                },
              ],
            },
          },
        };
      }
      return { success: false, error: 'optional data unavailable' };
    });

    render(<AgentMemoryDialog isOpen onClose={jest.fn()} agentId="root-agent" agentName="Lucas" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Skills' }));
    expect(await screen.findByText('Control a live remote desktop')).toBeTruthy();
    expect(screen.getByText('Remote chat website')).toBeTruthy();
    expect(screen.getByText('Aglit iOS app')).toBeTruthy();
    expect(screen.getByText('/Users/admin/Projects/aglit-ai')).toBeTruthy();
    const summary = screen.getByText('Remote chat website').closest('summary')!;
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);
    expect(
      screen.getByText('Inspect the authenticated page before changing settings.')
    ).toBeTruthy();
    expect(screen.getByText('Capture the actual page.')).toBeTruthy();
    expect(screen.getByText('Managed skill · read only')).toBeTruthy();
    expect(screen.getByText('Prefer deterministic browser actions.')).toBeTruthy();
  });

  it('distinguishes loading, a successful empty result, and a failed skills read', async () => {
    let resolveSkills!: (value: any) => void;
    executeToolMock.mockImplementation(async (request: any): Promise<any> => {
      if (request.args.action === 'get_skills')
        return new Promise(resolve => {
          resolveSkills = resolve;
        });
      return { success: true, data: {} };
    });
    const view = render(
      <AgentMemoryDialog isOpen onClose={jest.fn()} agentId="empty-agent" agentName="Empty" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    expect(screen.getByText('Loading skills...')).toBeTruthy();
    expect(screen.queryByText('No website, app, or general skills linked.')).toBeNull();
    await act(async () =>
      resolveSkills({
        success: true,
        data: { skills: { text: '', globalSkills: [], validationSkills: [] } },
      })
    );
    expect(await screen.findByText('No website, app, or general skills linked.')).toBeTruthy();
    view.rerender(
      <AgentMemoryDialog isOpen onClose={jest.fn()} agentId="denied-agent" agentName="Denied" />
    );
    expect(screen.getByText('Loading skills...')).toBeTruthy();
    await act(async () => resolveSkills({ success: false, error: 'Forbidden' }));
    expect(
      await screen.findByText('Skills are unavailable. Close and reopen settings to retry.')
    ).toBeTruthy();
    expect(screen.queryByText('No website, app, or general skills linked.')).toBeNull();
  });

  it('does not render an old employee or tenant response after scope changes', async () => {
    const pending: Array<(value: any) => void> = [];
    executeToolMock.mockImplementation(async (request: any): Promise<any> => {
      if (request.args.action === 'get_skills')
        return new Promise(resolve => pending.push(resolve));
      return { success: true, data: {} };
    });
    const result = (text: string) => ({
      success: true,
      data: { skills: { text, globalSkills: [], validationSkills: [] } },
    });
    const view = render(
      <AgentMemoryDialog isOpen onClose={jest.fn()} agentId="first-agent" agentName="First" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    view.rerender(
      <AgentMemoryDialog isOpen onClose={jest.fn()} agentId="second-agent" agentName="Second" />
    );
    await act(async () => pending[1](result('Second employee notes')));
    expect(await screen.findByText('Second employee notes')).toBeTruthy();
    await act(async () => pending[0](result('Old employee private notes')));
    expect(screen.queryByText('Old employee private notes')).toBeNull();
    act(() => useSelectedWorkspaceStore.getState().setSelectedWorkspaceId('other-tenant'));
    expect(screen.queryByText('Second employee notes')).toBeNull();
    expect(screen.getByText('Loading skills...')).toBeTruthy();
    await act(async () => pending[2](result('Other tenant notes')));
    expect(await screen.findByText('Other tenant notes')).toBeTruthy();
    expect(screen.queryByText('Second employee notes')).toBeNull();
  });
});
