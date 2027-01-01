// Only recheck a live project. Never retry the SSH exchange or a file
// operation. Each attempt repeats local policy and the shared roster read.
// One roster fetch can take 15s. Leave room for it inside the 45s proxy
// timeout. The Windows worker independently expires after 30s without proof.
export async function recheckProjectOwner(check: () => Promise<unknown>, live: () => boolean) {
  const started = performance.now();
  const delays = [1000, 3000, 6000];
  for (let attempt = 0; ; attempt++) {
    if (!live()) throw Error('Project stream disconnected');
    try {
      await check();
      if (!live()) throw Error('Project stream disconnected');
      return;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const status = 'status' in error ? Number(error.status) : undefined;
      const temporary = status !== undefined ? [408, 500, 502, 503, 504].includes(status)
        : error.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed');
      const delay = delays[attempt];
      if (!temporary || !delay || !live() || performance.now() - started + delay >= 22000) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, delay).unref());
      if (performance.now() - started >= 22000) throw error;
    }
  }
}
