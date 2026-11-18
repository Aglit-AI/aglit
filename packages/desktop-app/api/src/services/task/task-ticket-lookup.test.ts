import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { container } from 'tsyringe';
import type { Task } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskTool } from '../tool/first-party-providers/system/tools/task-tool';
import { TaskService } from './task-service';

const owner = 'original-owner';
const timestamp = '2026-11-17T00:00:00.000Z';
function task(id: string, fields: Partial<Task> & { previousTicketIds?: string[] } = {}): Task {
  return {
    id, name: id, schemaVersion: 1, status: 'active', trigger: [], categories: [],
    createdAt: timestamp, updatedAt: timestamp,
    sequence: { tool: {
      id: 'list', type: 'call-tool', label: 'List tasks',
      config: { toolId: 'p1_task', employeeId: owner, arguments: { action: 'list' } },
    } },
    ...fields,
  } as Task;
}

function fixture(t: TestContext, tasks: Task[]) {
  const userDataPath = realpathSync(mkdtempSync(path.join(tmpdir(), 'aglit-task-ticket-')));
  t.after(() => rmSync(userDataPath, { recursive: true, force: true }));
  const records = new Map(tasks.map(task => ['task:' + task.id, task]));
  const storage = {
    userDataPath,
    async get(_database: string, key: string) { return records.get(key) ?? null; },
    async list() { return [...records.keys()]; },
    async entries() { return [...records]; },
  };
  const opened: string[] = [];
  const service: TaskService = Object.assign(Object.create(TaskService.prototype), {
    storageManager: storage,
    async openProjectChat(id: string) {
      opened.push(id);
      return records.get('task:' + id);
    },
    async listTaskRuns() { return []; },
  });
  return { service, opened, storage, tool: new TaskTool(service, {} as never) };
}

test('case-insensitive lookup prioritizes current tickets over stored previous tickets', async t => {
  const old = task('previous', { ticketId: 'TEAM-41', previousTicketIds: ['miki-9', ' Agle-2 '] });
  const current = task('current', { ticketId: 'MIKI-9' });
  const { service } = fixture(t, [old, current]);

  assert.equal((await service.getTaskForLifecycle('  MiKi-9  '))?.id, current.id);
  assert.equal((await service.resolveTaskByTicketId('  MiKi-9  '))?.id, current.id);
  assert.equal((await service.getTaskForLifecycle('agle-2'))?.id, old.id);
  assert.equal((await service.resolveTaskByTicketId('agle-2'))?.id, old.id);
  assert.equal(await service.getTaskForLifecycle('PREVIOUS'), null);
  assert.equal((await service.getTaskForLifecycle(old.id))?.ticketId, 'TEAM-41');
});

test('task continuation and project actions use the authenticated canonical task ID', async t => {
  const project = task('the-project', { kind: 'project', ticketId: 'TEAM-4', previousTicketIds: ['AGLE-8'] });
  const existing = task('the-task', { ticketId: 'TEAM-5', previousTicketIds: ['AGLE-9'], chatSessionId: 'ExactSession' });
  const { tool, opened, storage } = fixture(t, [project, existing]);
  container.registerInstance(FileStorageManager, storage as unknown as FileStorageManager);
  const context = { employeeId: owner, sessionId: 'caller' };
  const continueArgs = { action: 'continue', objective: 'Finish the task', send_follow_up: false };

  const continued = await tool.execute({ ...continueArgs, task_id: 'agle-9', session_id: 'ExactSession' }, context);
  assert.equal(continued.isError, false, JSON.stringify(continued.content));
  assert.equal(continued._meta?.result.decision, 'continued');
  assert.equal(continued._meta?.result.selectedTaskId, existing.id);
  assert.equal(continued._meta?.result.selectedTicketId, 'TEAM-5');
  assert.equal(continued._meta?.result.selectedChatSessionId, 'ExactSession');

  const wrongSession = await tool.execute({ ...continueArgs, task_id: 'agle-9', session_id: 'exactsession' }, context);
  assert.equal(wrongSession._meta?.result.decision, 'needs_review');
  const foreign = await tool.execute({ ...continueArgs, task_id: 'agle-9' }, { ...context, employeeId: 'peer' });
  assert.equal(foreign.isError, true);

  const openArgs = { action: 'open_project_chat', task_id: 'agle-8' };
  const projectChat = await tool.execute(openArgs, context);
  assert.equal(projectChat.isError, false, JSON.stringify(projectChat.content));
  assert.equal(projectChat._meta?.result.task.id, project.id);
  assert.equal((await tool.execute(openArgs, { ...context, employeeId: 'peer' })).isError, true);
  assert.deepEqual(opened, [project.id]);
});

test('SQLite exact task search prefers current tickets and then previous tickets above prose', t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec('CREATE TABLE task_board_catalogue_v2 (key TEXT PRIMARY KEY, description TEXT)');
  const run = require('../core/sqlite-task-list-index.cjs')(database);
  const snapshot = 'authorized-tasks';
  const historical = task('previous', { ticketId: 'TEAM-1', previousTicketIds: ['AGLE-8', 'MiKi-9'] });
  const current = task('current', { ticketId: 'MIKI-9' });
  const mention = task('note', { description: 'Check AGLE-8 when convenient' });
  const first = run({ snapshot, tasks: [historical, current, mention], query: { search: 'miki-9' } });
  assert.deepEqual(first.page.map((task: Task) => task.id), [current.id]);
  const old = run({ snapshot, query: { search: ' agle-8 ' } });
  assert.deepEqual(old.page.map((task: Task) => task.id), [historical.id]);
  const text = run({ snapshot, query: { search: 'when convenient' } });
  assert.deepEqual(text.page.map((task: Task) => task.id), [mention.id]);
});
