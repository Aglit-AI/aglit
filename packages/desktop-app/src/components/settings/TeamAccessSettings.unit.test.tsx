import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { TeamAccessSettings } from './TeamAccessSettings';

// The component creates its client once; expose the same mock to the test.
const invoke = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../../lib/publicApiClient', () => ({
  createDesktopPublicApiClient: () => ({
    invoke: (...args: any[]) => invoke(...args),
  }),
}));

const policy = {
  teamName: 'Example team',
  managerName: 'Manager',
  managerEmail: 'manager@example.com',
  canManage: true,
  canApprove: true,
  invitationRequests: [],
  members: [{ email: 'member@example.com', role: 'member', status: 'active' }],
  patterns: [
    {
      id: 'rule-1',
      pattern: '*@example.com',
      grandfathered: true,
      deviceIds: ['device-1'],
    },
  ],
};

describe('TeamAccessSettings', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(policy);
  });

  it('shows allowed emails and whitelist rules and submits a manager invitation', async () => {
    render(<TeamAccessSettings teamId="team-1" />);
    await screen.findByRole('list', { name: 'Allowed emails and invitations' });
    expect(screen.getByText('member@example.com')).toBeTruthy();
    expect(screen.getByText('*@example.com')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Invite email' }), {
      target: { value: 'new@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('/companies/teams/:teamId/access', {
        teamId: 'team-1',
        action: 'invite',
        value: 'new@example.com',
      })
    );
  });

  it('requires a member reason and sends a request without exposing manager controls', async () => {
    invoke.mockResolvedValue({
      ...policy,
      canManage: false,
      canApprove: false,
    });
    render(<TeamAccessSettings teamId="team-1" />);
    const request = await screen.findByRole('button', {
      name: 'Request invitation',
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Invite email' }), {
      target: { value: 'new@example.com' },
    });
    expect((request as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for invitation' }), {
      target: { value: 'Join our project' },
    });
    fireEvent.click(request);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('/companies/teams/:teamId/access', {
        teamId: 'team-1',
        action: 'invite',
        value: 'new@example.com',
        reason: 'Join our project',
      })
    );
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
  });
});
