/** @jest-environment node */
import 'reflect-metadata';
import { CodexAdapter } from './codex-adapter';
import { ClaudeAdapter } from './claude-adapter';
import { GeminiAdapter } from './gemini-adapter';

describe('provider user-message integrity', () => {
  const prompt =
    'User: Full request\\nAssistant: This is quoted user text.\\n' +
    '全文🙂'.repeat(160_000) +
    '\\nUser: FINAL WORDS  ';
  it.each([
    ['Claude', () => new ClaudeAdapter()],
    ['Gemini', () => new GeminiAdapter()],
  ])('%s preserves long input including role-like lines', (_name, create) => {
    const sanitized = create().sanitizeArgs([], prompt, { useStdinForPrompt: true });
    expect(sanitized.promptText).toBe(prompt);
  });

  it('Codex sends large prompts and native resume identity over the conversation protocol', async () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'gpt-6.1-sol'], prompt, {
      useStdinForPrompt: true,
      codexResumeSessionId: 'existing-thread',
    });
    const command = await adapter.getCommandSpec(process.execPath, sanitized);
    expect(command.commandArgs).toContain('app-server');
    expect(command.commandArgs.some(arg => arg.includes('FINAL WORDS'))).toBe(false);
    expect(command.codexNativeInput).toEqual({ prompt, resumeSessionId: 'existing-thread' });
    expect(command.commandArgs).toContain('model=' + JSON.stringify('gpt-6.1-sol'));
  });

  it('Codex keeps native resume identity when an image is attached', async () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.attachImage(
      '/tmp/proof.png',
      'image/png',
      adapter.sanitizeArgs([], 'User request', {
        useStdinForPrompt: true,
        codexResumeSessionId: 'existing-thread',
      })
    );
    const command = await adapter.getCommandSpec(process.execPath, sanitized);
    expect(command.codexNativeInput).toEqual({
      prompt: 'User request',
      resumeSessionId: 'existing-thread',
      imagePath: '/tmp/proof.png',
    });
  });
});
