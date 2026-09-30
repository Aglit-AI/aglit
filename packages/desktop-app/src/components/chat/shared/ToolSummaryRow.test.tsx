import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));

import {
  ToolSummaryList,
  ToolSummaryRow,
  filterToolSummary,
  shouldShowToolInSummary,
} from './ToolSummaryRow';

const renderSummary = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('ToolSummaryRow utilities', () => {
  it('filters internal tool IDs from the summary', () => {
    // Ensure internal tools stay hidden from the summary list.
    expect(shouldShowToolInSummary('p1_browser_launch')).toBe(false);
    expect(shouldShowToolInSummary('p1_todo')).toBe(true);

    const filtered = filterToolSummary([
      { name: 'p1_browser_launch', displayName: 'Hidden', icon: null, count: 1 },
      { name: 'p1_todo', displayName: 'Todos', icon: null, count: 1 },
    ]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe('p1_todo');
  });
});

describe('ToolSummaryRow', () => {
  it('renders operation metadata and approval badges', async () => {
    // Validate that operation details are visible for a tool row.
    const { host, cleanup } = await renderSummary(
      <ToolSummaryRow
        item={{
          name: 'p1_system_create_or_update_tool',
          displayName: 'Tool Builder',
          icon: null,
          count: 2,
          operations: [
            {
              name: 'create',
              label: 'Create',
              isReadOnly: false,
              description: 'Adds a tool',
              count: 3,
            },
          ],
        }}
      />
    );

    expect(host.textContent).toContain('Tool Builder');
    expect(host.textContent).toContain('3 uses');

    const header = host.querySelector('[role="button"]');
    await act(async () => {
      header?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.textContent).toContain('Create');
    expect(host.textContent).toContain('Approval required');
    expect(host.textContent).toMatch(new RegExp('3\\s*\\u00d7'));

    await cleanup();
  });

  it('fires click handler when row is interactive', async () => {
    // Interactive rows should forward user clicks.
    const onClick = jest.fn();
    const { host, cleanup } = await renderSummary(
      <ToolSummaryRow
        item={{ name: 'p1_system_wait', displayName: 'Wait', icon: null, count: 1 }}
        onClick={onClick}
      />
    );

    const button = host.querySelector('[role="button"]');
    expect(host.querySelector('svg.lucide-hourglass')).not.toBeNull();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onClick).toHaveBeenCalledTimes(1);

    await cleanup();
  });

  it('renders todo tools with the plain checklist icon container', async () => {
    const { host, cleanup } = await renderSummary(
      <ToolSummaryRow item={{ name: 'p1_todo', displayName: 'Add Todos', icon: null, count: 1 }} />
    );

    const checklistIcon = host.querySelector('svg.lucide-list-checks');
    expect(checklistIcon).not.toBeNull();
    expect(checklistIcon?.parentElement?.className).toBe(
      'h-6 w-6 flex items-center justify-center flex-shrink-0'
    );

    await cleanup();
  });

  it('renders task tools with the dashboard calendar icon (not todo icon)', async () => {
    const { host, cleanup } = await renderSummary(
      <ToolSummaryRow item={{ name: 'p1_task', displayName: 'Task', icon: null, count: 1 }} />
    );

    const calendarIcon = host.querySelector('svg.lucide-calendar-clock');
    const checklistIcon = host.querySelector('svg.lucide-list-checks');
    expect(calendarIcon).not.toBeNull();
    expect(checklistIcon).toBeNull();

    await cleanup();
  });
});

describe('ToolSummaryList', () => {
  it('paginates tool rows and navigates between pages', async () => {
    // Confirm pagination labels and navigation controls.
    const tools = Array.from({ length: 6 }, (_, index) => ({
      name: `p1_system_tool_${index + 1}`,
      displayName: `Tool ${index + 1}`,
      icon: null,
      count: 1,
    }));

    const { host, cleanup } = await renderSummary(<ToolSummaryList tools={tools} pageSize={5} />);

    expect(host.textContent).toContain('1–5 / 6');
    expect(host.textContent).toContain('Tool 1');
    expect(host.textContent).toContain('Tool 5');
    expect(host.textContent).not.toContain('Tool 6');

    const nextButton = host.querySelector('button[aria-label="common.action.next"]');
    await act(async () => {
      nextButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.textContent).toContain('6–6 / 6');
    expect(host.textContent).toContain('Tool 6');

    await cleanup();
  });
});
