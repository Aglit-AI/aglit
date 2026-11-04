'use strict';
const {Transform} = require('node:stream');
const {StringDecoder} = require('node:string_decoder');

// Inline maps are debugger data, not executable code. Keep the private source
// gateway streaming while discarding their potentially megabyte-sized lines.
function stripInlineDevSourcemap() {
  const decoder = new StringDecoder('utf8');
  const marker = '//# sourceMappingURL=data:';
  let prefix = '', start = true, discard = false;
  const consume = (text, stream) => {
    let offset = 0, output = '';
    while (offset < text.length) {
      if (discard) {
        const end = text.indexOf('\n', offset);
        if (end < 0) break;
        output += '\n'; offset = end + 1; discard = false; start = true;
      } else if (start) {
        prefix += text[offset++];
        if (marker.startsWith(prefix)) {
          if (prefix === marker) { prefix = ''; discard = true; }
        } else {
          output += prefix; start = prefix.endsWith('\n'); prefix = '';
        }
      } else {
        const end = text.indexOf('\n', offset);
        if (end < 0) { output += text.slice(offset); break; }
        output += text.slice(offset, end + 1); offset = end + 1; start = true;
      }
    }
    if (output) stream.push(output);
  };
  return new Transform({
    transform(chunk, _encoding, done) { consume(decoder.write(chunk), this); done(); },
    flush(done) { consume(decoder.end(), this); if (prefix) this.push(prefix); done(); },
  });
}
module.exports = {stripInlineDevSourcemap};
