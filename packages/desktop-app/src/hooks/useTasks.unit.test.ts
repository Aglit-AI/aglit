import { normalizeCreateTaskPayload } from './taskMutationPayload';

describe('normalizeCreateTaskPayload', () => {
  it('normalizes notification recipients, requester email, and dependency ids', () => {
    expect(
      normalizeCreateTaskPayload({
        name: 'Validate notification settings',
        requestedByEmail: ' Allen@Aglit.AI ',
        allowedNotificationRecipientEmails: [
          ' TEammate@Aglit.ai ',
          'allen@aglit.ai',
          ' teammate@aglit.ai ',
          '',
        ],
        blockedByTaskIds: [' blocker-1 ', 'blocker-1', '', ' blocker-2 '],
        workspaceId: ' workspace-1 ',
        defaultWorkspaceId: ' workspace-2 ',
        source: ' manual ',
      })
    ).toEqual(
      expect.objectContaining({
        name: 'Validate notification settings',
        requestedByEmail: 'allen@aglit.ai',
        allowedNotificationRecipientEmails: ['teammate@aglit.ai', 'allen@aglit.ai'],
        blockedByTaskIds: ['blocker-1', 'blocker-2'],
        workspaceId: 'workspace-1',
        defaultWorkspaceId: 'workspace-2',
        source: 'manual',
      })
    );
  });

  it('omits empty optional recipient fields', () => {
    expect(
      normalizeCreateTaskPayload({
        name: 'No recipients',
        requestedByEmail: '   ',
        allowedNotificationRecipientEmails: ['', '   '],
        blockedByTaskIds: ['', '   '],
      })
    ).toEqual({
      name: 'No recipients',
    });
  });
});
