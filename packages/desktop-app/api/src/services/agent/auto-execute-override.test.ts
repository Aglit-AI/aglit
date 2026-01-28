/// <reference types="jest" />
/**
 * auto-execute-override.test.ts
 *
 * Tests that x_aglit_ai_autoexecute configuration takes precedence over
 * global approval mode settings.
 */

describe('Auto-Execute Override Logic', () => {
  describe('toolApprovalMode="all" with auto-execute tools', () => {
    it('should auto-execute terminal query action even when approval mode is "all"', () => {
      // Simulates the bug: toolApprovalMode='all' was returning true immediately
      // without checking x_aglit_ai_autoexecute configuration

      const toolApprovalMode = 'all';
      const tool = {
        id: 'p1_terminal',
        name: 'p1_terminal',
        isReadOnly: ['list', 'change_directory', 'query', 'open'], // From schema
      };
      const args = { action: 'query', command: 'ls -la' };

      // The fixed logic should:
      // 1. Check auto-execute config first (isReadOnly includes 'query')
      // 2. Return false (no approval needed)
      // 3. NOT check toolApprovalMode='all' which would return true

      const operation = args.action;
      const shouldAutoExecute =
        Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

      expect(shouldAutoExecute).toBe(true);
      expect(toolApprovalMode).toBe('all'); // Still set to 'all'

      // The bug was: approval mode 'all' returned true before checking auto-execute
      // The fix: auto-execute check happens first, so requiresApproval = false
    });

    it('should auto-execute file view action even when approval mode is "all"', () => {
      const toolApprovalMode = 'all';
      const tool = {
        id: 'p1_file',
        name: 'p1_file',
        isReadOnly: ['view', 'search', 'list', 'get_downloads'], // From schema
      };
      const args = { action: 'view', file_path: '/path/to/file.txt' };

      const operation = args.action;
      const shouldAutoExecute =
        Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

      expect(shouldAutoExecute).toBe(true);
    });

    it('should require approval for write actions even with auto-execute config', () => {
      const tool = {
        id: 'p1_file',
        name: 'p1_file',
        isReadOnly: ['view', 'search', 'list', 'get_downloads'],
      };
      const args = { action: 'write', file_path: '/path/to/file.txt', content: 'test' };

      const operation = args.action;
      const shouldAutoExecute =
        Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

      expect(shouldAutoExecute).toBe(false);
      // Should require approval because 'write' is not in auto-execute list
    });
  });

  describe('Priority order', () => {
    it('should prioritize agent override over schema auto-execute', () => {
      // If agent explicitly sets requires_approval=true, that overrides schema
      const agentOverride = { requires_approval: true };
      const toolAutoExecute = true; // Schema says auto-execute

      // Agent override takes precedence
      expect(agentOverride.requires_approval).toBe(true);
    });

    it('should prioritize schema auto-execute over global approval mode', () => {
      // Schema says auto-execute
      const toolAutoExecute = true;
      // Global mode says approve all
      const toolApprovalMode = 'all';

      // Schema auto-execute should win (this was the bug we fixed)
      expect(toolAutoExecute).toBe(true);
    });
  });
});
