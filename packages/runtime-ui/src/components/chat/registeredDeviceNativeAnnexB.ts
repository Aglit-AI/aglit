/** Annex-B H.264 access units from the native iPhone/Android wire. */

export function splitAnnexBNals(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let index = 0;
  const startAt = (from: number): { at: number; size: number } | null => {
    for (let cursor = from; cursor + 2 < data.length; cursor += 1) {
      if (data[cursor] !== 0 || data[cursor + 1] !== 0) continue;
      if (data[cursor + 2] === 1) return { at: cursor, size: 3 };
      if (cursor + 3 < data.length && data[cursor + 2] === 0 && data[cursor + 3] === 1) {
        return { at: cursor, size: 4 };
      }
    }
    return null;
  };
  let current = startAt(0);
  while (current) {
    const payloadStart = current.at + current.size;
    const next = startAt(payloadStart);
    const payloadEnd = next ? next.at : data.length;
    if (payloadEnd > payloadStart) nals.push(data.subarray(payloadStart, payloadEnd));
    current = next;
    index += 1;
    if (index > 1024) break;
  }
  return nals;
}

export function nalsToLengthPrefixed(nals: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const nal of nals) total += 4 + nal.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const nal of nals) {
    out[offset] = (nal.length >>> 24) & 0xff;
    out[offset + 1] = (nal.length >>> 16) & 0xff;
    out[offset + 2] = (nal.length >>> 8) & 0xff;
    out[offset + 3] = nal.length & 0xff;
    out.set(nal, offset + 4);
    offset += 4 + nal.length;
  }
  return out;
}

export function avcCFromSpsPps(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  if (sps.length < 4 || sps.length > 0xffff || pps.length < 1 || pps.length > 0xffff) {
    throw new Error('Invalid H.264 parameter sets');
  }
  const out = new Uint8Array(11 + sps.length + pps.length);
  out[0] = 1;
  out[1] = sps[1];
  out[2] = sps[2];
  out[3] = sps[3];
  out[4] = 0xff;
  out[5] = 0xe1;
  out[6] = (sps.length >> 8) & 0xff;
  out[7] = sps.length & 0xff;
  out.set(sps, 8);
  const offset = 8 + sps.length;
  out[offset] = 1;
  out[offset + 1] = (pps.length >> 8) & 0xff;
  out[offset + 2] = pps.length & 0xff;
  out.set(pps, offset + 3);
  return out;
}

export function findSpsPps(nals: Uint8Array[]): { sps: Uint8Array; pps: Uint8Array } | null {
  let sps: Uint8Array | undefined;
  let pps: Uint8Array | undefined;
  for (const nal of nals) {
    const type = nal[0] & 0x1f;
    if (type === 7) sps = nal;
    if (type === 8) pps = nal;
  }
  return sps && pps ? { sps, pps } : null;
}

/**
 * Baseline H.264 never reorders frames, but an SPS without VUI
 * bitstream_restriction makes Chromium's macOS decoder hold a full DPB of
 * output (about 5 frames, ~170 ms at 30 fps) and keep the last frames of a
 * motion until later ones arrive. Returns the SPS with a minimal VUI that
 * declares max_num_reorder_frames = 0, or null when the SPS is not Baseline,
 * already carries VUI, or cannot be parsed.
 */
export function withNoReorderVui(sps: Uint8Array): Uint8Array | null {
  if (sps.length < 4 || (sps[0] & 0x1f) !== 7 || sps[1] !== 66) return null;
  const rbsp: number[] = [];
  for (let index = 0; index < sps.length; index += 1) {
    const length = rbsp.length;
    if (sps[index] === 3 && length >= 2 && rbsp[length - 1] === 0 && rbsp[length - 2] === 0) continue;
    rbsp.push(sps[index]);
  }
  const totalBits = rbsp.length * 8;
  let position = 8;
  const bit = (): number => {
    if (position >= totalBits) throw new Error('SPS ended early');
    const value = (rbsp[position >> 3] >> (7 - (position & 7))) & 1;
    position += 1;
    return value;
  };
  const bits = (count: number): number => {
    let value = 0;
    for (let index = 0; index < count; index += 1) value = value * 2 + bit();
    return value;
  };
  const ue = (): number => {
    let zeros = 0;
    while (bit() === 0) {
      zeros += 1;
      if (zeros > 31) throw new Error('Invalid SPS Exp-Golomb value');
    }
    return 2 ** zeros - 1 + bits(zeros);
  };
  const se = (): number => {
    const value = ue();
    return value % 2 ? (value + 1) / 2 : -value / 2;
  };
  let vuiPosition: number;
  let maxRefFrames: number;
  try {
    bits(24); // profile_idc, constraint flags, level_idc
    ue(); // seq_parameter_set_id
    ue(); // log2_max_frame_num_minus4
    const pocType = ue();
    if (pocType === 0) {
      ue();
    } else if (pocType === 1) {
      bit();
      se();
      se();
      const cycle = ue();
      for (let index = 0; index < cycle; index += 1) se();
    }
    maxRefFrames = ue();
    bit(); // gaps_in_frame_num_value_allowed_flag
    ue(); // pic_width_in_mbs_minus1
    ue(); // pic_height_in_map_units_minus1
    if (!bit()) bit(); // frame_mbs_only_flag, mb_adaptive_frame_field_flag
    bit(); // direct_8x8_inference_flag
    if (bit()) {
      ue();
      ue();
      ue();
      ue();
    }
    vuiPosition = position;
    if (bit()) return null; // Keep an encoder's own VUI untouched.
  } catch {
    return null;
  }
  const out: number[] = [];
  let pending = 0;
  let pendingBits = 0;
  const put = (value: number) => {
    pending = pending * 2 + value;
    pendingBits += 1;
    if (pendingBits === 8) {
      out.push(pending);
      pending = 0;
      pendingBits = 0;
    }
  };
  const putUe = (value: number) => {
    const coded = value + 1;
    const length = Math.floor(Math.log2(coded));
    for (let index = 0; index < length; index += 1) put(0);
    for (let index = length; index >= 0; index -= 1) put(Math.floor(coded / 2 ** index) % 2);
  };
  position = 8;
  while (position < vuiPosition) put(bit());
  put(1); // vui_parameters_present_flag
  // aspect ratio, overscan, video signal, chroma location, timing,
  // NAL HRD, VCL HRD and pic_struct are all absent.
  for (let index = 0; index < 8; index += 1) put(0);
  put(1); // bitstream_restriction_flag
  put(1); // motion_vectors_over_pic_boundaries_flag
  putUe(2); // max_bytes_per_pic_denom
  putUe(1); // max_bits_per_mb_denom
  putUe(16); // log2_max_mv_length_horizontal
  putUe(16); // log2_max_mv_length_vertical
  putUe(0); // max_num_reorder_frames
  putUe(Math.max(1, maxRefFrames)); // max_dec_frame_buffering
  put(1); // rbsp_stop_one_bit
  while (pendingBits !== 0) put(0);
  const nal: number[] = [sps[0]];
  let zeros = 0;
  for (const value of out) {
    if (zeros >= 2 && value <= 3) {
      nal.push(3);
      zeros = 0;
    }
    nal.push(value);
    zeros = value === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(nal);
}
