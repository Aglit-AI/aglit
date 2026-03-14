import type { ToolExecutionRecord } from '@aglit-ai/types';

import { buildExecuteToolsChildren, filterExecuteToolsChildExecutions } from './executeToolsModel';

describe('filterExecuteToolsChildExecutions', () => {
  it('filters a real child execution when an execute_tools wrapper already represents it', () => {
    const wrapper = {
      id: 'wrapper-1',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [
          {
            toolName: 'p1_file',
            parameters: {
              action: 'view',
              file_path: '/tmp/AGENTS.md',
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const realChild = {
      id: 'child-1',
      toolName: 'p1_file',
      toolId: 'p1_file',
      arguments: {
        action: 'view',
        file_path: '/tmp/AGENTS.md',
        sessionReadPath: '/session-assets/read/AGENTS.md',
      },
    } as ToolExecutionRecord;

    expect(filterExecuteToolsChildExecutions([wrapper, realChild], Date.now())).toEqual([wrapper]);
  });

  it('recognizes internal execute_tools wrappers and extracts all child tools', () => {
    const wrapper = {
      id: 'wrapper-internal-1',
      toolName: 'system_execute_tools_internal',
      toolId: 'system_execute_tools_internal',
      arguments: {
        tools: [
          {
            toolName: 'p1_file',
            parameters: {
              action: 'view',
              file_path: '/tmp/AGENTS.md',
            },
          },
          {
            name: 'p1_photos',
            arguments: {
              action: 'get_recent_photos',
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(2);
    expect(children[0]?.toolName).toBe('p1_file');
    expect(children[1]?.toolName).toBe('p1_photos');
  });
});
