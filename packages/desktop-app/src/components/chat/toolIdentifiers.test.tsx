import { describe, expect, it, jest } from '@jest/globals';

import {
  canonicalizeToolIdentifier,
  isDesktopVisualInteractionTool,
  normalizeToolIdentifier,
  resolveNormalizedToolId,
  resolveToolExecutionKey,
} from './toolIdentifiers';

jest.mock('./tool-previews/helpers', () => ({
  resolveToolId: (execution: { toolName?: string; metadata?: { resolvedToolId?: string } }) =>
    execution.metadata?.resolvedToolId ?? execution.toolName ?? '',
}));

describe('toolIdentifiers', () => {
  it('normalizes tool identifiers and strips prefixes', () => {
    // Prefix segments should be removed and casing normalized.
    expect(normalizeToolIdentifier('P1__SYSTEM__WAIT')).toBe('wait');
    expect(normalizeToolIdentifier(' p1_browser_click ')).toBe('p1_browser_click');
    expect(normalizeToolIdentifier(42)).toBe('');
  });

  it('preserves persisted action-expanded identities after stripping MCP namespaces', () => {
    expect(normalizeToolIdentifier('p1_todo__mark_done')).toBe('p1_todo_mark_done');
    expect(normalizeToolIdentifier('mcp__aglit__p1_todo__mark_done')).toBe('p1_todo_mark_done');
    expect(normalizeToolIdentifier('mcp__aglit__p1_todo')).toBe('p1_todo');
  });

  it('canonicalizes tool identifiers safely', () => {
    expect(canonicalizeToolIdentifier('  P1_DESKTOP ')).toBe('p1_desktop');
    expect(canonicalizeToolIdentifier('')).toBe('');
  });

  it('detects visual interaction tools', () => {
    expect(isDesktopVisualInteractionTool('p1_desktop')).toBe(true);
    expect(isDesktopVisualInteractionTool('p1_desktop_click')).toBe(false);
  });

  it('resolves normalized tool id from execution record', () => {
    const execution = { toolName: 'P1_SYSTEM_WAIT' } as any;
    expect(resolveNormalizedToolId(execution)).toBe('p1_system_wait');
  });

  it('builds a stable tool execution key', () => {
    const withId = { id: 'tool-1' } as any;
    expect(resolveToolExecutionKey(withId, 'fallback')).toBe('tool-1');

    const withoutId = { toolName: 'p1_system_wait', timestamp: new Date(0) } as any;
    const key = resolveToolExecutionKey(withoutId, 'fallback');
    expect(key).toContain('fallback-p1_system_wait-0');
  });
});
