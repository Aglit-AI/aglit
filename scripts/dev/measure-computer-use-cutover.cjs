const { readFileSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');

const intervalMs = 250;
const maxGapMs = 2000;

async function probe(descriptorPath, startedAt, dispatchMs) {
 const timestamp = new Date().toISOString();
 let outcome = 'invalid-descriptor';
 try {
  const { httpBaseUrl, token } = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  const endpoint = new URL(httpBaseUrl);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' ||
      endpoint.username || endpoint.password || typeof token !== 'string' || !token) {
   throw Error('Expected a local native API descriptor');
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/system/security/remote-sessions';
  endpoint.search = '';
  endpoint.hash = '';
  outcome = 'unreachable';
  const response = await fetch(endpoint, {
   headers: { 'x-aglit-sdk-authorization': token },
   redirect: 'error',
   signal: AbortSignal.timeout(1000),
  });
  await response.body?.cancel();
  outcome = response.status;
 } catch {}
 const completedMs = Math.round(performance.now() - startedAt);
 const sample = { timestamp, dispatchMs, completedMs, outcome };
 console.log(JSON.stringify(sample));
 return sample;
}

async function measure(descriptorPath, durationMs) {
 const startedAt = performance.now();
 const pending = [];
 while (performance.now() - startedAt < durationMs) {
  const elapsed = performance.now() - startedAt;
  pending.push(probe(descriptorPath, startedAt, Math.round(elapsed)));
  const next = (Math.floor(elapsed / intervalMs) + 1) * intervalMs;
  await sleep(Math.max(1, Math.ceil(Math.min(next, durationMs) - (performance.now() - startedAt))));
 }
 const samples = await Promise.all(pending);
 const successes = samples.filter(({ outcome, completedMs }) =>
  outcome >= 200 && outcome < 300 && completedMs <= durationMs,
 ).map(({ completedMs }) => completedMs).sort((left, right) => left - right);
 const boundaries = [0, ...successes, durationMs];
 const longestGapMs = boundaries.slice(1).reduce((longest, time, index) =>
  Math.max(longest, time - boundaries[index]), 0);
 const passed = successes.length >= 2 && longestGapMs <= maxGapMs;
 console.log(JSON.stringify({ intervalMs, durationMs, samples: samples.length, successfulSamples: successes.length, longestGapMs, maxGapMs, passed }));
 if (!passed) process.exitCode = 1;
}

if (require.main === module) {
 const [descriptorPath, duration] = process.argv.slice(2);
 const durationMs = Number(duration) * 1000;
 if (!descriptorPath || !Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 900000) {
  console.error('Usage: node scripts/dev/measure-computer-use-cutover.cjs <native-api-descriptor> <1–900 seconds>');
  process.exitCode = 2;
 } else {
  void measure(descriptorPath, durationMs).catch(() => { process.exitCode = 1; });
 }
}
