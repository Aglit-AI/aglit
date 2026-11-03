import { setTimeout as pause } from 'node:timers/promises';

const messages = {
  prepare: 'Demo source is ready.',
  'check-math': 'Arithmetic check passed: 6 × 7 = 42.',
  'check-json': 'JSON check passed: the demo payload round-trips correctly.',
  complete: 'Dummy pipeline completed. No external services or release targets were changed.',
};
const step = process.argv[2];
if (!Object.hasOwn(messages, step)) throw new Error('Select a declared dummy pipeline step.');
console.log(`[dummy-pipeline-test] Starting ${step}`);
await pause(1200);
if (step === 'check-math' && 6 * 7 !== 42) throw new Error('Arithmetic check failed.');
if (step === 'check-json') {
  const input = { name: 'dummy-pipeline-test', ready: true, count: 3 };
  if (JSON.stringify(JSON.parse(JSON.stringify(input))) !== JSON.stringify(input))
    throw new Error('JSON round-trip failed.');
}
console.log(messages[step]);
