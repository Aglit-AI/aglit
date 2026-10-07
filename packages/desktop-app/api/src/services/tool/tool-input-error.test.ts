import { buildGeneratedToolInputError } from './tool-input-error';
import { validateGeneratedToolInput } from './tool-input-schema-validation';

describe('actionable generated input errors', () => {
  it('recovers the failed greeting call with exact field names and a valid schema lookup', () => {
    const failure = validateGeneratedToolInput('p1_system', {
      action: 'respond_to_user',
      message: 'private reply',
      reason: 'Replying',
      riskScore: 0,
    });
    if (failure.ok) throw new Error('Expected invalid input');
    const error = buildGeneratedToolInputError(failure);
    expect(error.code).toBe(-32602);
    expect(error.message).toContain('finalMessage is required');
    expect(error.message).toContain('message is not allowed');
    expect(error.message).toContain('reason is not allowed');
    expect(error.message).toContain('riskScore is not allowed');
    expect(error.message).toContain('view_action_input_schema');
    expect(error.data.requiredFields).toContain('finalMessage');
    expect(error.data.allowedFields).toContain('x_aglit_ai_tool_reason');
    expect(error.data.allowedFields).toContain('x_aglit_ai_risk_score');
    expect(JSON.stringify(error)).not.toContain('private reply');
    expect(validateGeneratedToolInput('p1_system', error.data.schemaLookup.arguments)).toEqual({
      ok: true,
    });
    expect(
      validateGeneratedToolInput('p1_system', {
        action: 'respond_to_user',
        finalMessage: 'Hello',
        x_aglit_ai_tool_reason: 'Replying',
        x_aglit_ai_risk_score: 0,
      })
    ).toEqual({ ok: true });
  });

  it.each([undefined, 'invented_action'])(
    'uses the tool catalog for an unknown action %s',
    action => {
      const failure = validateGeneratedToolInput('p1_system', {
        ...(action ? { action } : {}),
      });
      if (failure.ok) throw new Error('Expected invalid input');
      const error = buildGeneratedToolInputError(failure);
      expect(error.data.schemaLookup.arguments).not.toHaveProperty('tool_action');
      expect(validateGeneratedToolInput('p1_system', error.data.schemaLookup.arguments)).toEqual({
        ok: true,
      });
    }
  );
});
