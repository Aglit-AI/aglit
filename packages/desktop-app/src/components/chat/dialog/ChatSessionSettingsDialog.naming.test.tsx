import { useState } from 'react';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import {
  ChatSessionSettingsDialog,
  type ChatSessionSettingsTab,
} from './ChatSessionSettingsDialog';

let mockKind = 'chat';
jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../../analytics', () => ({ __esModule: true, default: { trackEvent: jest.fn() } }));
jest.mock('../../../hooks/useChatSettingsIdentity', () => ({
  useChatSettingsIdentity: () => {
    const label = mockKind[0].toUpperCase() + mockKind.slice(1);
    return { kind: mockKind, label, settingsLabel: `${label} settings` };
  },
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: (selector: (state: unknown) => unknown) =>
    selector({ conversations: {} }),
}));
jest.mock('../../../stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ toolApprovalMode: 'intelligent', setToolApprovalMode: jest.fn() }),
}));
jest.mock('../../../utils/downloadUtils', () => ({
  buildSessionExportData: jest.fn(),
  downloadJson: jest.fn(),
}));
jest.mock('../../Dialog', () => ({
  Dialog: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));
jest.mock('../../shared/GlassSelectMenu', () => ({ GlassSelectMenu: () => null }));
jest.mock('../../shared/SecureMedia', () => ({ SecureImage: () => null }));
jest.mock('../ProjectSettingsTasksTab', () => ({
  ProjectSettingsTasksTab: () => <div>Project tasks</div>,
}));
jest.mock('../live-stream/CollapsedStreamPreview', () => ({ CollapsedStreamPreview: () => null }));
jest.mock('../shared/ToolSummaryRow', () => ({ ToolSummaryList: () => null }));
jest.mock('./SessionAudioTab', () => ({ SessionAudioTab: () => null }));
jest.mock('./SessionDetailsTab', () => ({ SessionDetailsTab: () => <div>Context details</div> }));
jest.mock('./SessionModelsTab', () => ({ SessionModelsTab: () => <div>Model settings</div> }));
jest.mock('./SessionSecurityTab', () => ({ SessionSecurityTab: () => null }));
jest.mock('../PastedContentInput', () => ({ stripPastedTags: (value: string) => value }));

function Harness({
  open = true,
  save = jest.fn().mockResolvedValue(undefined),
}: {
  open?: boolean;
  save?: (title: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<ChatSessionSettingsTab>('participants');
  const [title, setTitle] = useState('Original name');
  return (
    <ChatSessionSettingsDialog
      isOpen={open}
      onClose={jest.fn()}
      activeTab={tab}
      onTabChange={setTab}
      sessionId="session-1"
      chatTitle={title}
      onSaveChatTitle={async next => {
        await save(next);
        setTitle(next);
      }}
      sessionConfigSummary={{
        provider: null,
        providerRaw: null,
        model: null,
        visionProvider: null,
        visionProviderRaw: null,
        visionModel: null,
        agentVersion: null,
        agentName: null,
      }}
      toolSummary={[]}
      sessionProfiles={{} as never}
      autoApproveTools={false}
      onAutoApproveChange={jest.fn()}
      allowAgentViewUserActions={false}
      onAgentViewUserActionsChange={jest.fn()}
      showHiddenMessages={false}
      onShowHiddenMessagesChange={jest.fn()}
    />
  );
}

it.each(['chat', 'task', 'project'])(
  'opens %s settings with its editable name and details together',
  kind => {
    mockKind = kind;
    render(<Harness />);
    const label = kind[0].toUpperCase() + kind.slice(1);
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: `${label} name` })).toHaveValue('Original name');
    expect(screen.getByText('Context details')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Name' })).not.toBeInTheDocument();
  }
);

it('keeps other tabs usable and returns to the contextual tab on reopening', () => {
  mockKind = 'task';
  const { rerender } = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Models' }));
  expect(screen.getByText('Model settings')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  rerender(<Harness open={false} />);
  rerender(<Harness open />);
  expect(screen.getByRole('textbox', { name: 'Task name' })).toBeInTheDocument();
});

it('saves the contextual name through the existing callback and retains it after reopening', async () => {
  mockKind = 'project';
  const save = jest.fn().mockResolvedValue(undefined);
  const { rerender } = render(<Harness save={save} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), {
    target: { value: 'Updated project' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'common.sessionSettings.save' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('Updated project'));
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'common.sessionSettings.save' })
    ).not.toBeInTheDocument()
  );
  rerender(<Harness open={false} save={save} />);
  rerender(<Harness open save={save} />);
  expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Updated project');
});
