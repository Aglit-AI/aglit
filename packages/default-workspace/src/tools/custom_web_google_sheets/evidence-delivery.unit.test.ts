import { auditEvidenceDelivery } from './evidence-delivery';
import type { EvidenceWorkbookInput } from './evidence-workbook';

const input: EvidenceWorkbookInput = {
  expected_item_ids: ['AZ:001', 'CO:002'], columns: ['Submitted ID'],
  rows: [
    { item_id: 'AZ:001', outcome: 'observed', observation: 'Valid', values: ['001'], image_path: '/proof/az.png' },
    { item_id: 'CO:002', outcome: 'blocked', observation: 'Service unavailable', values: ['002'], image_path: '/proof/co.png' },
  ],
};
const values = input.rows.map(row => [row.item_id, row.outcome, row.observation, ...row.values]);

describe('evidence delivery read-back', () => {
  it('accepts complete reordered rows while retaining the rendering caveat', () => {
    const result = auditEvidenceDelivery(input, [...values].reverse(), 'shared', 2);
    expect(result.readyForRenderReview).toBe(true);
    expect(result.verifiedRows).toBe(2);
    expect(result.renderedImagesVerified).toBe(false);
  });
  it('detects missing, duplicate, unexpected, and altered observations', () => {
    const result = auditEvidenceDelivery(input, [values[0], ['AZ:001', 'observed', 'Invalid', '001'], ['KS:003', 'observed']], 'shared', 2);
    expect(result.readyForRenderReview).toBe(false);
    expect(result.missingIds).toEqual(['CO:002']);
    expect(result.duplicateIds).toEqual(['AZ:001']);
    expect(result.unexpectedIds).toEqual(['KS:003']);
    expect(result.changedIds).toEqual(['AZ:001']);
  });
  it('requires requester access and source image coverage', () => {
    expect(auditEvidenceDelivery(input, values, 'needs_attention', 2).readyForRenderReview).toBe(false);
    expect(auditEvidenceDelivery(input, values, 'owner', 1).readyForRenderReview).toBe(false);
  });
  it('rejects a malformed response and altered leading zeros', () => {
    expect(() => auditEvidenceDelivery(input, {}, 'shared', 2)).toThrow('read-back');
    expect(auditEvidenceDelivery(input, [[...values[0].slice(0, 3), '1'], values[1]], 'shared', 2).changedIds).toEqual(['AZ:001']);
  });
});
