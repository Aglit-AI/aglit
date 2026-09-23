import type { EmployeeTaskReference } from './employee-task-dispatch';
import { requireOutboundEmployeeTaskReference } from './employee-task-outbound-receipt';

describe('manager outbound receipt admission', () => {
  const receiptId = `et-${'a'.repeat(40)}`;
  const reference = {
    delegation: { employeeTaskId: receiptId, originSessionId: 'origin' },
  } as EmployeeTaskReference;

  it('denies a missing receipt without reconstructing it', async () => {
    const readReference = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    await expect(requireOutboundEmployeeTaskReference(readReference, receiptId)).rejects.toThrow(
      'The original manager outbound receipt is missing; employee task continuation is denied'
    );
    expect(readReference).toHaveBeenCalledTimes(1);
  });

  it('requires the persisted receipt to bind the exact task', async () => {
    await expect(
      requireOutboundEmployeeTaskReference(
        async () => ({
          ...reference,
          delegation: { ...reference.delegation, employeeTaskId: `et-${'b'.repeat(40)}` },
        }),
        receiptId
      )
    ).rejects.toThrow('The manager outbound receipt does not match the delegated task');
  });

  it('rejects a peer coordination record in place of a manager receipt', async () => {
    await expect(
      requireOutboundEmployeeTaskReference(
        async () => ({ ...reference, peerCoordination: true }),
        receiptId
      )
    ).rejects.toThrow('The manager outbound receipt does not match the delegated task');
  });

  it('accepts the exact original outbound receipt without changing its identity', async () => {
    await expect(
      requireOutboundEmployeeTaskReference(async () => reference, receiptId)
    ).resolves.toBe(reference);
  });
});
