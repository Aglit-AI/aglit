/// <reference types="jest" />
/**
 * Hidden Sessions E2E Tests
 *
 * Tests that sessions from hidden/ephemeral agents (like voice-intent-classifier)
 * do NOT appear in the conversation history list.
 *
 * This verifies the fix for "CONVERSATION HIDDEN" appearing in recent conversations.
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

const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
const baseUrl = `http://localhost:${serverPort}`;

async function checkServerAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/health`);
    if (!response.ok) {
      return false;
    }
    return true;
  } catch (error) {
    return false;
  }
}

describe('Hidden Sessions E2E Tests', () => {
  let serverAvailable = false;
  beforeAll(async () => {
    serverAvailable = await checkServerAvailable();
    if (!serverAvailable) {
      console.log(`⚠️ Server not available at ${baseUrl} - skipping API checks`);
    }
  });

  describe('Agent directory checks', () => {
    it('should find agents directory', () => {
      expect(fs.existsSync(AGENTS_DIR)).toBe(true);
    });

    it('should have hidden: true flag on all voice-intent-classifier agents', () => {
      if (!fs.existsSync(AGENTS_DIR)) {
        throw new Error('Agents directory not found');
      }

      const agents = fs.readdirSync(AGENTS_DIR);
      const voiceClassifiers = agents.filter(a => a.startsWith('voice-intent-classifier-'));

      if (voiceClassifiers.length === 0) {
        console.log('   ℹ️ No voice-intent-classifier agents found (this is OK)');
        return;
      }

      const classifiersWithoutHiddenFlag: string[] = [];

      for (const agentId of voiceClassifiers) {
        const configPath = path.join(AGENTS_DIR, agentId, 'agent.json');
        if (fs.existsSync(configPath)) {
          try {
            const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            if (config.hidden !== true) {
              classifiersWithoutHiddenFlag.push(agentId);
            }
          } catch {
            classifiersWithoutHiddenFlag.push(agentId);
          }
        }
      }

      console.log(
        `   📊 Voice classifiers: ${voiceClassifiers.length}, missing hidden flag: ${classifiersWithoutHiddenFlag.length}`
      );

      expect(classifiersWithoutHiddenFlag).toEqual([]);
    });
  });

  describe('API response checks', () => {
    it('should NOT include voice-intent-classifier agents in conversation list', async () => {
      if (!serverAvailable) return;
      const response = await fetch(`${baseUrl}/chats/root-agent/history?limit=100`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });

      if (!response.ok) {
        console.log(`⚠️ History endpoint unavailable (${response.status}) - skipping`);
        return;
      }

      const data = await response.json();
      const conversations = data.conversations || data.sessions || [];

      console.log(`   📋 Conversations returned: ${conversations.length}`);

      // Check that no voice-intent-classifier agents appear
      const hiddenInList = conversations.filter(
        (c: any) =>
          c.agentId?.startsWith('voice-intent-classifier-') ||
          c.title?.includes('Voice Intent Classifier') ||
          c.title?.includes('HIDDEN')
      );

      if (hiddenInList.length > 0) {
        console.log('   ❌ Found hidden agents in conversation list:');
        hiddenInList.forEach((c: any) => {
          console.log(`     - ${c.agentId || c.title}`);
        });
      } else {
        console.log('   ✅ No hidden agents found in conversation list');
      }

      expect(hiddenInList.length).toBe(0);
    });

    it('should NOT include sessions with "hidden" in sessionId', async () => {
      if (!serverAvailable) return;
      const response = await fetch(`${baseUrl}/chats/root-agent/history?limit=100`, {
        method: 'GET',
      });

      if (!response.ok) {
        console.log(`⚠️ History endpoint unavailable (${response.status}) - skipping`);
        return;
      }

      const data = await response.json();
      const conversations = data.conversations || data.sessions || [];

      const hiddenSessions = conversations.filter((c: any) =>
        c.sessionId?.toLowerCase().includes('hidden')
      );

      if (hiddenSessions.length > 0) {
        console.log('   ❌ Found "hidden" sessions in list:');
        hiddenSessions.forEach((c: any) => console.log(`     - ${c.sessionId}`));
      } else {
        console.log('   ✅ No "hidden" sessions in conversation list');
      }

      expect(hiddenSessions.length).toBe(0);
    });
  });
});
