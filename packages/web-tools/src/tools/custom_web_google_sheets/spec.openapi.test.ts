import fs from 'node:fs';

const loadSpec = () => {
  const specPath = new URL('./spec.openapi.json', import.meta.url);
  const raw = fs.readFileSync(specPath, 'utf8');
  return JSON.parse(raw) as any;
};

const loadMainSource = () => {
  const mainPath = new URL('./main.ts', import.meta.url);
  return fs.readFileSync(mainPath, 'utf8');
};

describe('custom_web_google_sheets spec', () => {
  it('exposes row/chart action enums', () => {
    const spec = loadSpec();
    const actionEnum =
      spec?.components?.schemas?.GoogleSheetsGeminiToolInput?.properties?.action?.enum ?? [];

    expect(actionEnum).toEqual(
      expect.arrayContaining(['append_rows', 'insert_rows', 'delete_rows', 'create_chart'])
    );
  });

  it('exposes row/chart input fields', () => {
    const spec = loadSpec();
    const properties = spec?.components?.schemas?.GoogleSheetsGeminiToolInput?.properties ?? {};

    expect(properties.rowIndex).toBeTruthy();
    expect(properties.rowCount).toBeTruthy();
    expect(properties.insertPosition).toBeTruthy();
    expect(properties.appendAnchorCell).toBeTruthy();
    expect(properties.chartType).toBeTruthy();
    expect(properties.chartTitle).toBeTruthy();
    expect(properties.chartPlacement).toBeTruthy();
    expect(properties.sheetTabId).toBeTruthy();
    expect(properties.tabId).toBeTruthy();
  });

  it('does not advertise a hardcoded default sheet URL', () => {
    const spec = loadSpec();
    const sheetUrlDescription =
      spec?.components?.schemas?.GoogleSheetsGeminiToolInput?.properties?.sheetUrl?.description ??
      '';

    expect(String(sheetUrlDescription).toLowerCase()).not.toContain('defaults to the shared');
  });

  it('does not hardcode a fallback spreadsheet URL in runtime', () => {
    const source = loadMainSource();
    expect(source).not.toContain('DEFAULT_SHEET_URL');
    expect(source).not.toContain('1jJUUnX8oL9asL7wt1S1lD-gOzL0krgRqkpRXGhEFA5I');
  });

  it('implements runtime branches for row and chart actions', () => {
    const source = loadMainSource();
    expect(source).toContain("input.action === 'append_rows'");
    expect(source).toContain("input.action === 'insert_rows'");
    expect(source).toContain("input.action === 'delete_rows'");
    expect(source).toContain("input.action === 'create_chart'");
  });
});
