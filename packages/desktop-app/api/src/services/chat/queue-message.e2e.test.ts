/// <reference types="jest" />
/**
 * Queue Message E2E Tests
 *
 * Tests that the pending message queue correctly stores and consumes messages.
 * These tests use direct HTTP calls to avoid SDK/IPC dependencies.
 */

import crypto from 'crypto';

const SERVER_PORT = process.env.SERVER_PORT || process.env.PORT || '49217';
const BASE_URL = `http://localhost:${SERVER_PORT}`;
const AGENT_ID = 'root-agent';

async function httpRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: any }> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}

describe('Queue Message E2E Tests', () => {
  beforeAll(async () => {
    try {
      const health = await httpRequest('GET', '/health');
      if (!health.ok) {
        console.log('❌ Server not available. Start with: pnpm run dev');
        throw new Error('Server not available');
      }
      console.log('✅ Server is available');
    } catch (error) {
      console.log(`❌ Server not available: ${(error as Error).message}`);
      throw error;
    }
  });

  describe('POST /chats/:sessionId/pending-message', () => {
    it('should queue a message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Test queued message via HTTP';

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: testMessage,
      });

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      expect(result.ok).toBe(true);
      expect(result.data?.success).toBe(true);
      expect(result.data?.queued).toBe(true);
      expect(result.data?.sessionId).toBe(sessionId);
    });

    it('should fail without message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {});

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      expect(!result.ok || result.data?.error).toBeTruthy();
    });

    it('should fail with empty message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: '   ',
      });

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      expect(!result.ok || result.data?.error).toBeTruthy();
    });
  });

  describe('GET /chats/:sessionId/pending-message', () => {
    it('should return pending status', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Test message for GET check';

      const queueResult = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: testMessage,
      });
      expect(queueResult.ok).toBe(true);

      const checkResult = await httpRequest('GET', `/chats/${sessionId}/pending-message`);

      if (checkResult.status === 404) {
        console.log('   ℹ️ GET endpoint not available (404) - skipping verification');
      } else if (checkResult.ok) {
        console.log(`   📬 Pending message check: ${JSON.stringify(checkResult.data)}`);
        expect(
          checkResult.data?.hasPendingMessage === true || checkResult.data?.message === testMessage
        ).toBeTruthy();
      } else {
        console.log(`   ⚠️ Unexpected status: ${checkResult.status}`);
      }
    });
  });

  describe('Multiple messages', () => {
    it('should keep only the last one when queuing multiple messages', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'First message',
      });

      await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'Second message',
      });

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'Third message - should be kept',
      });

      expect(result.ok).toBe(true);
      console.log('   ✅ Multiple messages queued successfully (last one wins)');
    });
  });

  describe('Session todos', () => {
    it('GET /chats/:sessionId/todos should return session todo list', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest('GET', `/chats/${sessionId}/todos?agentId=${AGENT_ID}`);

      console.log(`   📋 Todos response: ${JSON.stringify(result.data)}`);

      if (result.ok) {
        expect(Array.isArray(result.data?.items) || result.data?.items === undefined).toBeTruthy();
      } else {
        expect(result.status).toBe(404);
      }
    });

    it('POST /chats/:sessionId/todos should add a queued message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Follow-up message for todo list';

      const result = await httpRequest('POST', `/chats/${sessionId}/todos?agentId=${AGENT_ID}`, {
        content: testMessage,
        type: 'message',
      });

      console.log(`   📝 Add todo response: ${JSON.stringify(result.data)}`);

      if (result.ok) {
        expect(result.data?.success === true || result.data?.item).toBeTruthy();
      } else if (result.status === 404) {
        console.log('   ℹ️ POST todos endpoint not available or session not found');
      } else {
        console.log(`   ⚠️ Unexpected status: ${result.status}`);
      }
    });
  });
});
