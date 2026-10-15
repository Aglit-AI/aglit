'use strict';
const fs = require('node:fs'), readline = require('node:readline');

async function summarize(files) {
  const groups = new Map(), seen = new Set();
  for (const file of files) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024 * 1024) throw Error('Timing input must be a bounded regular log');
    const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      if (line.length > 8192 || !line.startsWith('{"buildTiming":')) continue;
      const record = JSON.parse(line).buildTiming;
      if (record.version !== 1 || record.status !== 'succeeded' || !Number.isSafeInteger(record.elapsedMs) || record.elapsedMs < 0 ||
          ![record.product, record.stage].every(v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v)) ||
          !Number.isFinite(Date.parse(record.startedAt)) || !Number.isFinite(Date.parse(record.finishedAt))) continue;
      const identity = JSON.stringify(record);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const key = `${record.product}/${record.stage}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record.elapsedMs);
    }
  }
  return [...groups.entries()].sort().map(([stage, values]) => {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return { stage, samples: values.length, minSeconds: values[0] / 1000,
      medianSeconds: (values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2) / 1000,
      p95Seconds: values[Math.ceil(values.length * .95) - 1] / 1000, maxSeconds: values.at(-1) / 1000 };
  });
}
if (require.main === module) {
  if (!process.argv[2]) throw Error('Pass explicit build-timings.jsonl or release log paths; no recursive scan is performed');
  summarize(process.argv.slice(2)).then(rows => console.log(JSON.stringify({ stages: rows, note: 'Stages may nest; do not add their durations. Queue, upload and processing are separate from compile.' }, null, 2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { summarize };
