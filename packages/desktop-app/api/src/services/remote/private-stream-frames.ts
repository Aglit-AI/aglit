import { Transform } from 'node:stream';

// The authenticated device relay accepts binary messages up to 64 KiB.
export function privateStreamFrames() {
  return new Transform({transform(bytes:Buffer, _encoding, callback) {
    for (let offset=0; offset<bytes.length; offset+=32768) this.push(bytes.subarray(offset,offset+32768));
    callback();
  }});
}
