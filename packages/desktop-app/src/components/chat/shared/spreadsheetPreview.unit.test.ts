import { parseArchivePreview, parseDelimitedPreview, parseXlsxPreview } from './spreadsheetPreview';

const toBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const XLSX_FIXTURE_BASE64 =
  'UEsDBBQAAAAIACFmPF3dFN/qLAAAAD0AAAAPAAAAeGwvd29ya2Jvb2sueG1ssynPL8pOys/PtrMpzkhNLSmG0gp5ibmptkpBqcWlOSXFSvp2NvoweX24FgBQSwMEFAAAAAgAIWY8XfZP3zMnAAAANwAAABQAAAB4bC9zaGFyZWRTdHJpbmdzLnhtbLMpLi6xsynOtLMpsQsuSSxJtdEH8vVBAhBBx6LMqvy8RISwPkgHAFBLAwQUAAAACAAhZjxdgvDwbXcAAADRAAAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbF2PwQmAMAxFV5EuEOvJQwwoTqATiBQsikIbdX1TlVo8Jfn/55HgubnZT8Yw4V3agQdCt52Zq5RWhGNoaq0yrpSX+aAc4SCE8fWax7PrYlfTs5OM9YRMnfH7wgiChqCEDRByxBcRXyR4/cOHlKhllB8GJOfC98UFUEsDBBQAAAAIACFmPF3dQPn7BwAAAAUAAAAPAAAAZXZpZGVuY2UvYXoucG5nKyjKz08DAFBLAQIUABQAAAAIACFmPF3dFN/qLAAAAD0AAAAPAAAAAAAAAAAAAAAAAAAAAAB4bC93b3JrYm9vay54bWxQSwECFAAUAAAACAAhZjxd9k/fMycAAAA3AAAAFAAAAAAAAAAAAAAAAABZAAAAeGwvc2hhcmVkU3RyaW5ncy54bWxQSwECFAAUAAAACAAhZjxdgvDwbXcAAADRAAAAGAAAAAAAAAAAAAAAAACyAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sUEsBAhQAFAAAAAgAIWY8Xd1A+fsHAAAABQAAAA8AAAAAAAAAAAAAAAAAXwEAAGV2aWRlbmNlL2F6LnBuZ1BLBQYAAAAABAAEAAIBAACTAQAAAAA=';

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
    const archive = toBuffer(Buffer.from(XLSX_FIXTURE_BASE64, 'base64'));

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
