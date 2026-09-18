import Ajv from 'ajv';
import { getToolSchema } from '@aglit-ai/types';
import { exactActionSchema } from './mcp-exact-action-schema';
import { addFrameworkParamsToSchema } from '../utils/tool-reason-schema';

describe('exact MCP action contracts', () => {
  const decorate = (schema: Parameters<typeof addFrameworkParamsToSchema>[0]) =>
    addFrameworkParamsToSchema(schema, { requiredParams: ['x_aglit_ai_tool_reason'] });
  const reason = { x_aglit_ai_tool_reason: 'Checking files' };
  const ajv = new Ajv({ strict: false, validateFormats: false });

  it('requires the selected action fields and rejects cross-action fields', () => {
    const original = getToolSchema('p1_file')!.actionInputSchemas!;
    const before = JSON.stringify(original);
    const validate = ajv.compile(
      exactActionSchema(['search_paths', 'image_to_text'], original, decorate)
    );
    expect(validate({ action: 'search_paths', file_pattern: '*.cjs', ...reason })).toBe(true);
    expect(validate({ action: 'search_paths', ...reason })).toBe(false);
    expect(validate({ action: 'search_paths', glob: '*.cjs', ...reason })).toBe(false);
    expect(
      validate({
        action: 'search_paths',
        file_pattern: '*.cjs',
        file_path: '/tmp/a.png',
        ...reason,
      })
    ).toBe(false);
    expect(validate({ action: 'image_to_text', file_path: '/tmp/a.png', ...reason })).toBe(true);
    expect(validate({ action: 'image_to_text', source_path: '/tmp/a.png', ...reason })).toBe(false);
    expect(validate({ action: 'search_paths', file_pattern: '*.cjs' })).toBe(false);
    expect(JSON.stringify(original)).toBe(before);
  });

  it('preserves result-inspection spelling and action restrictions', () => {
    const validate = ajv.compile(
      exactActionSchema(
        ['view_tool_result'],
        getToolSchema('p1_system')!.actionInputSchemas!,
        decorate
      )
    );
    expect(validate({ action: 'view_tool_result', toolExecutionId: 'receipt-id', ...reason })).toBe(
      true
    );
    expect(
      validate({ action: 'view_tool_result', tool_execution_id: 'receipt-id', ...reason })
    ).toBe(false);
    expect(validate({ action: 'speak', text: 'hello', ...reason })).toBe(false);
    expect(() => exactActionSchema(['nonexistent'], {}, decorate)).toThrow('missing');
  });
  it('allows framework parameters inside the shared unflattened catalog union', () => {
    const validate = ajv.compile(decorate(getToolSchema('p1_file')!.inputSchema!));
    expect(validate({ action: 'search_paths', file_pattern: '*.cjs', ...reason })).toBe(true);
    expect(validate({ action: 'search_paths', ...reason })).toBe(false);
    expect(
      validate({ action: 'search_paths', file_pattern: '*.cjs', unknown_scope: 'wrong', ...reason })
    ).toBe(false);
  });
});
