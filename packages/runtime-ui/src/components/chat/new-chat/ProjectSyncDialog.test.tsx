import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { ProjectSyncDialog } from './ProjectSyncDialog';
import { getRuntimeAPI } from '../../../api/runtime-api';

jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: jest.fn() }));
jest.mock('../../../api/private-native-runtime', () => ({ isMobileNativeRuntimeView: () => false }));
jest.mock('../../../generated/tool-client', () => ({ p1_systemTools: { system: jest.fn() } }));
jest.mock('./DevSwarmReview', () => ({ DevSwarmReview: ({ onUnavailable }: { onUnavailable(): void }) => <button onClick={onUnavailable}>Show synchronization</button> }));
jest.mock('../../Dialog', () => ({ Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
jest.mock('../../settings/ProjectSyncStatus', () => ({ ProjectSyncStatus: ({ status }: { status: string }) => <span>{status}</span> }));
jest.mock('../../settings/PhoneFolderSyncSettings', () => ({ PhoneFolderSyncSettings: () => null }));

const request = jest.fn();
const project = { id: 'replica', name: 'Monorepo', local_path: '/repo', enabled: true, status: 'current', account_group_id: 'group' };
const props = { employeeId: 'employee', teamId: 'team-a', path: '/repo', onClose: jest.fn(), onSaved: jest.fn(), onSelect: jest.fn() };
beforeEach(() => {
  request.mockReset();
  jest.mocked(getRuntimeAPI).mockReturnValue({ requestEndpoint: request } as unknown as ReturnType<typeof getRuntimeAPI>);
});

it('loads the selected personal project and synchronizes in its original scope', async () => {
  request.mockImplementation(async (_endpoint, options) => ({ folders: options.query?.teamId ? [] : [project] }));
  render(<ProjectSyncDialog {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show synchronization' }));
  expect(await screen.findByText('current')).toBeTruthy();
  const sync = screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement;
  expect(sync.disabled).toBe(false);
  fireEvent.click(sync);
  await waitFor(() => expect(request).toHaveBeenCalledWith(RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC,
    expect.objectContaining({ input: { employeeId: 'employee', folder_id: 'replica' } })));
  const operation = request.mock.calls.find(([endpoint]) => endpoint === RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC);
  expect(operation[1].query).toBeUndefined();
});

it('keeps a team project in its team without consulting personal inventory', async () => {
  request.mockResolvedValue({ folders: [{ ...project, team_id: 'team-a' }] });
  render(<ProjectSyncDialog {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show synchronization' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC,
    expect.objectContaining({ query: { teamId: 'team-a' } })));
  expect(request.mock.calls.every(([, options]) => options.query?.teamId === 'team-a')).toBe(true);
});

it('keeps authorization failures visible and does not fall back to another scope', async () => {
  request.mockRejectedValue(Error('Original employee owner required'));
  render(<ProjectSyncDialog {...props} />);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Couldn’t load project sync settings. Try again.');
  expect(request).toHaveBeenCalledTimes(1);
});
