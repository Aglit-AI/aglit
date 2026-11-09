/** Linear PCM16 mono resample. Used at the Codex/provider boundary; providers do not share a rate. */
export function resamplePcm16(input: Buffer, fromRate: number, toRate: number): Buffer {
  if (!Number.isInteger(fromRate) || !Number.isInteger(toRate) || fromRate < 8000 || toRate < 8000 || fromRate > 48000 || toRate > 48000)
    throw new Error('Invalid voice sample rate');
  const samples = Math.floor(input.length / 2);
  if (fromRate === toRate) return Buffer.from(input.subarray(0, samples * 2));
  const outSamples = Math.max(0, Math.round(samples * toRate / fromRate));
  const out = Buffer.alloc(outSamples * 2);
  if (!samples || !outSamples) return out;
  for (let index = 0; index < outSamples; index++) {
    const position = index * fromRate / toRate;
    const left = Math.floor(position);
    const right = Math.min(left + 1, samples - 1);
    const fraction = position - left;
    const start = input.readInt16LE(left * 2);
    const end = input.readInt16LE(right * 2);
    const value = Math.round(start + (end - start) * fraction);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, value)), index * 2);
  }
  return out;
}
