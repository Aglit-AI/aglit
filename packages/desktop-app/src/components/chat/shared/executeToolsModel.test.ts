import type { ToolExecutionRecord } from '@aglit-ai/types';

jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false,
}));

import {
  buildExecuteToolsChildren,
  buildToolPillExecutions,
  executeToolsChildRequiresApproval,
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
        tools: [
          { toolName: 'p1_file', parameters: { action: 'view', file_path: '/tmp/AGENTS.md' } },
        ],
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

    expect(
      filterExecuteToolsChildExecutions([wrapper, childWithParentPointer], Date.now())
    ).toEqual([wrapper]);
  });

  it('filters synthetic child executions even when wrapper has no explicit execution id', () => {
    const wrapper = {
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

    const [syntheticChild] = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(syntheticChild).toBeDefined();

    const filtered = filterExecuteToolsChildExecutions([wrapper, syntheticChild!], Date.now());
    expect(filtered).toEqual([wrapper]);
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
    expect(children[0]?.presentation?.appIcon).toBe('native-photos-icon');
  });

  it('hydrates child presentation metadata from wrapper result.results[] entries', () => {
    const wrapper = {
      id: 'wrapper-with-results-array',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        calls: [
          {
            name: 'p1_photos',
            callId: 'photos-child-from-results',
            arguments: {
              action: 'get_recent_photos',
            },
          },
        ],
      },
      result: {
        results: [
          {
            index: 0,
            toolExecutionId: 'photos-child-from-results',
            toolName: 'p1_photos',
            result: {
              metadata: {
                displayName: 'Photos',
                resolvedToolId: 'p1_photos',
                actionLabel: 'View Recent Photos',
                appIcon: '/icons/photos-app-macos.png',
              },
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(1);
    expect(children[0]?.metadata?.nestedExecutionId).toBe('photos-child-from-results');
    expect(children[0]?.metadata?.appIcon).toBe('/icons/photos-app-macos.png');
    expect(children[0]?.presentation?.appIcon).toBe('/icons/photos-app-macos.png');
    expect(children[0]?.presentation?.actionLabel).toBe('View Recent Photos');
  });

  it('hydrates child presentation metadata from wrapper result._meta.result.results[] entries', () => {
    const wrapper = {
      id: 'wrapper-with-meta-results-array',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
      },
      result: {
        _meta: {
          result: {
            results: [
              {
                index: 0,
                toolExecutionId: 'meta-photos-child-1',
                toolName: 'p1_photos',
                result: {
                  metadata: {
                    displayName: 'Photos',
                    resolvedToolId: 'p1_photos',
                    actionLabel: 'View Recent Photos',
                    appIcon: '/icons/photos-app-macos.png',
                  },
                },
              },
            ],
          },
        },
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(1);
    expect(children[0]?.toolName).toBe('p1_photos');
    expect(children[0]?.metadata?.nestedExecutionId).toBe('meta-photos-child-1');
    expect(children[0]?.metadata?.appIcon).toBe('/icons/photos-app-macos.png');
    expect(children[0]?.presentation?.appIcon).toBe('/icons/photos-app-macos.png');
    expect(children[0]?.presentation?.actionLabel).toBe('View Recent Photos');
  });

  it('hydrates child result and completion status from wrapper result.results[] entries', () => {
    const wrapper = {
      id: 'wrapper-with-child-result-status',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        calls: [
          {
            name: 'p1_todo',
            callId: 'todo-child-1',
            arguments: {
              action: 'add',
              items: ['item one'],
            },
          },
        ],
      },
      result: {
        results: [
          {
            index: 0,
            toolExecutionId: 'todo-child-1',
            toolName: 'p1_todo',
            status: 'completed',
            isError: false,
            result: {
              itemsAdded: 1,
              summary: 'Added 1 item',
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(1);
    expect(children[0]?.result).toEqual({
      itemsAdded: 1,
      summary: 'Added 1 item',
    });
    expect(children[0]?.isError).toBe(false);
    expect(children[0]?.metadata?.isExecuting).toBe(false);
    expect(children[0]?.toolExecutionContext?.status).toBe('completed');
  });

  it('preserves per-child requiresApproval flags from execute_tools child calls', () => {
    const wrapper = {
      id: 'wrapper-with-child-approval-flags',
      toolName: 'p1_system',
      toolId: 'p1_system',
      approvalStatus: 'pending',
      arguments: {
        action: 'execute_tools',
        calls: [
          {
            name: 'p1_file',
            requiresApproval: true,
            arguments: {
              action: 'view',
              file_path: '/tmp/AGENTS.md',
            },
          },
          {
            name: 'p1_system',
            requiresApproval: false,
            arguments: {
              action: 'wait',
              duration_ms: 200,
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(2);
    expect(children[0]?.toolName).toBe('p1_file');
    expect(children[1]?.toolName).toBe('p1_system');
    expect(executeToolsChildRequiresApproval(children[0])).toBe(true);
    expect(executeToolsChildRequiresApproval(children[1])).toBe(false);
  });

  it('propagates nested custom preview payload into synthetic child args and metadata', () => {
    const preview = {
      action: 'send_message',
      previewMode: 'message',
      actionLabel: 'Send Message',
      toolDisplayName: 'ChatGPT',
      message: 'Draft message body',
    };
    const wrapper = {
      id: 'wrapper-with-custom-preview',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        calls: [
          {
            name: 'custom_web_chatgpt',
            callId: 'custom-child-1',
            previewPayload: preview,
            arguments: {
              action: 'send_message',
              prompt: 'Draft message body',
            },
          },
        ],
      },
    } as ToolExecutionRecord;

    const children = buildExecuteToolsChildren(wrapper, 0, Date.now());
    expect(children).toHaveLength(1);
    expect(children[0]?.metadata?.nestedExecutionId).toBe('custom-child-1');
    expect(children[0]?.arguments?.previewPayload).toEqual(preview);
    expect(children[0]?.metadata?.previewPayload).toEqual(preview);
  });
});

describe('buildToolPillExecutions', () => {
  it('keeps execute_tools as a single grouped pill entry with child tools', () => {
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
    expect(entries).toHaveLength(1);
    expect(entries[0]?.pillTool.id).toBe(wrapper.id);
    expect(entries[0]?.sourceTool.id).toBe(wrapper.id);
    expect(entries[0]?.executeToolsChildren).toHaveLength(2);
    expect(entries[0]?.executeToolsChildren?.[0]?.toolName).toBe('p1_file');
    expect(entries[0]?.executeToolsChildren?.[1]?.toolName).toBe('p1_photos');
  });

  it('filters hidden execute_tools children from grouped pill entries', () => {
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
    expect(entries[0]?.pillTool.id).toBe(wrapper.id);
    expect(entries[0]?.executeToolsChildren).toHaveLength(1);
    expect(entries[0]?.executeToolsChildren?.[0]?.toolName).toBe('p1_file');
  });

  it('does not emit a duplicate standalone pill when wrapper and child execution are both present', () => {
    const wrapper = {
      id: 'wrapper-parent',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'execute_tools',
        tools: [
          { toolName: 'p1_file', parameters: { action: 'view', file_path: '/tmp/AGENTS.md' } },
        ],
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

    const entries = buildToolPillExecutions([wrapper, childWithParentPointer], Date.now());
    expect(entries).toHaveLength(1);
    expect(entries[0]?.pillTool.id).toBe(wrapper.id);
    expect(entries[0]?.executeToolsChildren).toHaveLength(1);
    expect(entries[0]?.executeToolsChildren?.[0]?.toolName).toBe('p1_file');
  });

  it('returns the same filtered array when called again with the same tools',
    () => {
      const wrapper = {
        id: 'wrapper-cache',
        toolName: 'p1_system',
        toolId: 'p1_system',
        arguments: {
          action: 'execute_tools',
          tools: [
            {
              toolName: 'p1_file',
              toolExecutionId: 'child-cache',
              parameters: { action: 'view', file_path: '/tmp/AGENTS.md' },
            },
          ],
        },
      } as ToolExecutionRecord;
      const realChild = {
        id: 'child-cache',
        toolName: 'p1_file',
        toolId: 'p1_file',
        arguments: { action: 'view', file_path: '/tmp/AGENTS.md' },
      } as ToolExecutionRecord;
      const tools = [wrapper, realChild];
      const first = filterExecuteToolsChildExecutions(tools, 1);
      const second = filterExecuteToolsChildExecutions(tools, 1);
      expect(second).toBe(first);
      expect(first).toEqual([wrapper]);
    });
});
