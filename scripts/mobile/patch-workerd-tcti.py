#!/usr/bin/env python3
"""Create a separate, hash-pinned diagnostic workerd binary for UTM SE 5.0.8.

Never use as a general workerd compatibility patch. Fix the emulator instead:
https://github.com/allenywang/qemu/tree/codex/fix-tcti-vector-comparisons
"""
import argparse
import hashlib
from pathlib import Path

SOURCE_SHA256 = '7668368477741d63659799d0b4d17e16d362020f3f9d459a23475b5810dc3b16'
RESULT_SHA256 = '2c7ad5df4439f2f3b8584be2630780f542b2bb627d10ff50c809edea936a6469'
OFFSET = 0x24caa08
BEFORE = bytes.fromhex('21a4202f21547f4f21a8e04e401ca16e')
AFTER = bytes.fromhex('800000b40000679e1f2003d51f2003d5')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Original Linux ARM64 workerd 1.20261027.1')
    parser.add_argument('output', type=Path, help='New output path; must not exist')
    args = parser.parse_args()
    data = bytearray(args.source.read_bytes())
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256:
        parser.error('Unsupported input: expected the exact original Linux ARM64 workerd 1.20261027.1')
    if data[OFFSET:OFFSET + len(BEFORE)] != BEFORE:
        parser.error('Instruction sequence does not match; refusing to patch')
    # Equivalent scalar selection in server::worker_create's result conversion:
    # cbz x0, store; fmov d0, x0; nop; nop. Avoid the faulty CMLT gadget.
    data[OFFSET:OFFSET + len(BEFORE)] = AFTER
    if hashlib.sha256(data).hexdigest() != RESULT_SHA256:
        parser.error('Unexpected output digest; no output was written')
    with args.output.open('xb') as output:
        output.write(data)
    args.output.chmod(0o755)
    print(f'{RESULT_SHA256}  {args.output}')


if __name__ == '__main__':
    main()
