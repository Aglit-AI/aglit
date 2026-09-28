import { strToU8, zipSync } from 'fflate';

import { parseArchivePreview, parseDelimitedPreview, parseXlsxPreview } from './spreadsheetPreview';

const toBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

describe('file asset previews', () => {
  it('renders quoted CSV values as a table', () => {
    expect(
      parseDelimitedPreview('State,Result\nAZ,"Valid, active"\nKS,Inconclusive', ',')
    ).toMatchObject({
      sheets: [
        {
          rows: [
            ['State', 'Result'],
            ['AZ', 'Valid, active'],
            ['KS', 'Inconclusive'],
          ],
        },
      ],
    });
  });

  it('reads workbook cell values and archive entries', () => {
    const archive = toBuffer(
      zipSync({
        'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Results"/></sheets></workbook>'),
        'xl/sharedStrings.xml': strToU8('<sst><si><t>State</t></si><si><t>Arizona</t></si></sst>'),
        'xl/worksheets/sheet1.xml': strToU8(
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Result</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>18</v></c></row></sheetData></worksheet>'
        ),
        'evidence/az.png': strToU8('proof'),
      })
    );

    expect(parseXlsxPreview(archive)).toMatchObject({
      sheets: [
        {
          name: 'Results',
          rows: [
            ['State', 'Result'],
            ['Arizona', '18'],
          ],
        },
      ],
      truncated: false,
    });
    expect(parseArchivePreview(archive)).toContain('evidence/az.png');
  });
});
