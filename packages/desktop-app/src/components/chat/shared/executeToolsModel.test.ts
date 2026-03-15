import type { ToolExecutionRecord } from '@aglit-ai/types';

import {
  buildExecuteToolsChildren,
  buildToolPillExecutions,
  filterExecuteToolsChildExecutions,
} from './executeToolsModel';

describe('filterExecuteToolsChildExecutions', () => {
  it('filters a real child execution by child toolExecutionId when wrapped by execute_tools', () => {
    const wrapper = {
      id: 'wrapper-1',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [
          {
            toolName: 'p1_file',
            toolExecutionId: 'child-1',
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
      },
    } as ToolExecutionRecord;

    expect(filterExecuteToolsChildExecutions([wrapper, realChild], Date.now())).toEqual([wrapper]);
  });

  it('filters child executions linked by executeToolsParentExecutionId metadata', () => {
    const wrapper = {
      id: 'wrapper-parent',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [{ toolName: 'p1_file', parameters: { action: 'view', file_path: '/tmp/AGENTS.md' } }],
      },
    } as ToolExecutionRecord;

    const childWithParentPointer = {
      id: 'child-parent-linked',
      toolName: 'p1_file',
      toolId: 'p1_file',
      metadata: {
        executeToolsParentExecutionId: 'wrapper-parent',
      },
      arguments: {
        action: 'view',
        file_path: '/tmp/AGENTS.md',
      },
    } as ToolExecutionRecord;

    expect(filterExecuteToolsChildExecutions([wrapper, childWithParentPointer], Date.now())).toEqual([
      wrapper,
    ]);
  });
});

describe('buildExecuteToolsChildren', () => {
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

  it('hydrates child presentation metadata from wrapper result childTools', () => {
    const wrapper = {
      id: 'wrapper-with-result-children',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [
          {
            toolName: 'p1_photos',
            parameters: {
              action: 'get_recent_photos',
            },
          },
        ],
      },
      result: {
        _meta: {
          result: {
            childTools: [
              {
                index: 0,
                toolExecutionId: 'photos-child-1',
                displayName: 'View Recent Photos',
                resolvedToolId: 'p1_photos',
                appIcon: 'native-photos-icon',
              },
            ],
          },
        },
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(1);
    expect(children[0]?.metadata?.nestedExecutionId).toBe('photos-child-1');
    expect(children[0]?.metadata?.appIcon).toBe('native-photos-icon');
  });
});

describe('buildToolPillExecutions', () => {
  it('expands execute_tools into child pills and omits the wrapper pill', () => {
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
          {
            toolName: 'p1_photos',
            parameters: {
              action: 'get_recent_photos',
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const entries = buildToolPillExecutions([wrapper], Date.now());
    expect(entries).toHaveLength(2);
    expect(entries[0]?.pillTool.toolName).toBe('p1_file');
    expect(entries[1]?.pillTool.toolName).toBe('p1_photos');
    expect(entries.every(entry => entry.sourceTool.id === wrapper.id)).toBe(true);
  });

  it('filters hidden execute_tools children from pill entries', () => {
    const wrapper = {
      id: 'wrapper-2',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [
          {
            toolName: 'p1_memory',
            parameters: {
              action: 'search',
              query: 'foo',
            },
          },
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

    const entries = buildToolPillExecutions([wrapper], Date.now(), {
      hideFromPill: tool =>
        tool.toolName === 'p1_memory' &&
        (tool.arguments as Record<string, unknown> | undefined)?.action === 'search',
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.pillTool.toolName).toBe('p1_file');
  });
});
