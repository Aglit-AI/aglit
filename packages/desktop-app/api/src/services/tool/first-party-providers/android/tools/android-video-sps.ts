// Read only H.264 decoder geometry/codec from the encoder's Annex-B SPS.
// Capture dimensions (including rotation) come from the native encoder.
export function readAndroidVideoConfiguration(annexB: Buffer) {
  let sps: Buffer | undefined;
  let start = -1;
  for (let i = 0; i <= annexB.length; i++) {
    const prefix =
      i + 3 < annexB.length && annexB[i] === 0 && annexB[i + 1] === 0
        ? annexB[i + 2] === 1
          ? 3
          : annexB[i + 2] === 0 && annexB[i + 3] === 1
            ? 4
            : 0
        : 0;
    if (prefix || i === annexB.length) {
      if (start >= 0 && (annexB[start] & 31) === 7) {
        sps = annexB.subarray(start, i);
        break;
      }
      if (prefix) {
        start = i + prefix;
        i += prefix - 1;
      }
    }
  }
  if (!sps || sps.length < 5) throw new Error('Android encoder omitted H.264 SPS');
  const codec = 'avc1.' + sps.subarray(1, 4).toString('hex');
  const rbsp: number[] = [];
  for (let i = 1; i < sps.length; i++) {
    if (i >= 3 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
    rbsp.push(sps[i]);
  }
  let offset = 0;
  const bits = (count: number) => {
    if (offset + count > rbsp.length * 8) throw new Error('Truncated Android SPS');
    let value = 0;
    for (let i = 0; i < count; i++, offset++)
      value = value * 2 + ((rbsp[offset >> 3] >> (7 - (offset & 7))) & 1);
    return value;
  };
  const ue = (): number => {
    let zeros = 0;
    while (bits(1) === 0) if (++zeros > 24) throw new Error('Invalid Android SPS integer');
    return 2 ** zeros - 1 + bits(zeros);
  };
  const se = () => {
    const value = ue();
    return value & 1 ? (value + 1) / 2 : -value / 2;
  };
  const profile = bits(8);
  bits(16);
  ue();
  let chroma = 1;
  let separateColourPlane = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = ue();
    if (chroma > 3) throw new Error('Invalid Android SPS chroma format');
    if (chroma === 3) separateColourPlane = bits(1);
    ue();
    ue();
    bits(1);
    if (bits(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!bits(1)) continue;
        let last = 8;
        let next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next !== 0) next = (last + se() + 256) % 256;
          last = next === 0 ? last : next;
        }
      }
    }
  }
  ue();
  const order = ue();
  if (order === 0) ue();
  else if (order === 1) {
    bits(1);
    se();
    se();
    const count = ue();
    if (count > 256) throw new Error('Invalid Android SPS order cycle');
    for (let i = 0; i < count; i++) se();
  } else if (order !== 2) throw new Error('Invalid Android SPS order');
  ue();
  bits(1);
  const macroblockWidth = ue() + 1;
  const macroblockHeight = ue() + 1;
  const frameOnly = bits(1);
  if (!frameOnly) bits(1);
  bits(1);
  let left = 0,
    right = 0,
    top = 0,
    bottom = 0;
  if (bits(1)) {
    left = ue();
    right = ue();
    top = ue();
    bottom = ue();
  }
  const chromaArray = separateColourPlane ? 0 : chroma;
  const cropX = chromaArray === 1 || chromaArray === 2 ? 2 : 1;
  const cropY = (chromaArray === 1 ? 2 : 1) * (2 - frameOnly);
  const codedWidth = macroblockWidth * 16 - (left + right) * cropX;
  const codedHeight = macroblockHeight * 16 * (2 - frameOnly) - (top + bottom) * cropY;
  if (codedWidth < 1 || codedHeight < 1 || codedWidth > 8192 || codedHeight > 8192) {
    throw new Error('Invalid Android video dimensions');
  }
  return { codec, codedWidth, codedHeight };
}
