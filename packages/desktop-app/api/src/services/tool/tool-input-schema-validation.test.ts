import {
  normalizeCustomBrowserToolInput,
  validateGeneratedToolInput,
} from './tool-input-schema-validation';

describe('generated tool input validation', () => {
  it('requires an audited reason and exact employee task for manager cancellation', () => {
    const args = {
      action: 'cancel',
      employee_id: 'worker',
      taskId: 'existing',
      reason: 'Reassign higher priority work',
    };
    expect(validateGeneratedToolInput('p1_employee', args)).toEqual({ ok: true });
    for (const invalid of [
      { ...args, reason: '' },
      { ...args, reason: '   ' },
      { ...args, reason: 5 },
      { ...args, taskId: '' },
      { ...args, run_id: 'invented' },
      { ...args, status: 'completed' },
    ]) {
      expect(validateGeneratedToolInput('p1_employee', invalid).ok).toBe(false);
    }
  });

  it('validates employee waits with the same dependency contract as task waits', () => {
    const base = {
      action: 'pause_until',
      employee_id: 'worker',
      task_id: 'current',
      reason: 'Wait for prerequisite',
    };
    for (const condition of [
      { type: 'task_completed', task_id: 'prerequisite' },
      { type: 'action_completed', task_id: 'prerequisite', action_id: 'check' },
      { type: 'resource_available', resource_key: 'physical_iphone:device' },
    ]) {
      expect(validateGeneratedToolInput('p1_employee', { ...base, condition })).toEqual({
        ok: true,
      });
    }
    for (const condition of [
      { type: 'time', duration: 30 },
      { type: 'task_completed' },
      { type: 'task_completed', task_id: 'prerequisite', unsupported: true },
      { type: 'resource_available', resource_key: '' },
    ]) {
      expect(validateGeneratedToolInput('p1_employee', { ...base, condition }).ok).toBe(false);
    }
  });

  it.each([
    { background: true, active: false },
    { background: false, active: true },
  ])('keeps legacy navigation focus fields out of custom view calls: %j', focus => {
    const args: Record<string, unknown> = { action: 'view', tabId: '123', ...focus };
    expect(validateGeneratedToolInput('p1_browser', args).ok).toBe(false);
    normalizeCustomBrowserToolInput(args);
    expect(args).toEqual({ action: 'view', tabId: '123' });
    expect(validateGeneratedToolInput('p1_browser', args)).toEqual({ ok: true });
  });
  it('rejects an explicit unsupported current focus field even for custom callers', () => {
    const args: Record<string, unknown> = { action: 'view', tabId: '123', openInBackground: true };
    normalizeCustomBrowserToolInput(args);
    expect(validateGeneratedToolInput('p1_browser', args)).toMatchObject({
      ok: false,
      unknownFields: ['openInBackground'],
    });
  });
  it('preserves legacy background intent on a navigation action', () => {
    const args: Record<string, unknown> = {
      action: 'navigate',
      url: 'https://example.com/',
      background: true,
    };
    normalizeCustomBrowserToolInput(args);
    expect(args.openInBackground).toBe(true);
    expect(validateGeneratedToolInput('p1_browser', args)).toEqual({ ok: true });
  });
  it('accepts restored custom browser navigation after normalizing legacy fields', () => {
    const args: Record<string, unknown> = {
      action: 'navigate',
      url: 'https://accounts.google.com/',
      openInBackground: false,
      background: false,
      active: true,
      openInNewTab: true,
      assetAgentId: 'aglit-milly-agent',
      assetSessionId: 'test-session',
      x_aglit_ai_tool_reason: 'Open Google OAuth',
    };
    expect(validateGeneratedToolInput('p1_browser', args).ok).toBe(false);
    normalizeCustomBrowserToolInput(args);
    expect(args.openInBackground).toBe(false);
    expect(validateGeneratedToolInput('p1_browser', args)).toEqual({ ok: true });
  });

  it('admits signed employee-only task handoff fields only in delegation scope', () => {
    const args = {
      action: 'create',
      name: 'Verify browser delegation',
      delegation_message: 'Use the assigned employee device.',
      estimated_duration_minutes: 10,
    };

    expect(validateGeneratedToolInput('p1_task', args)).toMatchObject({
      ok: false,
      unknownFields: expect.arrayContaining(['delegation_message', 'estimated_duration_minutes']),
    });
    expect(
      validateGeneratedToolInput('p1_task', args, {
        authenticatedEmployeeDelegation: true,
      })
    ).toEqual({ ok: true });
  });

  it('rejects the removed progress action before tool execution', () => {
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'report_progress',
        task_id: 'existing-task',
        status: 'progress',
        message: 'This must not be delivered.',
      }).ok
    ).toBe(false);
  });
  it.each(['low', 'medium', 'high'])('accepts %s complexity on task creation', complexity => {
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'create',
        name: 'Repair chat device routing',
        complexity,
      })
    ).toEqual({ ok: true });
  });

  it('accepts a complete email task action node and rejects unknown node fields', () => {
    const sequence = {
      tool: {
        id: 'email-entry',
        type: 'call-tool',
        label: 'Create chat',
        description: 'Start the assigned employee',
        config: {
          toolId: 'p1_chat',
          agentId: 'aglit-milly-agent',
          arguments: { action: 'send_message', message: 'Handle inbound email' },
        },
      },
    };
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'create',
        name: 'Handle Milly email',
        sequence,
      })
    ).toEqual({ ok: true });
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'create',
        name: 'Handle Milly email',
        sequence: { tool: { ...sequence.tool, bogus: true } },
      })
    ).toMatchObject({ ok: false, unknownFields: ['sequence.tool.bogus'] });
  });

  it('accepts strict authenticated workspace task lists without a caller-supplied workspace', () => {
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'list',
        strict_workspace_scope: true,
        prioritize_actionable: true,
      })
    ).toEqual({ ok: true });
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'list',
        workspaceId: 'caller-controlled-workspace',
      })
    ).toMatchObject({
      ok: false,
      unknownFields: expect.arrayContaining(['workspaceId']),
    });
  });

  it('rejects unsupported task complexity before execution', () => {
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'create',
        name: 'Repair chat device routing',
        complexity: 'ultra',
      }).ok
    ).toBe(false);
  });

  it('allows explicit global clicks and whole-screen views while requiring a target for app clicks', () => {
    expect(
      validateGeneratedToolInput('p1_desktop', {
        action: 'click',
        appId: 'desktop',
        coordinateSystem: 'screen',
        x: 20,
        y: 30,
      })
    ).toEqual({ ok: true });
    expect(
      validateGeneratedToolInput('p1_desktop', {
        action: 'view',
        display: 1,
      })
    ).toEqual({ ok: true });
    expect(
      validateGeneratedToolInput('p1_desktop', {
        action: 'click',
        appId: 'com.google.Chrome',
        coordinateSystem: 'screen',
        x: 20,
        y: 30,
      }).ok
    ).toBe(false);
    expect(
      validateGeneratedToolInput('p1_desktop', {
        action: 'click',
        appId: 'desktop',
        coordinateSystem: 'window',
        x: 20,
        y: 30,
      }).ok
    ).toBe(false);
  });

  it('uses a consolidated generated schema when an older tool has no action map', () => {
    expect(
      validateGeneratedToolInput('p1_memory', {
        action: 'search',
        agentId: 'manager-agent',
        query: 'approval lifecycle',
      })
    ).toEqual({ ok: true });

    const invalid = validateGeneratedToolInput('p1_memory', {
      action: 'search',
      query: 'approval lifecycle',
      session_id_typo: 'must-not-be-accepted',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.unknownFields).toContain('session_id_typo');
    }
  });

  it('accepts canonical profile get input through the generated action contract', () => {
    expect(
      validateGeneratedToolInput('p1_profile', {
        profile: 'browser',
        action: 'get',
        args: { profileId: 'default-browser' },
      })
    ).toEqual({ ok: true });
  });

  it('accepts an exact durable run for a task continuation', () => {
    expect(
      validateGeneratedToolInput('p1_task', {
        action: 'continue',
        objective: 'Finish the existing task run.',
        task_id: 'task-123',
        session_id: 'task-session-123',
        run_id: 'run-123',
        send_follow_up: true,
      })
    ).toEqual({ ok: true });
  });

  it('rejects unknown nested profile arguments before execution', () => {
    const validation = validateGeneratedToolInput('p1_profile', {
      profile: 'browser',
      action: 'get',
      args: { profileId: 'default-browser', profileID: 'misspelled' },
    });

    expect(validation).toMatchObject({ ok: false, unknownFields: ['args.profileID'] });
  });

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

describe('strict browser and desktop targets', () => {
  it.each(['click', 'view', 'get_state', 'type_text', 'press_key', 'close_tab'])(
    'rejects misspelled routing on browser %s',
    action => {
      expect(
        validateGeneratedToolInput('p1_browser', {
          action,
          tab_id: 12,
          text: 'sample',
          key: 'Enter',
        })
      ).toMatchObject({ ok: false, unknownFields: expect.arrayContaining(['tab_id']) });
    }
  );
  it('accepts the declared numeric-string tab and rejects malformed ids', () => {
    expect(validateGeneratedToolInput('p1_browser', { action: 'get_state', tabId: '123' })).toEqual(
      { ok: true }
    );
    expect(
      validateGeneratedToolInput('p1_browser', { action: 'get_state', tabId: 'wrong' }).ok
    ).toBe(false);
  });
  it('validates sequence bounds, names, and every nested field', () => {
    const valid = {
      action: 'run_sequence',
      sequence_id: 'check_1',
      steps: [{ action: 'get_state', tab_id: 12 }],
    };
    expect(validateGeneratedToolInput('p1_browser', valid)).toEqual({ ok: true });
    for (const change of [
      { sequence_id: 'bad id' },
      { steps: [] },
      { steps: Array(25).fill(valid.steps[0]) },
      { steps: [{ action: 'get_state', tab_id: -1 }] },
      { steps: [{ action: 'wait_for', tab_id: 12, expect_text: 'ok', timeout_ms: 20000 }] },
      { steps: [{ action: 'get_state', tabId: 12 }] },
    ]) {
      expect(validateGeneratedToolInput('p1_browser', { ...valid, ...change }).ok).toBe(false);
    }
  });
  it('rejects unknown desktop scope and invalid numeric input', () => {
    const input = { action: 'click', windowId: '12', x: 10, y: 20 };
    expect(validateGeneratedToolInput('p1_desktop', input)).toEqual({ ok: true });
    expect(
      validateGeneratedToolInput('p1_desktop', { ...input, session_id: 'other' })
    ).toMatchObject({ ok: false, unknownFields: ['session_id'] });
    expect(validateGeneratedToolInput('p1_desktop', { ...input, x: Infinity }).ok).toBe(false);
    expect(
      validateGeneratedToolInput('p1_desktop', {
        action: 'run_sequence',
        sequence_id: 'desktop_1',
        window_id: 'abc',
        steps: [{ action: 'view' }],
      }).ok
    ).toBe(false);
  });
});

it('enforces action-specific browser wait schemas at the tool boundary', () => {
  const check = (step: unknown) =>
    validateGeneratedToolInput('p1_browser', {
      action: 'run_sequence',
      sequence_id: 'schema',
      steps: [step],
    }).ok;
  expect(check({ action: 'wait_for_text', tab_id: 12, text: 'Ready' })).toBe(true);
  expect(
    check({
      action: 'wait_for_value',
      tab_name: 'portal',
      role: 'textbox',
      name: 'Permit',
      value: '',
    })
  ).toBe(true);
  for (const step of [
    { action: 'wait_for_text', tab_id: 12 },
    { action: 'wait_for_text', tab_id: 12, text: '' },
    { action: 'wait_for_text', tab_id: 12, text: 'Ready', value: 'irrelevant' },
    { action: 'wait_for_value', tab_id: 12, role: 'textbox', name: 'Permit' },
    { action: 'wait_for_value', tab_id: 12, role: 'textbox', name: 'Permit', value: 12 },
    { action: 'wait_for_text', tab_id: 12, text: 'Ready', timeout_ms: 100.5 },
    { action: 'wait_for_text', tab_id: 12, tab_name: 'portal', text: 'Ready' },
    { action: 'wait_for_text', text: 'Ready' },
    { action: 'wait_for', tab_id: 12, expect_text: 'Ready' },
  ])
    expect(check(step)).toBe(false);
});
