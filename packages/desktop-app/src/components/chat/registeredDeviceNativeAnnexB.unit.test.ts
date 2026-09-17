import {
  avcCFromSpsPps,
  findSpsPps,
  nalsToLengthPrefixed,
  splitAnnexBNals,
} from './registeredDeviceNativeAnnexB';

describe('registeredDeviceNativeAnnexB', () => {
  it('converts an iPhone Annex-B keyframe into avcC plus length-prefixed NALs', () => {
    const annexB = Uint8Array.from(
      Buffer.from('0000000127420032ab402500a0f7680000000128ce3c80000000010605324756', 'hex')
    );
    const nals = splitAnnexBNals(annexB);
    expect(nals.map(nal => nal[0] & 0x1f)).toEqual([7, 8, 6]);
    const sets = findSpsPps(nals);
    expect(sets).not.toBeNull();
    const avcC = avcCFromSpsPps(sets!.sps, sets!.pps);
    expect(avcC[0]).toBe(1);
    expect(avcC[1]).toBe(0x42);
    expect(avcC[2]).toBe(0x00);
    expect(avcC[3]).toBe(0x32);
    const prefixed = nalsToLengthPrefixed(nals);
    expect(prefixed.subarray(0, 4)).toEqual(Uint8Array.from([0, 0, 0, sets!.sps.length]));
  });
});
