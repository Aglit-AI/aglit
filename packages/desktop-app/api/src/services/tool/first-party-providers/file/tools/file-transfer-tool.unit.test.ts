import { promises as fs } from 'node:fs';
import { resolveEmployeeTransferSource } from '../../../../asset/employee-file-transfer-scope';
import { FileTransferTool, parseTransferFiles } from './file-transfer-tool';

jest.mock('node:fs', () => ({ promises: { stat: jest.fn() } }));
jest.mock('../../../../asset/employee-file-transfer-scope', () => ({ resolveEmployeeTransferSource: jest.fn() }));

const context = { id: 'execution', agentId: 'agent', sessionId: 'session' } as any;
const args = { action: 'transfer', employee_id: 'manager', task_id: 'task', target_session_id: 'inbox',
  files: Array.from({ length: 7 }, (_, i) => ({ source_path: `/proof/${i}.png`, asset_name: `${i}.png` })) };
describe('bounded authenticated file handoff', () => {
  beforeEach(() => {
    jest.mocked(fs.stat).mockReset().mockResolvedValue({ isFile: () => true, size: 100 } as any);
    jest.mocked(resolveEmployeeTransferSource).mockReset().mockImplementation(async args => ({ sourcePath: args.source_path } as any));
  });
  it('rejects duplicate receiver names, mixed modes, and unknown nested fields before I/O', () => {
    for (const input of [
      { ...args, files: [{ source_path: '/one', asset_name: 'A.png' }, { source_path: '/two', asset_name: 'a.png' }] },
      { ...args, source_path: '/one', asset_name: 'one.png' },
      { ...args, files: [{ source_path: '/one', asset_name: 'one.png', other: true }] }
    ]) expect(() => parseTransferFiles(input)).toThrow();
    expect(resolveEmployeeTransferSource).not.toHaveBeenCalled();
    expect(fs.stat).not.toHaveBeenCalled();
  });
  it('validates every source and scope before any send, preserving all-or-no preflight', async () => {
    const tool = new FileTransferTool();
    const send = jest.spyOn(tool as any, 'executeSingle');
    jest.mocked(fs.stat).mockRejectedValueOnce(new Error('Missing file'));
    await expect(tool.execute(null, args, context)).rejects.toThrow('Missing file');
    expect(send).not.toHaveBeenCalled();
  });
  it('returns ordered per-file receipts with distinct transfer scopes and at most three concurrent sends', async () => {
    const tool = new FileTransferTool();
    let active = 0, maximum = 0;
    const ids: string[] = [];
    jest.spyOn(tool as any, 'executeSingle').mockImplementation(async (...parameters: any[]) => {
      const [, file, ctx] = parameters;
      active++; maximum = Math.max(maximum, active); ids.push(ctx.id);
      await new Promise(resolve => setTimeout(resolve, 1)); active--;
      return { _meta: { fileTransfer: { filePath: `/received/${file.asset_name}` } } };
    });
    const result = await tool.execute(null, args, context);
    expect(result.isError).toBe(false); expect(maximum).toBe(3);
    expect(new Set(ids).size).toBe(7);
    const data = result.structuredContent as any;
    expect(data.transfers.map((transfer: any) => transfer.receipt.filePath)).toEqual(args.files.map(file => `/received/${file.asset_name}`));
    expect(resolveEmployeeTransferSource).toHaveBeenCalledTimes(7);
  });
  it('keeps successful receipts when another file is unconfirmed and never retries internally', async () => {
    const tool = new FileTransferTool();
    const send = jest.spyOn(tool as any, 'executeSingle').mockImplementation(async (...parameters: any[]) => {
      if (parameters[1].asset_name === '2.png') throw new Error('Network outcome unknown');
      return { _meta: { fileTransfer: { filePath: '/received/proof' } } };
    });
    const result = await tool.execute(null, args, context);
    expect(result.isError).toBe(true); expect(send).toHaveBeenCalledTimes(7);
    expect((result.structuredContent as any).transfers.filter((file: any) => file.success)).toHaveLength(6);
  });
});
