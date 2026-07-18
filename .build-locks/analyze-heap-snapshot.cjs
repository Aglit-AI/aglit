const fs = require('node:fs');
const zlib = require('node:zlib');

const snapshotPath = process.argv[2];
if (!snapshotPath) throw new Error('heap snapshot gzip path required');

const names = new Map();
const types = [
  'hidden', 'array', 'string', 'object', 'code', 'closure', 'regexp', 'number',
  'native', 'synthetic', 'concatenated string', 'sliced string', 'symbol', 'bigint',
  'object shape',
];
const typeTotals = types.map(() => ({ count: 0, bytes: 0, edges: 0 }));
let phase = 'header';
let carry = '';
let nodeField = 0;
let nodeType = 0;
let nodeName = 0;
let nodeSize = 0;
let nodeEdges = 0;
let stringIndex = 0;
let stringRaw = '';
let inString = false;
let escaped = false;

function finishNodeField(value) {
  if (nodeField === 0) nodeType = value;
  else if (nodeField === 1) nodeName = value;
  else if (nodeField === 3) nodeSize = value;
  else if (nodeField === 4) nodeEdges = value;
  nodeField += 1;
  if (nodeField !== 7) return;
  nodeField = 0;
  const total = typeTotals[nodeType] || typeTotals[0];
  total.count += 1;
  total.bytes += nodeSize;
  total.edges += nodeEdges;
  const prior = names.get(nodeName);
  if (prior) {
    prior.count += 1;
    prior.bytes += nodeSize;
    prior.edges += nodeEdges;
  } else {
    names.set(nodeName, { type: nodeType, count: 1, bytes: nodeSize, edges: nodeEdges });
  }
}

function consumeNodes(text) {
  let token = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char >= '0' && char <= '9') {
      token += char;
      continue;
    }
    if (token) {
      finishNodeField(Number(token));
      token = '';
    }
    if (char === ']') {
      phase = 'edges';
      return text.slice(i + 1);
    }
  }
  carry = token;
  return '';
}

function consumeStrings(text) {
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (!inString) {
      if (char === ']') {
        phase = 'done';
        return;
      }
      if (char === '"') {
        inString = true;
        escaped = false;
        stringRaw = '';
      }
      continue;
    }
    if (escaped) {
      stringRaw += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      stringRaw += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      const aggregate = names.get(stringIndex);
      if (aggregate) {
        try {
          aggregate.name = JSON.parse(`"${stringRaw}"`);
        } catch {
          aggregate.name = stringRaw;
        }
      }
      stringIndex += 1;
      inString = false;
      stringRaw = '';
      continue;
    }
    stringRaw += char;
  }
}

const input = fs.createReadStream(snapshotPath).pipe(zlib.createGunzip());
input.setEncoding('utf8');
input.on('data', chunk => {
  let text = carry + chunk;
  carry = '';
  if (phase === 'header') {
    const marker = '"nodes":[';
    const index = text.indexOf(marker);
    if (index < 0) {
      carry = text.slice(-marker.length);
      return;
    }
    phase = 'nodes';
    text = text.slice(index + marker.length);
  }
  if (phase === 'nodes') {
    text = consumeNodes(text);
  }
  if (phase === 'edges') {
    const marker = '"strings":[';
    const index = text.indexOf(marker);
    if (index < 0) {
      carry = text.slice(-marker.length);
      return;
    }
    phase = 'strings';
    text = text.slice(index + marker.length);
  }
  if (phase === 'strings') consumeStrings(text);
});
input.on('end', () => {
  const top = [...names.values()]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 100)
    .map(value => ({
      type: types[value.type] || String(value.type),
      name: value.name || '<unnamed>',
      count: value.count,
      mb: Number((value.bytes / 1024 / 1024).toFixed(2)),
      edges: value.edges,
    }));
  console.log(JSON.stringify({
    typeTotals: typeTotals.map((value, index) => ({
      type: types[index],
      count: value.count,
      mb: Number((value.bytes / 1024 / 1024).toFixed(2)),
      edges: value.edges,
    })).sort((a, b) => b.mb - a.mb),
    top,
  }, null, 2));
});
