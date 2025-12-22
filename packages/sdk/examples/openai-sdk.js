async function runOpenAIExample() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.log('[openai] skipped: OPENAI_API_KEY not set');
    return { skipped: true };
  }

  let OpenAI;
  try {
    ({ default: OpenAI } = await import('openai'));
  } catch (err) {
    console.warn('[openai] skipped: openai package not available', err);
    return { skipped: true };
  }

  const model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
  const client = new OpenAI({ apiKey });

  try {
    const response = await client.chat.completions.create({
      model,
      messages: [{ role: 'user', content: 'Say hello from the OpenAI SDK.' }],
      max_tokens: 64,
    });

    const text = response.choices?.[0]?.message?.content ?? '';
    return {
      model: response.model,
      text,
    };
  } catch (err) {
    return {
      skipped: true,
      reason: err?.message ?? 'OpenAI request failed',
    };
  }
}

module.exports = { runOpenAIExample };
