/** GLM models use the Codex provider transport. */
export const isGlmModel = (model: unknown): boolean =>
  typeof model === 'string' && /^(?:@cf\/zai-org\/)?glm-/i.test(model.trim());
