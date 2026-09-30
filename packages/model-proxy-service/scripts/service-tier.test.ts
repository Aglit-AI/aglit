import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadConfigFromEnv,
  maybeRewriteCodexReasoningEffort,
  maybeRewriteFastPriorityServiceTier,
  maybeRewriteResponsesContinuation,
  updateResponsesContinuationState,
} from '../src/server.ts';

test('model proxy allows fast and priority service tiers by default', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
  } as NodeJS.ProcessEnv);

  assert.equal(config.codexDisableFastPriorityServiceTier, false);
});

test('default proxy forwards fast and priority without changing model or reasoning', () => {
  const config = loadConfigFromEnv({ MODEL_PROXY_BACKEND: 'codex' } as NodeJS.ProcessEnv);
  for (const serviceTier of ['fast', 'priority']) {
    const body = Buffer.from(
      JSON.stringify({
        model: 'gpt-6-astra',
        reasoning: { effort: 'high' },
        input: 'ping',
        service_tier: serviceTier,
      })
    );
    const result = maybeRewriteFastPriorityServiceTier(body, config);
    assert.equal(result.body, body);
    assert.equal(result.rewrite.applied, false);
  }
});

test('model proxy allows explicit opt-in to fast and priority service tiers', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER: 'false',
  } as NodeJS.ProcessEnv);

  assert.equal(config.codexDisableFastPriorityServiceTier, false);
});

test('model proxy supports an explicit emergency disable for fast and priority tiers', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER: 'true',
  } as NodeJS.ProcessEnv);

  assert.equal(config.codexDisableFastPriorityServiceTier, true);
});

test('model proxy strips priority and fast service_tier values when disabled', () => {
  for (const serviceTier of ['priority', 'fast']) {
    const body = Buffer.from(
      JSON.stringify({ model: 'gpt-5.6-sol', input: 'ping', service_tier: serviceTier }),
      'utf8'
    );
    const result = maybeRewriteFastPriorityServiceTier(body, {
      codexDisableFastPriorityServiceTier: true,
    } as Parameters<typeof maybeRewriteFastPriorityServiceTier>[1]);

    assert.equal(result.rewrite.applied, true);
    assert.equal(result.rewrite.reason, 'fast_priority_service_tier_removed');
    assert.equal(JSON.parse(result.body.toString('utf8')).service_tier, undefined);
  }
});

test('model proxy keeps normal service_tier values unchanged', () => {
  const body = Buffer.from(
    JSON.stringify({ model: 'gpt-5.6-sol', input: 'ping', service_tier: 'default' }),
    'utf8'
  );
  const result = maybeRewriteFastPriorityServiceTier(body, {
    codexDisableFastPriorityServiceTier: true,
  } as Parameters<typeof maybeRewriteFastPriorityServiceTier>[1]);

  assert.equal(result.rewrite.applied, false);
  assert.equal(JSON.parse(result.body.toString('utf8')).service_tier, 'default');
});

test('model proxy preserves task reasoning by default', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
  } as NodeJS.ProcessEnv);

  assert.equal(config.codexForceReasoningEffort, null);
});

test('model proxy can opt out of forced Codex reasoning effort', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT: 'none',
  } as NodeJS.ProcessEnv);

  assert.equal(config.codexForceReasoningEffort, null);
});

test('model proxy rewrites Codex reasoning effort to medium', () => {
  const body = Buffer.from(
    JSON.stringify({
      model: 'gpt-5.6-sol',
      input: 'ping',
      reasoning: { effort: 'high', summary: 'auto' },
      reasoning_effort: 'high',
      model_reasoning_effort: 'high',
    }),
    'utf8'
  );
  const result = maybeRewriteCodexReasoningEffort(body, {
    codexForceReasoningEffort: 'medium',
  } as Parameters<typeof maybeRewriteCodexReasoningEffort>[1]);
  const forwarded = JSON.parse(result.body.toString('utf8'));

  assert.equal(result.rewrite.applied, true);
  assert.equal(result.rewrite.reason, 'reasoning_effort_forced');
  assert.equal(forwarded.reasoning.effort, 'medium');
  assert.equal(forwarded.reasoning.summary, 'auto');
  assert.equal(forwarded.reasoning_effort, 'medium');
  assert.equal(forwarded.model_reasoning_effort, 'medium');
});

test('model proxy leaves responses stateful rewrite disabled by default', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
  } as NodeJS.ProcessEnv);

  assert.equal(config.responsesStatefulRewriteEnabled, false);
});

test('model proxy supports explicit opt-in to responses stateful rewrite', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_RESPONSES_STATEFUL_REWRITE: 'true',
  } as NodeJS.ProcessEnv);

  assert.equal(config.responsesStatefulRewriteEnabled, true);
});

test('responses stateful rewrite reduces a full transcript to the new turn', () => {
  const runtimeState = {
    responsesContinuations: new Map(),
  } as Parameters<typeof maybeRewriteResponsesContinuation>[2];
  const metadata = {
    authenticatedUserEmail: 'brian@example.com',
    deviceId: 'Dev-Box',
    sessionId: 'session-1',
    poolId: 'default',
    codexHome: '/tmp/codex-home-a',
  };
  const firstUser = {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'one' }],
  };
  const firstAssistant = {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'two' }],
  };
  const secondUser = {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'three' }],
  };
  const first = maybeRewriteResponsesContinuation(
    Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', store: false, input: [firstUser] })),
    { responsesStatefulRewriteEnabled: true } as Parameters<
      typeof maybeRewriteResponsesContinuation
    >[1],
    runtimeState,
    metadata
  );

  assert.equal(first.rewrite.reason, 'priming_store_true_no_prior_response');
  assert.equal(JSON.parse(first.body.toString('utf8')).store, true);

  updateResponsesContinuationState(runtimeState, first.capture, {
    responseCompleted: true,
    responseId: 'resp_stateful_1234567890',
    outputItemJsons: [JSON.stringify(firstAssistant)],
  } as Parameters<typeof updateResponsesContinuationState>[2]);

  const second = maybeRewriteResponsesContinuation(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        store: false,
        input: [firstUser, firstAssistant, secondUser],
      })
    ),
    { responsesStatefulRewriteEnabled: true } as Parameters<
      typeof maybeRewriteResponsesContinuation
    >[1],
    runtimeState,
    metadata
  );
  const rewritten = JSON.parse(second.body.toString('utf8'));

  assert.equal(second.rewrite.applied, true);
  assert.equal(second.rewrite.reason, 'applied');
  assert.equal(rewritten.previous_response_id, 'resp_stateful_1234567890');
  assert.deepEqual(rewritten.input, [secondUser]);
  assert.equal(rewritten.store, true);

  const otherAccount = maybeRewriteResponsesContinuation(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        store: false,
        input: [firstUser, firstAssistant, secondUser],
      })
    ),
    { responsesStatefulRewriteEnabled: true } as Parameters<
      typeof maybeRewriteResponsesContinuation
    >[1],
    runtimeState,
    { ...metadata, codexHome: '/tmp/codex-home-b' }
  );
  const otherAccountBody = JSON.parse(otherAccount.body.toString('utf8'));
  assert.equal(otherAccount.rewrite.applied, false);
  assert.equal(otherAccount.rewrite.reason, 'priming_store_true_no_prior_response');
  assert.equal(otherAccountBody.previous_response_id, undefined);
  assert.deepEqual(otherAccountBody.input, [firstUser, firstAssistant, secondUser]);

  const rejectedContinuationFallback = maybeRewriteResponsesContinuation(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        store: false,
        input: [firstUser, firstAssistant, secondUser],
      })
    ),
    { responsesStatefulRewriteEnabled: true } as Parameters<
      typeof maybeRewriteResponsesContinuation
    >[1],
    runtimeState,
    metadata,
    { ignorePriorState: true }
  );
  const fallbackBody = JSON.parse(rejectedContinuationFallback.body.toString('utf8'));
  assert.equal(rejectedContinuationFallback.rewrite.applied, false);
  assert.equal(
    rejectedContinuationFallback.rewrite.reason,
    'upstream_rejected_continuation_fallback'
  );
  assert.equal(fallbackBody.previous_response_id, undefined);
  assert.deepEqual(fallbackBody.input, [firstUser, firstAssistant, secondUser]);
});

test('model proxy ignores obsolete Codex responses body byte caps', () => {
  const config = loadConfigFromEnv({
    HOME: '/tmp',
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_CODEX_MAX_RESPONSES_BODY_BYTES: '1234',
  } as NodeJS.ProcessEnv);

  assert.equal('codexMaxResponsesBodyBytes' in config, false);
});

test('default reasoning is medium while explicit task complexity is preserved', () => {
  const config = loadConfigFromEnv({ MODEL_PROXY_BACKEND: 'codex' } as NodeJS.ProcessEnv);
  for (const effort of [undefined, 'low', 'medium', 'high']) {
    const payload = {
      model: 'gpt-5.6-sol',
      input: 'ping',
      reasoning: { summary: 'auto', ...(effort ? { effort } : {}) },
    };
    const body = Buffer.from(JSON.stringify(payload));
    const result = maybeRewriteCodexReasoningEffort(body, config);
    const forwarded = JSON.parse(result.body.toString('utf8'));
    assert.equal(forwarded.reasoning.effort, effort ?? 'medium');
    assert.equal(forwarded.reasoning.summary, 'auto');
    if (effort) assert.equal(result.body, body);
  }
});
