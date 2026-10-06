import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { container } from 'tsyringe';

Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});

import {
  employeeTaskIdFromResolvedTask,
  resolveEmployeeTaskReceiptId,
} from './employee-task-dispatch';

describe('employeeTaskIdFromResolvedTask', () => {
  const receipt = `et-${'a'.repeat(40)}`;

  it('keeps an explicit et- receipt id', () => {
    expect(employeeTaskIdFromResolvedTask(receipt, { id: 'uuid' })).toBe(receipt);
  });

  it('uses delegatedExecution.taskId for AGLI tickets and manager UUIDs', () => {
    expect(
      employeeTaskIdFromResolvedTask('AGLI-100', {
        id: 'd25df3fe-7e4a-4026-a01a-ded085dc0b97',
        ticketId: 'AGLI-100',
        delegatedExecution: { taskId: receipt },
      })
    ).toBe(receipt);
  });

  it('uses the task id when the canonical record is already the et- receipt', () => {
    expect(employeeTaskIdFromResolvedTask('AGLI-100', { id: receipt, ticketId: 'AGLI-100' })).toBe(
      receipt
    );
  });

  it('returns null when the task is local and has no employee receipt', () => {
    expect(
      employeeTaskIdFromResolvedTask('AGLI-35', {
        id: 'd25df3fe-7e4a-4026-a01a-ded085dc0b97',
        ticketId: 'AGLI-35',
      })
    ).toBeNull();
  });

  it('resolves a canonical delegated UUID without requiring an et prefix', () => {
    const taskId = '04d5773e-972c-4d0c-af4a-b749a3669815';
    expect(employeeTaskIdFromResolvedTask('AGLI-102', {
      id: taskId, delegatedExecution: { taskId },
    })).toBe(taskId);
  });
});

describe('teammate ticket lookup', () => {
  const receiptId = `et-${'b'.repeat(40)}`;
  let userDataPath: string;
  let resolveSpy: jest.SpyInstance;

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'employee-receipt-'));
    const directory = path.join(userDataPath, 'employee-task-delegation', 'outbound', 'manager');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, `${receiptId}.json`),
      JSON.stringify({
        delegation: {
          employeeId: 'miki',
          employeeTaskId: receiptId,
          canonicalTicketId: 'AGLI-102',
        },
        parentTaskId: receiptId,
      })
    );
    resolveSpy = jest.spyOn(container, 'resolve').mockReturnValue({
      getTaskForExecution: jest.fn().mockResolvedValue(null),
    } as never);
  });

  afterEach(() => {
    resolveSpy.mockRestore();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('resolves the teammate ticket to its signed canonical task ID', async () => {
    await expect(
      resolveEmployeeTaskReceiptId({ userDataPath } as any, 'manager', 'AGLI-102', 'miki')
    ).resolves.toBe(receiptId);
  });

  it('does not resolve another teammate’s ticket', async () => {
    await expect(
      resolveEmployeeTaskReceiptId({ userDataPath } as any, 'manager', 'AGLI-102', 'eglit')
    ).rejects.toThrow('Invalid employee task reference');
  });
});
