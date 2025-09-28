
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';

import { Agent } from '../../stores/agentStore';
import { AgentTabs } from './AgentTabs';

// Mock the api config to avoid import.meta issues
jest.mock('../../config/api', () => ({
  API_CONFIG: {
    BASE_URL: 'http://localhost:8081',
    HOST: 'localhost',
    PORT: '8081',
  },
  getApiUrl: (path: string = '') => `http://localhost:8081${path}`,
}));

jest.mock('../../stores/chatStateStore', () => {
  const mockChats = [
    {
      id: 'chat-1',
      title: 'Research Workflow',
      agentId: 'agent-1',
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-01T01:00:00Z',
      messages: [
        {
          id: 'msg-1',
          type: 'tool',
          isHiddenFromUser: true,
          content: JSON.stringify({
            toolName: 'conversation_complete',
            result: {
              structuredContent: {
                summary: 'Compiled market research findings',
                result: 'Delivered summary deck',
                toolsUsed: ['browser_search', 'note_taker'],
                confidenceScore: 0.82,
                feedback: 'Great job synthesizing the findings into a concise brief.',
                conversationHistory: [],
                completedAt: '2024-01-01T01:00:00Z',
              },
            },
          }),
          timestamp: '2024-01-01T01:00:00Z',
        },
      ],
    },
  ];

  return {
    useChatStateStore: (selector: any) => selector({ chats: mockChats }),
  };
});

describe('AgentTabs Evaluation view', () => {
  const baseAgent: Agent = {
    id: 'agent-1',
    name: 'Analysis Agent',
    systemPrompt: 'Helps with research tasks',
    toolIds: [],
    toolIdToAgentSpecificToolContext: {},
    scope: 'local',
  };

  const noop = () => undefined;
  const handleDetailsChange = (_field: string, _value: string | string[]) => undefined;

  function renderEvaluationTab() {
    render(
      <AgentTabs
        agent={baseAgent}
        activeTab="evaluation"
        setActiveTab={noop}
        allTools={[]}
        toolsLoading={false}
        toolsError={null}
        selectedTools={{}}
        toolIdToAgentSpecificToolContext={{}}
        onToggleTool={noop}
        onToolContextChange={noop}
        onTestTool={async () => undefined}
        handleSave={noop}
        handleRevert={noop}
        saveStatus="idle"
        onSystemPromptChange={noop}
        onModelChange={noop}
        detailsFormData={{
          systemPrompt: baseAgent.systemPrompt || '',
          shortDescription: baseAgent.shortDescription || '',
          picture: '',
          categories: []
        }}
        onDetailsFormChange={handleDetailsChange}
        handleDetailsSave={noop}
        handleDetailsRevert={noop}
        detailsSaveStatus="idle"
        isDevMode={false}
      />
    );
  }

  it('displays evaluation entries derived from conversation_complete messages', () => {
    renderEvaluationTab();

    expect(screen.getByText('Score Trend')).toBeInTheDocument();
    expect(screen.getByText('Evaluation Feedback')).toBeInTheDocument();
    expect(screen.getAllByText('Compiled market research findings')).toHaveLength(2);
    expect(
      screen.getByText('Great job synthesizing the findings into a concise brief.')
    ).toBeInTheDocument();
    expect(screen.getByText('browser_search')).toBeInTheDocument();
    expect(screen.getByText('note_taker')).toBeInTheDocument();
    expect(screen.getAllByText('82%')).toHaveLength(2);
  });
});
