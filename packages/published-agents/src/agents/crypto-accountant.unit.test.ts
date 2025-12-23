import type { AgentConfig, AgentExamplePhrase, ToolId } from '@aglit-ai/types';

import {
    CRYPTO_ACCOUNTANT_AGENT,
    CRYPTO_ACCOUNTANT_EXAMPLE_PHRASES,
    CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
} from './crypto-accountant';

const EXPECTED_EXAMPLE_PHRASES = CRYPTO_ACCOUNTANT_EXAMPLE_PHRASES.map(
  (example: AgentExamplePhrase) => example.phrase
);

const extractExamplePhrases = (agent: AgentConfig): string[] =>
  (agent.examplePhrases ?? []).map((example: AgentExamplePhrase) => example.phrase);

const getToolApprovalMap = (agent: AgentConfig) => agent.toolIdToAgentSpecificToolContext ?? {};

describe('Crypto Accountant agents', () => {
  it('keeps the sandboxed agent aligned with the documented example phrases', () => {
    expect(extractExamplePhrases(CRYPTO_ACCOUNTANT_AGENT)).toEqual(EXPECTED_EXAMPLE_PHRASES);
  });

  it('keeps the full-access agent aligned with the documented example phrases', () => {
    expect(extractExamplePhrases(CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT)).toEqual(
      EXPECTED_EXAMPLE_PHRASES
    );
  });

  it('ensures every example phrase is actionable text for automated tests to run verbatim', () => {
    EXPECTED_EXAMPLE_PHRASES.forEach((example: string) => {
      expect(typeof example).toBe('string');
      expect(example.trim().length).toBeGreaterThan(20);
    });
  });

  it('forces approval for every sandboxed tool and keeps unsandboxed approvals unset', () => {
    const sandboxedApprovals = getToolApprovalMap(CRYPTO_ACCOUNTANT_AGENT);
    expect(Object.keys(sandboxedApprovals)).toHaveLength(CRYPTO_ACCOUNTANT_AGENT.toolIds.length);
    CRYPTO_ACCOUNTANT_AGENT.toolIds.forEach((toolId: ToolId) => {
      expect(sandboxedApprovals[toolId]?.requires_approval).toBe(true);
    });

    expect(getToolApprovalMap(CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT)).toEqual({});
  });
});
