import { validateGeneratedToolInput } from './tool-input-schema-validation';

describe('generated tool input validation', () => {
  it('accepts canonical terminal and approval framework fields', () => {
    expect(
      validateGeneratedToolInput('p1_terminal', {
        action: 'type',
        text: 'printf canonical',
        submit_command: true,
        windowId: 'terminal-canonical',
        x_aglit_ai_tool_reason: 'validate the terminal approval flow',
        x_aglit_ai_risk_score: 90,
        x_aglit_ai_approval_request: 'May I run the terminal validation command?',
        x_aglit_ai_tool_approval_image: '/session-assets/agent/session/proof.png',
      })
    ).toEqual({ ok: true });
  });

  it.each(['require_approval', 'approval_question', 'auto_approve', 'submitCommand'])(
    'rejects unsupported %s before execution',
    unknownField => {
      const validation = validateGeneratedToolInput('p1_terminal', {
        action: 'type',
        text: 'printf MUST_NOT_EXECUTE',
        submit_command: true,
        [unknownField]: true,
      });

      expect(validation).toMatchObject({ ok: false, unknownFields: [unknownField] });
    }
  );
});
