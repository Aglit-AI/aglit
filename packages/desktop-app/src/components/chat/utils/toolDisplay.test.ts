import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@aglit-ai/types', () => ({
  deriveToolIcon: (name: string) => `icon:${name}`,
  getToolSchema: (name: string) =>
    name === 'custom_web_suno' ? { appIcon: 'schema-suno-icon' } : undefined,
}));

import {
  doesExecutionMatchPendingApproval,
  isTaskToolName,
  isTodoToolName,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from './toolDisplay';

describe('toolDisplay utilities', () => {
  it('formats operation labels from execution args', () => {
    // Actions should convert to title-cased labels.
    const execution = {
      toolName: 'p1_system_example',
      arguments: { action: 'create_task' },
    } as any;

    expect(resolveToolOperationLabel(execution)).toBe('Create Task');
  });

  it('detects todo tool identifiers used in chat UI', () => {
    expect(isTodoToolName('p1_todo')).toBe(true);
    expect(isTodoToolName('p1_system_add_todos')).toBe(true);
    expect(isTodoToolName('p1_task')).toBe(false);
    expect(isTaskToolName('p1_task')).toBe(true);
    expect(isTodoToolName('p1_system_wait')).toBe(false);
  });

  it('resolves tool icon from metadata, result meta, or fallback', () => {
    // Prefer metadata, then result meta, then derived fallback.
    const base = { toolName: 'p1_system_wait' } as any;
    expect(resolveToolAppIcon({ ...base, metadata: { appIcon: 'meta-icon' } })).toBe('meta-icon');
    expect(
      resolveToolAppIcon({
        ...base,
        metadata: {},
        result: { _meta: { appIcon: 'result-icon' } },
      } as any)
    ).toBe('result-icon');
    expect(resolveToolAppIcon(base)).toBe('icon:p1_system_wait');
  });

  it('falls back to a favicon when only website metadata is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'custom_web_yelp',
      metadata: { website: 'yelp.com' },
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://yelp.com'));
  });

  it('uses website favicon for browser tools when a target url is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_browser',
      metadata: { appIcon: 'chrome-icon-data' },
      arguments: { action: 'navigate', url: 'https://docs.google.com/spreadsheets' },
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://docs.google.com'));
  });

  it('resolves tool icon from execution meta or resolved custom tool schema', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        _meta: { appIcon: 'exec-meta-icon' },
      } as any)
    ).toBe('exec-meta-icon');

    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        metadata: { resolvedToolId: 'custom_web_suno' },
        arguments: { x_aglit_tool_name: 'custom_web_suno' },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('uses pending approval appIcon while execution is still pending', () => {
    expect(
      resolveToolAppIcon(
        {
          toolName: 'p1_custom',
          arguments: {},
        } as any,
        {
          id: 'pending-approval-1',
          status: 'pending',
          appIcon: 'pending-action-icon',
          tool: { name: 'p1_custom', arguments: {} },
        } as any
      )
    ).toBe('pending-action-icon');
  });

  it('resolves icon from pending custom tool id when execution metadata is not populated yet', () => {
    expect(
      resolveToolAppIcon(
        {
          toolName: 'p1_custom',
          arguments: {},
        } as any,
        {
          id: 'pending-approval-2',
          status: 'pending',
          tool: {
            name: 'p1_custom',
            resolvedId: 'custom_web_suno',
            arguments: { x_aglit_tool_name: 'custom_web_suno' },
          },
        } as any
      )
    ).toBe('schema-suno-icon');
  });

  it('resolves icon from running execution context resolvedToolId', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        arguments: {},
        toolExecutionContext: {
          status: 'executing',
          resolvedToolId: 'custom_web_suno',
        },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('resolves icon from nested payload tool name while running', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        arguments: {
          action: 'invoke',
          payload: {
            toolName: 'custom_web_suno',
          },
        },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('falls back to known provider icon when only display name is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'custom_web_chatgpt',
      displayName: 'ChatGPT',
      metadata: {},
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://chatgpt.com'));
  });

  it('prefers display name sources in priority order', () => {
    // Metadata display name should win, otherwise execution or pending tool names.
    const execution = {
      toolName: 'p1_system_wait',
      metadata: { displayName: 'Meta Name' },
      displayName: 'Exec Name',
    } as any;
    expect(resolveToolDisplayName(execution)).toBe('Meta Name');

    const fallback = { toolName: 'p1_system_wait', displayName: 'Exec Name' } as any;
    expect(resolveToolDisplayName(fallback)).toBe('Exec Name');

    const pending = { tool: { displayName: 'Pending Name' } } as any;
    expect(resolveToolDisplayName({ toolName: 'p1_system_wait' } as any, pending)).toBe(
      'Pending Name'
    );
  });

  it('formats p1_custom tool names without web/app prefix noise', () => {
    const yahooExecution = {
      toolName: 'p1_custom',
      arguments: { action: 'invoke', x_aglit_tool_name: 'custom_web_yahoo' },
    } as any;
    expect(resolveToolDisplayName(yahooExecution)).toBe('Yahoo');

    const cnnExecution = {
      toolName: 'p1_custom',
      arguments: { action: 'invoke', x_aglit_tool_name: 'custom_web_cnn' },
    } as any;
    expect(resolveToolDisplayName(cnnExecution)).toBe('CNN');
  });

  it('prefers website name for browser tool display labels', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'click' },
      result: {
        _meta: {
          url: 'https://www.google.com/search?q=aglit',
        },
      },
    } as any);

    expect(displayName).toBe('Google');
  });

  it('maps reddit browser actions to Reddit label and favicon', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'type_text' },
      result: {
        _meta: {
          url: 'https://www.reddit.com/r/programming/',
        },
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Reddit');
    const icon = resolveToolAppIcon(execution);
    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://www.reddit.com'));
  });

  it('matches pending approvals by id or tool name', () => {
    // Executions should match pending approvals through multiple identifiers.
    const execution = { id: 'exec-123', toolName: 'p1_system_wait' } as any;
    expect(
      doesExecutionMatchPendingApproval(execution, { id: 'exec-123', status: 'pending' } as any)
    ).toBe(true);
    expect(
      doesExecutionMatchPendingApproval(execution, {
        id: 'pending-1',
        status: 'pending',
        tool: { name: 'system_wait' },
      } as any)
    ).toBe(true);
  });

  it('does not match unrelated pending p1_custom tools by gateway name alone', () => {
    const execution = {
      id: 'exec-chatgpt',
      toolName: 'p1_custom',
      metadata: { resolvedToolId: 'custom_web_chatgpt' },
      arguments: { x_aglit_tool_name: 'custom_web_chatgpt' },
    } as any;

    const pending = {
      id: 'pending-grok',
      status: 'pending',
      tool: {
        name: 'p1_custom',
        resolvedId: 'custom_web_grok',
        arguments: { x_aglit_tool_name: 'custom_web_grok' },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(false);
  });
});
