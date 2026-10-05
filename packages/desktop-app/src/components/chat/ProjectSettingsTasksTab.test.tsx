import { fireEvent, render } from '@testing-library/react';

import { ProjectSettingsTasksTab } from './ProjectSettingsTasksTab';

const mockUseTasks = jest.fn();
const mockNavigate = jest.fn();
const mockView = jest.fn();
const mockRefetch = jest.fn();
let mockBoardProps: any;
jest.mock('../../hooks/useTasks', () => ({
  useTasks: (options: unknown) => mockUseTasks(options),
}));
jest.mock('../../stores/pageStore', () => ({
  usePageStore: (select: any) =>
    select({ requestTaskNavigation: mockNavigate, setCurrentView: mockView }),
}));
jest.mock('../tasks/TaskBoardPanel', () => ({
  TaskBoardPanel: (props: any) => {
    mockBoardProps = props;
    return <button onClick={() => props.onTaskClick(props.summaries[0])}>Open task</button>;
  },
}));
const props = {
  projectId: 'project',
  agentId: 'owner',
  deviceId: 'device',
  workspaceId: 'workspace',
  onClose: jest.fn(),
};
const task = {
  id: 'child',
  name: 'Task',
  kind: 'task',
  parentTaskId: 'project',
  status: 'draft',
  createdAt: '',
  updatedAt: '',
};
describe('project Tasks tab', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseTasks.mockReturnValue({ data: [task], isLoading: false, refetch: mockRefetch });
  });
  it('subscribes to the container scope and opens its canonical task through existing navigation', () => {
    const { getByRole } = render(<ProjectSettingsTasksTab {...props} />);
    expect(mockUseTasks).toHaveBeenCalledWith({
      agentId: 'owner',
      deviceId: 'device',
      workspaceId: 'workspace',
      live: true,
    });
    expect(mockBoardProps).toMatchObject({ showActions: false, hydrateConversations: false });
    fireEvent.click(getByRole('button', { name: 'Open task' }));
    expect(props.onClose).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('child');
    expect(mockView).toHaveBeenCalledWith('tasks');
  });
  it('shows a retry on an access failure instead of stale project rows', () => {
    mockUseTasks.mockReturnValue({
      data: [task],
      error: new Error('Access denied'),
      refetch: mockRefetch,
    });
    const { getByRole, queryByRole } = render(<ProjectSettingsTasksTab {...props} />);
    expect(getByRole('alert')).toBeTruthy();
    expect(queryByRole('button', { name: 'Open task' })).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Retry' }));
    expect(mockRefetch).toHaveBeenCalled();
  });
});
