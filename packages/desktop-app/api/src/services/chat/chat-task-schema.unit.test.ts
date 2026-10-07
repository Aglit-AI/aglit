jest.mock('@aglit-ai/types', () => require('../../../../../types/src/generated/tool-schemas'));
import { validateGeneratedToolInput } from '../tool/tool-input-schema-validation';

describe('generated chat task selector contracts', () => {
  it.each([
    { action: 'get' },
    { action: 'view' },
    { action: 'delete' },
    { action: 'errors' },
    { action: 'refresh' },
    { action: 'send_message', message: 'Follow up' },
    { action: 'queue_message', message: 'Follow up' },
    { action: 'rename', title: 'Title' },
    { action: 'add_participant', email: 'person@example.com' },
    { action: 'remove_participant', email: 'person@example.com' },
    { action: 'set_agent_mode', auto_approve_tools: false },
    { action: 'set_voice_mode', voice_mode: false },
    { action: 'set_provider_settings', provider_settings: {} },
  ])('accepts a task selector for $action', input => {
    expect(validateGeneratedToolInput('p1_chat', { ...input, task_id: 'AGLI-2712' }).ok).toBe(true);
  });
  it('rejects missing and empty task selectors or misspelled inputs', () => {
    for (const input of [
      { action: 'get' },
      { action: 'get', task_id: '' },
      { action: 'get', taskId: 'task' },
    ])
      expect(validateGeneratedToolInput('p1_chat', input).ok).toBe(false);
  });
  it('keeps existing session targets accepted', () => {
    expect(
      validateGeneratedToolInput('p1_chat', {
        action: 'get',
        session_id: 'session',
        agent_id: 'agent',
      }).ok
    ).toBe(true);
  });
});
