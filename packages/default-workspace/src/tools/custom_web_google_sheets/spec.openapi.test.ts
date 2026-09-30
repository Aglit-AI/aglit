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
      expect.arrayContaining([
        'create_sheet',
        'update_sheet',
        'batch_update_values',
        'update_values',
        'insert_image',
        'share_sheet',
      ])
    );
    expect(spec?.['x-aglit-action-contract-source']).toBe('google-discovery');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.create_sheet
    ).toBe('sheets.spreadsheets.create');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_presentation'
      ]?.create_sheet?.actionLabel
    ).toBe('Create Sheet');
    expect(actionPresentation?.update_sheet?.actionLabel).toBe('Update Sheet');
    expect(actionPresentation?.batch_update_values?.actionLabel).toBe('Update Values');
    expect(actionPresentation?.update_values?.actionLabel).toBe('Update Values');
    expect(actionPresentation?.insert_image?.actionLabel).toBe('Insert Anyone-Readable Image');
    expect(actionPresentation?.insert_image?.x_aglit_ai_approval_policy).toBe('sensitive');
    expect(actionPresentation?.share_sheet?.actionLabel).toBe('Share Sheet');
    expect(actionPresentation?.create_sheet?.x_aglit_ai_approval_policy).toBe('reversible');
    expect(actionPresentation?.update_values?.x_aglit_ai_approval_policy).toBe('reversible');
    expect(actionPresentation?.clear_values?.x_aglit_ai_approval_policy).toBe('sensitive');
    expect(actionPresentation?.share_sheet?.x_aglit_ai_approval_policy).toBe('sensitive');
    expect(actionPresentation?.search_sheet_metadata?.actionLabel).toBe(
      'Search Developer Metadata in a Spreadsheet'
    );
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.get_values
    ).toBe('sheets.spreadsheets.values.get');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.update_values
    ).toBe('sheets.spreadsheets.values.update');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.insert_image
    ).toBe('custom_web_google_sheets.insert_image');
    expect(
      spec?.components?.schemas?.GoogleSheetsWorkspaceApiInput?.properties?.action?.[
        'x_aglit_ai_action_aliases'
      ]?.share_sheet
    ).toBe('custom_web_google_sheets.share_sheet');
  });

  it('exposes verbatim per-action path/body schema from discovery', () => {
    const actionSchemas = loadActionSchemas();
    const updateInput =
      actionSchemas?.inputSchemasByAction?.['sheets.spreadsheets.values.update'] ?? {};

    expect(updateInput?.properties?.pathParams?.required).toEqual(
      expect.arrayContaining(['spreadsheetId', 'range'])
    );
    expect(updateInput?.properties?.body).toBeTruthy();
    expect(
      actionSchemas?.inputSchemasByAction?.['custom_web_google_sheets.insert_image']
    ).toBeTruthy();
    expect(
      actionSchemas?.inputSchemasByAction?.['custom_web_google_sheets.insert_image']?.properties
        ?.body?.required
    ).toContain('allowAnyoneWithLink');
    expect(
      actionSchemas?.inputSchemasByAction?.['custom_web_google_sheets.share_sheet']
    ).toBeTruthy();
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
