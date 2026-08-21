import { toolInputDeclaresProperty } from '../tool/tool-input-schema-property';

describe('toolInputDeclaresProperty', () => {
  it('uses the selected action schema instead of the flattened union', () => {
    expect(toolInputDeclaresProperty('p1_chat', 'provider_settings')).toBe(true);
    expect(toolInputDeclaresProperty('p1_chat', 'provider_settings', 'list')).toBe(false);
    expect(toolInputDeclaresProperty('p1_chat', 'provider_settings', 'set_provider_settings')).toBe(
      true
    );
  });
});
