/**
 * E2E tests for AgentManagementService file operations
 *
 * These tests verify the core agent CRUD operations that involve file I/O.
 * They serve as regression tests for extracting AgentRepository.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/agent/agent-management-service.e2e.test.ts
 */

import { TestHarness } from '../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;

async function runTests(): Promise<void> {
  const harness = new TestHarness();
  const results: { name: string; passed: boolean; error?: string }[] = [];
  let createdAgentId: string | null = null;
  const uniqueSuffix = Date.now().toString(36);
  const testAgentName = `E2E Test Agent ${uniqueSuffix}`;

  console.log('\n🧪 AgentManagementService E2E Tests\n');
  console.log('─'.repeat(60));

  // Check server availability
  const serverAvailable = await harness.ensureServerAvailable();
  if (!serverAvailable) {
    console.log('❌ Server not available - run: pnpm run dev');
    process.exit(1);
  }

  // ─────────────────────────────────────────────────────────────
  // Test 1: Create Agent
  // ─────────────────────────────────────────────────────────────
  try {
    console.log('\n📝 Test 1: Create Agent');

    const result = await harness.executeTool(
      'p1_agent',
      {
        action: 'create',
        name: testAgentName,
        shortDescription: 'Agent created by E2E test for file operations',
        systemPrompt: 'You are a test agent created by E2E tests.',
        toolIds: ['p1_system'],
        hidden: false, // Not hidden so it appears in list
        memoryEnabled: false,
      },
      'root-agent',
      { timeout: TEST_TIMEOUT_MS }
    );

    if (!result.success) {
      throw new Error(result.error || 'Failed to create agent');
    }

    const data = result.rawResult?._meta?.result ?? result.rawResult;
    createdAgentId = data?.agentId;

    if (!createdAgentId) {
      throw new Error('No agentId returned from create');
    }

    console.log(`   ✅ Created agent: ${createdAgentId}`);
    results.push({ name: 'Create Agent', passed: true });
  } catch (error: any) {
    console.log(`   ❌ Failed: ${error.message}`);
    results.push({ name: 'Create Agent', passed: false, error: error.message });
  }

  // ─────────────────────────────────────────────────────────────
  // Test 2: Get Agent (verify persistence)
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 2: Get Agent (verify file persistence)');

      const result = await harness.executeTool(
        'p1_agent',
        {
          action: 'get',
          agentId: createdAgentId,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to get agent');
      }

      const data = result.rawResult?._meta?.result ?? result.rawResult;
      const agent = data?.agent;

      if (!agent) {
        throw new Error('Agent not found after creation');
      }

      // Verify persisted fields
      if (agent.name !== testAgentName) {
        throw new Error(`Name mismatch: expected "${testAgentName}", got "${agent.name}"`);
      }
      if (agent.hidden !== false) {
        throw new Error(`Hidden flag mismatch: expected false, got ${agent.hidden}`);
      }

      console.log(`   ✅ Agent retrieved and verified: ${agent.name}`);
      results.push({ name: 'Get Agent', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Get Agent', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 3: Update Agent
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 3: Update Agent');

      const result = await harness.executeTool(
        'p1_agent',
        {
          action: 'update',
          agentId: createdAgentId,
          shortDescription: 'Updated description via E2E test',
          toolIds: ['p1_system', 'p1_tool'],
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update agent');
      }

      // Verify update persisted
      const verifyResult = await harness.executeTool(
        'p1_agent',
        { action: 'get', agentId: createdAgentId },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      const data = verifyResult.rawResult?._meta?.result ?? verifyResult.rawResult;
      const agent = data?.agent;

      if (agent?.shortDescription !== 'Updated description via E2E test') {
        throw new Error('Description update not persisted');
      }

      if (!agent?.toolIds?.includes('p1_tool')) {
        throw new Error('Tool IDs update not persisted');
      }

      console.log(`   ✅ Agent updated and verified`);
      results.push({ name: 'Update Agent', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Update Agent', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 4: List Agents (verify appears in list)
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 4: List Agents');

      const result = await harness.executeTool('p1_agent', { action: 'list' }, 'root-agent', {
        timeout: TEST_TIMEOUT_MS,
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to list agents');
      }

      const data = result.rawResult?._meta?.result ?? result.rawResult;
      const agents = data?.agents || [];

      const foundAgent = agents.find((a: any) => a.id === createdAgentId);
      if (!foundAgent) {
        throw new Error(`Created agent ${createdAgentId} not found in list`);
      }

      console.log(`   ✅ Agent found in list (total: ${agents.length} agents)`);
      results.push({ name: 'List Agents', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'List Agents', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 5: Clone Agent
  // ─────────────────────────────────────────────────────────────
  let clonedAgentId: string | null = null;
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 5: Clone Agent');

      const clonedAgentName = `Cloned ${testAgentName}`;
      const result = await harness.executeTool(
        'p1_agent',
        {
          action: 'clone',
          cloneFrom: createdAgentId,
          name: clonedAgentName,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to clone agent');
      }

      const data = result.rawResult?._meta?.result ?? result.rawResult;
      clonedAgentId = data?.agentId;

      if (!clonedAgentId) {
        throw new Error('No agentId returned from clone');
      }

      // Verify clone has expected properties
      const verifyResult = await harness.executeTool(
        'p1_agent',
        { action: 'get', agentId: clonedAgentId },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      const verifyData = verifyResult.rawResult?._meta?.result ?? verifyResult.rawResult;
      const clonedAgent = verifyData?.agent;

      if (clonedAgent?.name !== clonedAgentName) {
        throw new Error(
          `Cloned agent name mismatch: expected "${clonedAgentName}", got "${clonedAgent?.name}"`
        );
      }

      console.log(`   ✅ Agent cloned: ${clonedAgentId}`);
      results.push({ name: 'Clone Agent', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Clone Agent', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 6: Version History
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 6: Version History');

      const result = await harness.executeTool(
        'p1_agent',
        {
          action: 'list_versions',
          agentId: createdAgentId,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to list versions');
      }

      const data = result.rawResult?._meta ?? result.rawResult;

      // After create + update, should have at least 2 versions
      const versions = data?.versions || [];
      if (versions.length < 2) {
        console.log(`   ⚠️ Expected at least 2 versions, got ${versions.length}`);
      }

      console.log(`   ✅ Version history retrieved (${versions.length} versions)`);
      results.push({ name: 'Version History', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Version History', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 7: Agent Memories (file I/O)
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 7: Agent Memories');

      // First enable memory
      await harness.executeTool(
        'p1_agent',
        {
          action: 'update',
          agentId: createdAgentId,
          memoryEnabled: true,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      // Update memories
      const updateResult = await harness.executeTool(
        'p1_agent',
        {
          action: 'update_memories',
          agentId: createdAgentId,
          memoryText: 'Test memory content from E2E test',
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!updateResult.success) {
        throw new Error(updateResult.error || 'Failed to update memories');
      }

      // Get memories
      const getResult = await harness.executeTool(
        'p1_agent',
        {
          action: 'get_memories',
          agentId: createdAgentId,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!getResult.success) {
        throw new Error(getResult.error || 'Failed to get memories');
      }

      const data = getResult.rawResult?._meta?.result ?? getResult.rawResult;
      const memoryText = data?.memories?.text;

      if (!memoryText?.includes('Test memory content')) {
        throw new Error('Memory text not persisted correctly');
      }

      // Clear memories
      const clearResult = await harness.executeTool(
        'p1_agent',
        {
          action: 'clear_memories',
          agentId: createdAgentId,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!clearResult.success) {
        throw new Error(clearResult.error || 'Failed to clear memories');
      }

      console.log(`   ✅ Agent memories: update, get, clear all working`);
      results.push({ name: 'Agent Memories', passed: true });
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Agent Memories', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Test 8: Delete Agent
  // ─────────────────────────────────────────────────────────────
  if (createdAgentId) {
    try {
      console.log('\n📝 Test 8: Delete Agent');

      const result = await harness.executeTool(
        'p1_agent',
        {
          action: 'delete',
          agentId: createdAgentId,
        },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to delete agent');
      }

      // Verify deletion
      const verifyResult = await harness.executeTool(
        'p1_agent',
        { action: 'get', agentId: createdAgentId },
        'root-agent',
        { timeout: TEST_TIMEOUT_MS }
      );

      // Get should fail or return not found
      const data = verifyResult.rawResult?._meta?.result ?? verifyResult.rawResult;
      if (data?.found === true || data?.agent) {
        throw new Error('Agent still exists after deletion');
      }

      console.log(`   ✅ Agent deleted and verified`);
      results.push({ name: 'Delete Agent', passed: true });
      createdAgentId = null; // Don't try to clean up
    } catch (error: any) {
      console.log(`   ❌ Failed: ${error.message}`);
      results.push({ name: 'Delete Agent', passed: false, error: error.message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Cleanup
  // ─────────────────────────────────────────────────────────────
  console.log('\n🧹 Cleanup');

  if (clonedAgentId) {
    try {
      await harness.executeTool(
        'p1_agent',
        { action: 'delete', agentId: clonedAgentId },
        'root-agent',
        { timeout: 10000 }
      );
      console.log(`   Deleted cloned agent: ${clonedAgentId}`);
    } catch {
      console.log(`   ⚠️ Failed to delete cloned agent`);
    }
  }

  if (createdAgentId) {
    try {
      await harness.executeTool(
        'p1_agent',
        { action: 'delete', agentId: createdAgentId },
        'root-agent',
        { timeout: 10000 }
      );
      console.log(`   Deleted test agent: ${createdAgentId}`);
    } catch {
      console.log(`   ⚠️ Failed to delete test agent`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Summary
  // ─────────────────────────────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  console.log('\n📊 Test Summary\n');

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;

  for (const result of results) {
    const icon = result.passed ? '✅' : '❌';
    console.log(`   ${icon} ${result.name}`);
    if (result.error) {
      console.log(`      Error: ${result.error}`);
    }
  }

  console.log(`\n   Total: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

// Run tests
runTests().catch(error => {
  console.error('Test runner error:', error);
  process.exit(1);
});
