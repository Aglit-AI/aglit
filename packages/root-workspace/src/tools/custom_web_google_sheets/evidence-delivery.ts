import type { EvidenceWorkbookInput } from './evidence-workbook';

export interface EvidenceDeliveryAudit {
  readyForRenderReview: boolean;
  expectedRows: number;
  verifiedRows: number;
  missingIds: string[];
  unexpectedIds: string[];
  duplicateIds: string[];
  changedIds: string[];
  requesterAccess: 'owner' | 'shared' | 'needs_attention';
  sourceImageCount: number;
  imageCoverage: 'source_workbook_verified';
  renderedImagesVerified: false;
}

/** Compare the uploaded ledger with the exact validated source, without classifying portal results. */
export function auditEvidenceDelivery(
  input: EvidenceWorkbookInput,
  values: unknown,
  sharingStatus: unknown,
  sourceImageCount: number
): EvidenceDeliveryAudit {
  if (!Array.isArray(values) || values.some(row => !Array.isArray(row))) {
    throw new Error('Evidence read-back did not return a row matrix. Keep the existing Sheet and retry its read; do not upload another copy.');
  }
  const expected = new Map(input.rows.map(row => [row.item_id, [row.item_id, row.outcome, row.observation, ...row.values]]));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const changed = new Set<string>();
  const unexpected = new Set<string>();
  for (const cells of values as unknown[][]) {
    if (cells.every(value => value === '' || value === null || value === undefined)) continue;
    const id = String(cells[0] ?? '');
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
    const source = expected.get(id);
    if (!source) { unexpected.add(id); continue; }
    if (source.some((value, index) => String(cells[index] ?? '') !== value) || cells.slice(source.length).some(value => value !== '' && value !== null && value !== undefined)) changed.add(id);
  }
  const missing = input.expected_item_ids.filter(id => !seen.has(id));
  const requesterAccess = sharingStatus === 'owner' || sharingStatus === 'shared' ? sharingStatus : 'needs_attention';
  const verifiedRows = input.rows.filter(row => seen.has(row.item_id) && !changed.has(row.item_id) && !duplicates.has(row.item_id)).length;
  return {
    readyForRenderReview: !missing.length && !unexpected.size && !duplicates.size && !changed.size && sourceImageCount === input.rows.length && requesterAccess !== 'needs_attention',
    expectedRows: input.expected_item_ids.length,
    verifiedRows,
    missingIds: missing,
    unexpectedIds: [...unexpected],
    duplicateIds: [...duplicates],
    changedIds: [...changed],
    requesterAccess,
    sourceImageCount,
    imageCoverage: 'source_workbook_verified',
    renderedImagesVerified: false,
  };
}
