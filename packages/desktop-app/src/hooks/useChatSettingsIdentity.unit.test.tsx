import { renderHook } from '@testing-library/react';

import { useChatSettingsIdentity } from './useChatSettingsIdentity';

let mockConversation: any;
let mockMetadata: any;
jest.mock('../stores/sessionConversationStore', () => ({
  selectScopedConversation: (items: any, id: string) => items[id],
  selectEmployeeConversation: (items: any, id: string) => items[id],
  useSessionConversationStore: (select: any) =>
    select({ conversations: { session: mockConversation } }),
}));
jest.mock('./usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: mockMetadata }),
}));

describe('settings identity', () => {
  beforeEach(() => {
    mockConversation = undefined;
    mockMetadata = undefined;
  });
  it('updates labels when the same container becomes a task and then a project', () => {
    const { result, rerender } = renderHook(() =>
      useChatSettingsIdentity({ sessionId: 'session' })
    );
    expect(result.current.settingsLabel).toBe('Chat settings');
    mockConversation = { taskId: 'linked-task', agentId: 'owner' };
    rerender();
    expect(result.current).toMatchObject({
      label: 'Task',
      settingsLabel: 'Task settings',
      taskId: 'linked-task',
      agentId: 'owner',
    });
    mockMetadata = { kind: 'project' };
    rerender();
    expect(result.current).toMatchObject({ label: 'Project', settingsLabel: 'Project settings' });
  });
  it('keeps an ordinary task belonging to a project labeled Task', () => {
    mockMetadata = { kind: 'task', project: { isSelf: false } };
    const { result } = renderHook(() => useChatSettingsIdentity({ taskId: 'child-task' }));
    expect(result.current.settingsLabel).toBe('Task settings');
  });
  it('recognizes an initialized task from its session ID before conversation hydration', () => {
    const { result } = renderHook(() =>
      useChatSettingsIdentity({ sessionId: 'task-12345678-1234-1234-1234-123456789abc-run' })
    );
    expect(result.current).toMatchObject({
      label: 'Task',
      taskId: '12345678-1234-1234-1234-123456789abc',
    });
  });
});
