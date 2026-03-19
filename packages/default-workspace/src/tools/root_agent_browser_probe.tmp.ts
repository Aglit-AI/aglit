import { TestHarness } from '@aglit-ai/testing';

async function main() {
  const h = new TestHarness();
  const ok = await h.ensureServerAvailable({ attempts: 20, delayMs: 2000, timeoutMs: 5000 });
  if (!ok) throw new Error('server unavailable');

  const sessionId = `root-browser-probe-${Date.now().toString(36)}`;

  const list = await h.executeTool('p1_browser', { action: 'list' } as any, 'root-agent', {
    timeout: 60000,
    sessionId,
  });

  console.log(
    JSON.stringify(
      { success: list.success, response: list.response, raw: list.rawResult?.content?.[0]?.text },
      null,
      2
    )
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
