import { render, screen } from '@testing-library/react';
import { SessionDetailsTab } from './SessionDetailsTab';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../../analytics', () => ({ __esModule: true, default: { trackEvent: jest.fn() } }));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: (selector: (state: unknown) => unknown) =>
    selector({ conversations: { 'session-1': { agentId: 'agent-1', taskId: 'task-1' } } }),
}));
jest.mock('../../../utils/persistedTaskTitle', () => ({ resolveSessionTaskId: () => 'task-1' }));
jest.mock('../../../stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ toolApprovalMode: 'manual', setToolApprovalMode: jest.fn() }),
}));
jest.mock('../../shared/GlassSelectMenu', () => ({ GlassSelectMenu: () => null }));
jest.mock('../PastedContentInput', () => ({ stripPastedTags: (value: string) => value }));
jest.mock('../TaskProjectSettingsCard', () => ({
  TaskProjectSettingsCard: () => <div>Project settings</div>,
}));
jest.mock('../TaskTriggerSettingsCard', () => ({
  TaskTriggerSettingsCard: () => <button>View task triggers</button>,
}));

it('keeps project settings without duplicating the footer trigger controls in Details', () => {
  render(
    <SessionDetailsTab
      displaySessionId="session-1"
      sessionConfigSummary={{ provider: null, providerRaw: null, model: null,
        visionProvider: null, visionProviderRaw: null, visionModel: null,
        agentVersion: null, agentName: 'Agent' }}
      autoApproveTools={false}
      onAutoApproveChange={jest.fn()}
      hasExportData={false}
      onDownloadExport={jest.fn()}
    />
  );
  expect(screen.getByText('Project settings')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'View task triggers' })).not.toBeInTheDocument();
});
