/// <reference types="jest" />
jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  statSync: jest.fn(jest.requireActual('node:fs').statSync),
}));
import * as fs from 'node:fs';
import { buildEvidenceWorkbook, parseEvidenceWorkbookInput } from './evidence-workbook';

describe('evidence workbook input boundary', () => {
  const valid = {
    title: 'Evidence',
    expected_item_ids: ['001'],
    columns: ['ID'],
    rows: [
      {
        item_id: '001',
        outcome: 'observed',
        observation: 'Portal returned result',
        values: ['001'],
        image_path: '/tmp/proof.png',
      },
    ],
  };
  it('retains identifier strings without coercing away leading zeros', () => {
    expect(parseEvidenceWorkbookInput(valid)).toEqual(valid);
  });
  it.each([
    { ...valid, extra: true },
    { ...valid, columns: [''] },
    { ...valid, rows: [{ values: [1], image_path: '/tmp/proof.png' }] },
    { ...valid, rows: [{ values: ['1'], image_path: '/tmp/proof.png', extra: true }] },
  ])('rejects malformed inputs', value =>
    expect(() => parseEvidenceWorkbookInput(value)).toThrow()
  );
  it('rejects a partial batch before reading even valid images', () => {
    (fs.statSync as jest.Mock).mockClear();
    expect(() => buildEvidenceWorkbook({ ...valid, expected_item_ids: ['001', '002'] })).toThrow(
      'missing IDs 002'
    );
    expect(fs.statSync).not.toHaveBeenCalled();
  });
  it('rejects duplicates that would disguise a missing requested item', () => {
    expect(() =>
      parseEvidenceWorkbookInput({
        ...valid,
        expected_item_ids: ['001', '002'],
        rows: [valid.rows[0], valid.rows[0]],
      })
    ).toThrow('duplicates 001');
  });
  it('accepts a documented blocker with evidence without claiming a verified result', () => {
    const input = {
      ...valid,
      rows: [{ ...valid.rows[0], outcome: 'blocked', observation: 'Human CAPTCHA required' }],
    };
    expect(parseEvidenceWorkbookInput(input)).toEqual(input);
  });
  it('rejects unfinished rows and unexpected IDs', () => {
    expect(() =>
      parseEvidenceWorkbookInput({ ...valid, rows: [{ ...valid.rows[0], outcome: 'pending' }] })
    ).toThrow('outcome');
    expect(() =>
      parseEvidenceWorkbookInput({ ...valid, rows: [{ ...valid.rows[0], item_id: 'other' }] })
    ).toThrow('item_id');
  });
  it('identifies a null image by row before touching any files', () => {
    const read = fs.statSync as jest.Mock;
    read.mockClear();
    {
      expect(() =>
        buildEvidenceWorkbook({
          ...valid,
          expected_item_ids: ['001', '002'],
          rows: [
            ...valid.rows,
            {
              item_id: '002',
              outcome: 'blocked',
              observation: 'Challenge',
              values: ['002'],
              image_path: null,
            },
          ],
        })
      ).toThrow('body.rows[1].image_path');
      expect(read).not.toHaveBeenCalled();
    }
  });
});
