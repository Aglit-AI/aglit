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

const loadActionSchemas = () => {
  const actionSchemaPath = new URL('./action-schemas.generated.json', import.meta.url);
  const raw = fs.readFileSync(actionSchemaPath, 'utf8');
  return JSON.parse(raw) as any;
};

describe('custom_web_google_sheets spec', () => {
  it('is generated from google discovery', () => {
    const spec = loadSpec();
    const actionEnum =
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.enum ?? [];
    const actionPresentation =
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_presentation'
      ] ?? {};

    expect(actionEnum).toEqual(
      expect.arrayContaining(['sheet_create', 'sheet_batch_update', 'sheet_values_update'])
    );
    expect(spec?.['x-aglit-action-contract-source']).toBe('google-discovery');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.sheet_create
    ).toBe('sheets.spreadsheets.create');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_presentation'
      ]?.sheet_create?.actionLabel
    ).toBe('Create Sheet');
    expect(actionPresentation?.sheet_batch_update?.actionLabel).toBe('Update Sheet');
    expect(actionPresentation?.sheet_values_update?.actionLabel).toBe('Update Values');
    expect(actionPresentation?.sheet_metadata_search?.actionLabel).toBe('Search Sheet Metadata');
  });

  it('exposes verbatim per-action path/body schema from discovery', () => {
    const actionSchemas = loadActionSchemas();
    const updateInput =
      actionSchemas?.inputSchemasByAction?.['sheets.spreadsheets.values.update'] ?? {};

    expect(updateInput?.properties?.pathParams?.required).toEqual(
      expect.arrayContaining(['spreadsheetId', 'range'])
    );
    expect(updateInput?.properties?.body).toBeTruthy();
  });

  it('does not hardcode a fallback spreadsheet URL in runtime', () => {
    const source = loadMainSource();
    expect(source).not.toContain('DEFAULT_SHEET_URL');
    expect(source).not.toContain('1jJUUnX8oL9asL7wt1S1lD-gOzL0krgRqkpRXGhEFA5I');
  });

  it('does not include legacy row/chart actions in the entrypoint', () => {
    const source = loadMainSource();
    expect(source).not.toContain('append_rows');
    expect(source).not.toContain('insert_rows');
    expect(source).not.toContain('delete_rows');
    expect(source).not.toContain('create_chart');
  });
});
