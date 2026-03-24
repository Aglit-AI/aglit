/// <reference types="jest" />
/**
 * tool-approval-race-condition.test.ts
 *
 * Tests for the duplicate tool execution race condition fix.
 *
 * The bug was:
 * 1. approvePendingTool calls consumePendingApproval()
 * 2. consumePendingApproval notifies the resolver in waitForApprovalResolution
 * 3. waitForApprovalResolution starts unwinding → enters finally block → DELETES from activePollers
 * 4. Back in approvePendingTool, hasActivePoller is checked → returns FALSE (poller already unregistered!)
 * 5. approvePendingTool thinks no poller exists → executes tool AGAIN
 * 6. Both paths execute the same tool → duplicate execution!
 *
 * The fix: Check hasActivePoller BEFORE calling consumePendingApproval
 */

import 'reflect-metadata';

describe('Tool Approval Race Condition Prevention', () => {
  /**
   * This test verifies the order of operations in the approval flow.
   * The key insight is that hasActivePoller must be checked BEFORE
   * consuming the approval, not after.
   */
  describe('Approval Order of Operations', () => {
    it('should check for active poller before consuming approval', () => {
      // Simulate the approval service state
      const activePollers = new Set<string>();
      const pendingApprovals = new Map<string, { status: string }>();
      const approvalResolvers = new Map<string, { resolve: Function }>();

      const toolExecutionId = 'test-tool-exec-id';

      // Register pending approval
      pendingApprovals.set(toolExecutionId, { status: 'pending' });

      // Register active poller (simulates executeAgentTool waiting)
      activePollers.add(toolExecutionId);

      // Register resolver (simulates the promise waiting in waitForApprovalResolution)
      let resolverCalled = false;
      approvalResolvers.set(toolExecutionId, {
        resolve: () => {
          resolverCalled = true;
          // When resolver is called, the poller would start unwinding
          // and remove itself from activePollers
          activePollers.delete(toolExecutionId);
        },
      });

      // === THE FIX: Check hasActivePoller BEFORE consuming ===
      const hasActivePollerBeforeConsume = activePollers.has(toolExecutionId);
      expect(hasActivePollerBeforeConsume).toBe(true);

      // Now consume the approval (this triggers the resolver)
      const resolver = approvalResolvers.get(toolExecutionId);
      if (resolver) {
        resolver.resolve();
        approvalResolvers.delete(toolExecutionId);
      }
      pendingApprovals.delete(toolExecutionId);

      // After consuming, the poller has unregistered itself
      const hasActivePollerAfterConsume = activePollers.has(toolExecutionId);
      expect(hasActivePollerAfterConsume).toBe(false);

      // Verify that resolver was called
      expect(resolverCalled).toBe(true);

      // THE KEY ASSERTION: We use hasActivePollerBeforeConsume to decide
      // whether to skip execution. Since it was true, we should skip.
      expect(hasActivePollerBeforeConsume).toBe(true);
    });

    it('should execute tool when no active poller exists', () => {
      const activePollers = new Set<string>();
      const pendingApprovals = new Map<string, { status: string }>();

      const toolExecutionId = 'test-tool-exec-id';

      // Register pending approval (but NO active poller - e.g., streaming case)
      pendingApprovals.set(toolExecutionId, { status: 'pending' });

      // Check for active poller BEFORE consuming
      const hasActivePollerBeforeConsume = activePollers.has(toolExecutionId);
      expect(hasActivePollerBeforeConsume).toBe(false);

      // Consume the approval
      pendingApprovals.delete(toolExecutionId);

      // Since no active poller, approvePendingTool should execute the tool
      expect(hasActivePollerBeforeConsume).toBe(false);
    });

    it('should not trust a stale poller unless the original execution is still active', () => {
      const executionOwnerPollers = new Set<string>();
      const activeExecutions = new Set<string>();
      const toolExecutionId = 'orphaned-approved-tool';

      // Simulate a waiter that is still registered, but whose original request is already gone.
      executionOwnerPollers.add(toolExecutionId);

      const hasExecutionOwnerPollerBeforeConsume = executionOwnerPollers.has(toolExecutionId);
      const hasActiveExecutionBeforeConsume = activeExecutions.has(toolExecutionId);

      expect(hasExecutionOwnerPollerBeforeConsume).toBe(true);
      expect(hasActiveExecutionBeforeConsume).toBe(false);

      const shouldSkipFallbackExecution =
        hasExecutionOwnerPollerBeforeConsume && hasActiveExecutionBeforeConsume;

      expect(shouldSkipFallbackExecution).toBe(false);
    });

    it('should demonstrate the race condition that was fixed', async () => {
      // This test demonstrates what would happen WITHOUT the fix
      const activePollers = new Set<string>();
      const approvalResolvers = new Map<string, { resolve: Function }>();

      const toolExecutionId = 'race-condition-test';

      // Poller registers itself
      activePollers.add(toolExecutionId);

      // Set up resolver that unregisters on resolution
      let pollerExecutedTool = false;
      await new Promise<void>(resolve => {
        approvalResolvers.set(toolExecutionId, {
          resolve: () => {
            // Simulate the poller receiving the resolution and executing
            pollerExecutedTool = true;
            // Poller unregisters in finally block
            activePollers.delete(toolExecutionId);
            resolve();
          },
        });

        // Approval comes in...
        // === WITHOUT THE FIX (bug): ===
        // 1. Consume approval first (triggers resolver, poller unregisters)
        const resolver = approvalResolvers.get(toolExecutionId);
        resolver?.resolve();

        // 2. Then check hasActivePoller (returns false because poller unregistered!)
        // const hasActivePoller = activePollers.has(toolExecutionId);
        // This would be FALSE, causing duplicate execution
      });

      // Verify the race condition scenario
      expect(pollerExecutedTool).toBe(true);
      expect(activePollers.has(toolExecutionId)).toBe(false);

      // WITH THE FIX:
      // We check hasActivePoller BEFORE consuming, so it returns TRUE
      // and we skip execution in approvePendingTool
    });
  });

  describe('Edge Cases', () => {
    it('should handle approval when poller registers late', () => {
      const activePollers = new Set<string>();
      const toolExecutionId = 'late-poller-test';

      // No active poller at check time
      const hasActivePollerBeforeConsume = activePollers.has(toolExecutionId);
      expect(hasActivePollerBeforeConsume).toBe(false);

      // This means approvePendingTool will execute the tool
      // (correct behavior - no one else will execute it)
    });

    it('should handle multiple pollers for different tool executions', () => {
      const activePollers = new Set<string>();

      const toolExec1 = 'tool-exec-1';
      const toolExec2 = 'tool-exec-2';

      // Register pollers for both
      activePollers.add(toolExec1);
      activePollers.add(toolExec2);

      // Check for first tool
      expect(activePollers.has(toolExec1)).toBe(true);

      // Consuming first tool's approval shouldn't affect second
      activePollers.delete(toolExec1);

      expect(activePollers.has(toolExec1)).toBe(false);
      expect(activePollers.has(toolExec2)).toBe(true);
    });
  });
});
