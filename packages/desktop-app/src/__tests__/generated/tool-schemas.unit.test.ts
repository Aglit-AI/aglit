/**
 * Tests for the auto-generated tool schema types
 *
 * These tests verify:
 * 1. Discriminated union types work correctly with action/operation narrowing
 * 2. InferToolOutput correctly narrows output types based on input action
 * 3. Tool type map entries are correct
 */
import type {
  TypedToolId,
  ToolInput,
  ToolOutput,
  InferToolOutput,
  P1SystemAgent_ListInput,
  P1SystemAgent_CreateInput,
  P1SystemAgent_ListOutput,
  P1SystemAgent_CreateOutput,
  P1SystemAgentInput,
  P1SystemAgentOutput,
} from '@aglit-ai/types';

// =============================================================================
// Type-level tests (compile-time checks)
// =============================================================================

// Helper type to check if two types are equal
type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? true
  : false;

// Helper to assert type equality at compile time
type AssertEqual<A, B> = IsEqual<A, B> extends true ? true : never;

// =============================================================================
// Test 1: TypedToolId includes expected tools
// =============================================================================

// Verify p1_system_agent is in TypedToolId
const _testTypedToolId: AssertEqual<
  'p1_system_agent' extends TypedToolId ? true : false,
  true
> = true;

// =============================================================================
// Test 2: ToolInput returns correct discriminated union
// =============================================================================

// P1SystemAgentInput should be a union of all action variants
type TestAgentInput = ToolInput<'p1_system_agent'>;

// The union should include both list and create variants
type TestHasListAction = AssertEqual<
  P1SystemAgent_ListInput extends TestAgentInput ? true : false,
  true
>;
const _testHasListAction: TestHasListAction = true;

type TestHasCreateAction = AssertEqual<
  P1SystemAgent_CreateInput extends TestAgentInput ? true : false,
  true
>;
const _testHasCreateAction: TestHasCreateAction = true;

// =============================================================================
// Test 3: ToolOutput returns correct discriminated union
// =============================================================================

// P1SystemAgentOutput should be a union of all operation variants
type TestAgentOutput = ToolOutput<'p1_system_agent'>;

// The union should include both list and create output variants
type TestHasListOutput = AssertEqual<
  P1SystemAgent_ListOutput extends TestAgentOutput ? true : false,
  true
>;
const _testHasListOutput: TestHasListOutput = true;

type TestHasCreateOutput = AssertEqual<
  P1SystemAgent_CreateOutput extends TestAgentOutput ? true : false,
  true
>;
const _testHasCreateOutput: TestHasCreateOutput = true;

// =============================================================================
// Test 4: InferToolOutput narrows based on action
// =============================================================================

// When action is 'list', output should be narrowed to ListOutput
type InferredListOutput = InferToolOutput<'p1_system_agent', P1SystemAgent_ListInput>;

// The inferred type should have operation: 'list'
type TestListOutputHasOperation = InferredListOutput extends { operation: 'list' }
  ? true
  : false;
const _testListOutputHasOperation: AssertEqual<TestListOutputHasOperation, true> = true;

// The inferred type should have 'agents' property (optional in schema)
type TestListOutputHasAgents = 'agents' extends keyof InferredListOutput ? true : false;
const _testListOutputHasAgents: AssertEqual<TestListOutputHasAgents, true> = true;

// When action is 'create', output should be narrowed to CreateOutput
type InferredCreateOutput = InferToolOutput<'p1_system_agent', P1SystemAgent_CreateInput>;

// The inferred type should have operation: 'create'
type TestCreateOutputHasOperation = InferredCreateOutput extends { operation: 'create' }
  ? true
  : false;
const _testCreateOutputHasOperation: AssertEqual<TestCreateOutputHasOperation, true> = true;

// The inferred type should have 'agentId' property
type TestCreateOutputHasAgentId = 'agentId' extends keyof InferredCreateOutput ? true : false;
const _testCreateOutputHasAgentId: AssertEqual<TestCreateOutputHasAgentId, true> = true;

// =============================================================================
// Test 5: Discriminated union inputs have correct action literals
// =============================================================================

// P1SystemAgent_ListInput should have action: 'list'
type TestListInputAction = P1SystemAgent_ListInput['action'];
const _testListInputAction: AssertEqual<TestListInputAction, 'list'> = true;

// P1SystemAgent_CreateInput should have action: 'create'
type TestCreateInputAction = P1SystemAgent_CreateInput['action'];
const _testCreateInputAction: AssertEqual<TestCreateInputAction, 'create'> = true;

// =============================================================================
// Test 6: Discriminated union outputs have correct operation literals
// =============================================================================

// P1SystemAgent_ListOutput should have operation: 'list'
type TestListOutputOperation = P1SystemAgent_ListOutput['operation'];
const _testListOutputOperation: AssertEqual<TestListOutputOperation, 'list'> = true;

// P1SystemAgent_CreateOutput should have operation: 'create'
type TestCreateOutputOperation = P1SystemAgent_CreateOutput['operation'];
const _testCreateOutputOperation: AssertEqual<TestCreateOutputOperation, 'create'> = true;

// =============================================================================
// Test 7: Outputs have success discriminator
// =============================================================================

// P1SystemAgent_ListOutput should have success: true
type TestListOutputSuccess = P1SystemAgent_ListOutput['success'];
const _testListOutputSuccess: AssertEqual<TestListOutputSuccess, true> = true;

// P1SystemAgent_CreateOutput should have success: true
type TestCreateOutputSuccess = P1SystemAgent_CreateOutput['success'];
const _testCreateOutputSuccess: AssertEqual<TestCreateOutputSuccess, true> = true;

// =============================================================================
// Runtime tests (verify type definitions don't break at runtime)
// =============================================================================

describe('Tool Schema Types', () => {
  describe('TypedToolId', () => {
    it('should include p1_system_agent', () => {
      const toolId: TypedToolId = 'p1_system_agent';
      expect(toolId).toBe('p1_system_agent');
    });

    it('should include p1_system_task', () => {
      const toolId: TypedToolId = 'p1_system_task';
      expect(toolId).toBe('p1_system_task');
    });

    it('should include p1_system_tool', () => {
      const toolId: TypedToolId = 'p1_system_tool';
      expect(toolId).toBe('p1_system_tool');
    });
  });

  describe('ToolInput discriminated union', () => {
    it('should allow list action', () => {
      const input: P1SystemAgentInput = { action: 'list' };
      expect(input.action).toBe('list');
    });

    it('should allow create action with required fields', () => {
      const input: P1SystemAgentInput = {
        action: 'create',
        name: 'Test Agent',
        systemPrompt: 'Test prompt',
      };
      expect(input.action).toBe('create');
    });

    it('should allow update action with agentId', () => {
      const input: P1SystemAgentInput = {
        action: 'update',
        agentId: 'test-id',
        name: 'Updated Name',
      };
      expect(input.action).toBe('update');
    });
  });

  describe('ToolOutput discriminated union', () => {
    it('should narrow list output correctly', () => {
      const output: P1SystemAgentOutput = {
        success: true,
        operation: 'list',
        agents: [],
      };

      if (output.success && 'operation' in output && output.operation === 'list') {
        // TypeScript should know agents is available here
        expect(output.agents).toBeDefined();
      }
    });

    it('should narrow create output correctly', () => {
      const output: P1SystemAgentOutput = {
        success: true,
        operation: 'create',
        agentId: 'test-id',
        config: { id: 'test', name: 'Test' },
      };

      if (output.success && 'operation' in output && output.operation === 'create') {
        // TypeScript should know agentId is available here
        expect(output.agentId).toBeDefined();
      }
    });

    it('should handle error output correctly', () => {
      const output: P1SystemAgentOutput = {
        success: false,
        error: 'Something went wrong',
      };

      if (!output.success) {
        // TypeScript should know error is available here
        expect(output.error).toBe('Something went wrong');
      }
    });
  });

  describe('InferToolOutput', () => {
    it('should return narrowed type when action is literal', () => {
      // This is a compile-time check - if it compiles, the type is correct
      const input = { action: 'list' as const };
      type Expected = InferToolOutput<'p1_system_agent', typeof input>;

      // Verify the type has agents property and success field
      const output: Expected = { success: true, operation: 'list', agents: [] };
      expect(output.agents).toEqual([]);
      expect(output.success).toBe(true);
    });
  });
});

// Export to ensure this is treated as a module
export {};
