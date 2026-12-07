'use strict';

const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const createSessionLifecycle = require(process.env.TEST_SESSION_LIFECYCLE_MODULE ?? './sqlite-session-lifecycle.cjs');

test('keeps Claude reported cost across turns without replacing ChatGPT estimated cost', () => {
  const database = new DatabaseSync(':memory:');
  try {
    database.exec('CREATE TABLE task_runtime_runs (id TEXT, session_id TEXT, state TEXT, started_at INTEGER)');
    const lifecycle = createSessionLifecycle({
      exec: sql => database.exec(sql),
      prepare: sql => {
        const statement = database.prepare(sql);
        statement.setAllowUnknownNamedParameters(true);
        return statement;
      },
    }, operation => (...args) => {
      database.exec('BEGIN');
      try {
        const result = operation(...args);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    });
    const record = (sessionId, turnId, model, providerCostUsd) => lifecycle('session.lifecycle.modelUsage', {
      employeeId: 'employee', sessionId, threadId: turnId, turnId, cumulativeTokens: 28,
      model, inputTokens: 24, outputTokens: 4, cachedInputTokens: 8, providerCostUsd,
    });
    const read = sessionId => lifecycle('session.lifecycle.sessionModelUsage', { employeeId: 'employee', sessionId });

    assert.equal(record('claude-chat', 'turn-1', 'claude-sonnet-4-6', 0.125), true);
    assert.equal(record('claude-chat', 'turn-1', 'claude-sonnet-4-6', 0.125), false);
    assert.equal(record('claude-chat', 'turn-2', 'claude-sonnet-4-6', 0.25), true);
    assert.equal(record('chatgpt-chat', 'turn-3', 'gpt-5', undefined), true);

    const [claude] = read('claude-chat');
    assert.deepEqual({ ...claude }, {
      model: 'claude-sonnet-4-6', inputTokens: 48, outputTokens: 8, cachedInputTokens: 16, providerCostUsd: 0.375,
    });
    const [chatgpt] = read('chatgpt-chat');
    assert.deepEqual({ ...chatgpt }, {
      model: 'gpt-5', inputTokens: 24, outputTokens: 4, cachedInputTokens: 8, providerCostUsd: null,
    });
  } finally {
    database.close();
  }
});
