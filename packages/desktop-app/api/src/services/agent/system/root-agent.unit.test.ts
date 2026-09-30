import { BASE_SYSTEM_PROMPT } from './root-agent';

describe('desktop root agent prompt identity', () => {
  it('does not introduce itself as Lucas', () => {
    expect(BASE_SYSTEM_PROMPT).not.toMatch(/^You are Lucas/im);
    expect(BASE_SYSTEM_PROMPT).toMatch(/never assume your name is Lucas/i);
    expect(BASE_SYSTEM_PROMPT).toMatch(/Runtime injects your actual name/i);
  });

  it('creates tasks for research and debug work', () => {
    expect(BASE_SYSTEM_PROMPT).toMatch(/Keep createTask false only for super-simple chats/i);
    expect(BASE_SYSTEM_PROMPT).toMatch(/Create a Task for research, debugging, investigation/i);
  });

  it('reconciles stale tracked work before continuing', () => {
    expect(BASE_SYSTEM_PROMPT).toMatch(/provider interruption, device restart/);
    expect(BASE_SYSTEM_PROMPT).toMatch(/refresh the canonical task board/);
    expect(BASE_SYSTEM_PROMPT).toMatch(/fetch and compare upstream/);
  });

  it('describes Aglit product capabilities', () => {
    expect(BASE_SYSTEM_PROMPT).toMatch(/Anywhere Access/);
    expect(BASE_SYSTEM_PROMPT).toMatch(/Web and mobile are the primary product surfaces/);
    expect(BASE_SYSTEM_PROMPT).toMatch(/Google Workspace/);
  });
});
