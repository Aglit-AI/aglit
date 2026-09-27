import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Task, TaskRun } from '@aglit-ai/types';
import { adoptEmployeeTaskSessionTicket } from './employee-task-session-ticket';
import { writeSessionConfigFile } from '../chat/session-config-utils';

const task = {
  id: 'et-original',
  ticketId: 'AGLE-35',
  ticketNumber: 35,
  workspaceId: 'workspace',
  delegatedExecution: { role: 'employee', employeeAgentId: 'employee-agent' },
} as Task;
const run = { id: 'original-run', taskId: task.id, chatSessionId: 'original-session' } as TaskRun;

test('canonical adoption updates existing scoped and legacy headers while preserving draft and native identity', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'employee-ticket-'));
  try {
    const files = [
      path.join(root, 'agents/employee-agent/sessions/original-session/session-config.json'),
      path.join(root, 'sessions/original-session/session-config.json'),
    ];
    const messagesPath = path.join(root, 'agents/employee-agent/sessions/original-session/conversation.jsonl');
    const messages = '{"role":"user","content":"Original request"}\n{"role":"assistant","content":"Acknowledged follow-up"}\n';
    await fs.mkdir(path.dirname(messagesPath), { recursive: true });
    await fs.writeFile(messagesPath, messages);
    const original = {
      taskId: task.id,
      agentId: 'employee-agent',
      workspaceId: task.workspaceId,
      taskRunId: run.id,
      sessionId: run.chatSessionId,
      ticketId: 'AGLE-1',
      ticketNumber: 1,
      nativeThreadId: 'original-native-thread',
      draft: 'Preserve my draft',
      title: 'My title',
      titleSource: 'user',
    };
    for (const file of files) await writeSessionConfigFile(file, original);
    const pendingDraft = writeSessionConfigFile(files[0], { ...original, draft: 'Latest draft' });
    const adoption = adoptEmployeeTaskSessionTicket(root, task, [run]);
    await pendingDraft;
    assert.deepEqual(await adoption, [run.chatSessionId]);
    for (const [index, file] of files.entries()) {
      const config = JSON.parse(await fs.readFile(file, 'utf8'));
      assert.equal(config.ticketId, 'AGLE-35');
      assert.equal(config.ticketNumber, 35);
      assert.equal(config.taskRunId, run.id);
      assert.equal(config.sessionId, run.chatSessionId);
      assert.equal(config.taskId, task.id);
      assert.equal(config.nativeThreadId, original.nativeThreadId);
      assert.equal(config.title, original.title);
      assert.equal(config.draft, index === 0 ? 'Latest draft' : original.draft);
    }
    const before = await fs.readFile(files[0], 'utf8');
    assert.deepEqual(await adoptEmployeeTaskSessionTicket(root, task, [run]), []);
    assert.equal(await fs.readFile(files[0], 'utf8'), before);
    assert.equal(await fs.readFile(messagesPath, 'utf8'), messages);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('canonical adoption never creates a session or alters another task, run, agent or workspace binding', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'employee-ticket-scope-'));
  try {
    assert.deepEqual(await adoptEmployeeTaskSessionTicket(root, task, [run]), []);
    assert.deepEqual(await fs.readdir(root), []);
    const file = path.join(
      root,
      'agents/employee-agent/sessions/original-session/session-config.json'
    );
    for (const mismatch of [
      { taskId: 'other-task' },
      { taskRunId: 'other-run' },
      { sessionId: 'other-session' },
      { agentId: 'other-agent' },
      { workspaceId: 'other-workspace' },
    ]) {
      const config = {
        taskId: task.id,
        taskRunId: run.id,
        agentId: 'employee-agent',
        workspaceId: task.workspaceId,
        ticketId: 'AGLE-1',
        ...mismatch,
      };
      await writeSessionConfigFile(file, config);
      const before = await fs.readFile(file, 'utf8');
      assert.deepEqual(await adoptEmployeeTaskSessionTicket(root, task, [run]), []);
      assert.equal(await fs.readFile(file, 'utf8'), before);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
