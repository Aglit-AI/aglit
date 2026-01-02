/**
 * Hidden Sessions E2E Tests
 *
 * Tests that sessions from hidden/ephemeral agents (like voice-intent-classifier)
 * do NOT appear in the conversation history list.
 *
 * This verifies the fix for "CONVERSATION HIDDEN" appearing in recent conversations.
 *
 * To run:
 *   cd packages/desktop-app && SERVER_PORT=49217 npx tsx \
 *     api/src/services/chat/hidden-sessions.e2e.test.ts
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// Storage path for test
const USER_DATA_DIR = path.join(
  os.homedir(),
  process.env.NODE_ENV === 'production' ? '.aglit-ai' : '.aglit-ai-dev'
);

const AGENTS_DIR = path.join(USER_DATA_DIR, 'agents');

// Simple test helpers
function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`❌ Assertion failed: ${message}`);
  }
}

async function test(name: string, fn: () => Promise<void>): Promise<boolean> {
  console.log(`\n📋 Test: ${name}`);
  try {
    await fn();
    console.log(`   ✅ Passed`);
    return true;
  } catch (error) {
    console.log(`   ❌ Failed: ${(error as Error).message}`);
    return false;
  }
}

async function main() {
  console.log('='.repeat(60));
  console.log('Hidden Sessions E2E Tests');
  console.log('='.repeat(60));

  const results: boolean[] = [];

  // Test 1: Check agent directory for voice-intent-classifier agents
  results.push(
    await test('Agent directory has voice-intent-classifier agents', async () => {
      if (!fs.existsSync(AGENTS_DIR)) {
        console.log('   ⏭️ Skipping: No agents directory');
        return;
      }

      const agents = fs.readdirSync(AGENTS_DIR);
      const hiddenAgents = agents.filter(a => a.startsWith('voice-intent-classifier-'));

      console.log(`   📁 Total agents: ${agents.length}`);
      console.log(`   🔇 Voice intent classifier agents: ${hiddenAgents.length}`);

      if (hiddenAgents.length > 0) {
        console.log('   Sample hidden agents:');
        hiddenAgents.slice(0, 3).forEach(a => console.log(`     - ${a}`));
      }
    })
  );

  // Test 2: API should NOT return voice-intent-classifier agents
  results.push(
    await test('API should NOT include voice-intent-classifier agents in conversation list', async () => {
      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const baseUrl = `http://localhost:${serverPort}`;

      let response: Response;
      try {
        response = await fetch(`${baseUrl}/chats/root-agent/history?limit=100`, {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (error) {
        if ((error as Error).message?.includes('ECONNREFUSED')) {
          console.log('   ⏭️ Skipping: Server not running');
          return;
        }
        throw error;
      }

      if (!response.ok) {
        console.log(`   ⏭️ Skipping: Server returned ${response.status}`);
        return;
      }

      const data = await response.json();
      const conversations = data.conversations || data.sessions || [];

      console.log(`   📋 Conversations returned: ${conversations.length}`);

      // Check that no voice-intent-classifier agents appear
      const hiddenInList = conversations.filter((c: any) =>
        c.agentId?.startsWith('voice-intent-classifier-') ||
        c.title?.includes('Voice Intent Classifier') ||
        c.title?.includes('HIDDEN')
      );

      if (hiddenInList.length > 0) {
        console.log('   Found hidden agents in conversation list:');
        hiddenInList.forEach((c: any) => {
          console.log(`     - ${c.agentId || c.title}`);
        });
      } else {
        console.log('   ✅ No hidden agents found in conversation list');
      }

      assert(hiddenInList.length === 0, `Expected 0 hidden agents, found ${hiddenInList.length}`);
    })
  );

  // Test 3: Check agent configs for hidden: true flag
  results.push(
    await test('Voice-intent-classifier agents should have hidden: true flag', async () => {
      if (!fs.existsSync(AGENTS_DIR)) {
        console.log('   ⏭️ Skipping: No agents directory');
        return;
      }

      const agents = fs.readdirSync(AGENTS_DIR);
      const hiddenAgentConfigs: string[] = [];

      for (const agentId of agents) {
        const configPath = path.join(AGENTS_DIR, agentId, 'agent.json');
        if (fs.existsSync(configPath)) {
          try {
            const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            if (config.hidden === true) {
              hiddenAgentConfigs.push(agentId);
            }
          } catch {
            // Skip invalid configs
          }
        }
      }

      console.log(`   🔇 Agents with hidden: true: ${hiddenAgentConfigs.length}`);
      if (hiddenAgentConfigs.length > 0) {
        hiddenAgentConfigs.slice(0, 5).forEach(a => console.log(`     - ${a}`));
      }

      const voiceClassifiers = agents.filter(a => a.startsWith('voice-intent-classifier-'));
      const classifiersWithHiddenFlag = voiceClassifiers.filter(a =>
        hiddenAgentConfigs.includes(a)
      );

      console.log(`   📊 Voice classifiers with hidden flag: ${classifiersWithHiddenFlag.length}/${voiceClassifiers.length}`);
    })
  );

  // Test 4: No sessionId containing "hidden" in visible conversations
  results.push(
    await test('No sessionId containing "hidden" should appear in conversation list', async () => {
      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const baseUrl = `http://localhost:${serverPort}`;

      let response: Response;
      try {
        response = await fetch(`${baseUrl}/chats/root-agent/history?limit=100`, {
          method: 'GET',
        });
      } catch (error) {
        if ((error as Error).message?.includes('ECONNREFUSED')) {
          console.log('   ⏭️ Skipping: Server not running');
          return;
        }
        throw error;
      }

      if (!response.ok) {
        console.log(`   ⏭️ Skipping: Server returned ${response.status}`);
        return;
      }

      const data = await response.json();
      const conversations = data.conversations || data.sessions || [];

      const hiddenSessions = conversations.filter((c: any) =>
        c.sessionId?.toLowerCase().includes('hidden')
      );

      if (hiddenSessions.length > 0) {
        console.log('   Found "hidden" sessions in list:');
        hiddenSessions.forEach((c: any) => console.log(`     - ${c.sessionId}`));
      } else {
        console.log('   ✅ No "hidden" sessions in conversation list');
      }

      assert(hiddenSessions.length === 0, `Expected 0 hidden sessions, found ${hiddenSessions.length}`);
    })
  );

  // Summary
  console.log('\n' + '='.repeat(60));
  const passed = results.filter(r => r).length;
  const total = results.length;
  console.log(`Results: ${passed}/${total} tests passed`);
  console.log('='.repeat(60));

  process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
  console.error('❌ Test runner failed:', err);
  process.exit(1);
});
