const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOL_SCHEMA_DIR = path.join(ROOT, 'packages', 'types', 'schema', 'tool-schemas');

const SPECIAL_WORDS = new Map([
  ['id', 'ID'],
  ['url', 'URL'],
  ['api', 'API'],
  ['ui', 'UI'],
  ['tts', 'TTS'],
  ['stt', 'STT'],
  ['llm', 'LLM'],
  ['mcp', 'MCP'],
  ['sse', 'SSE'],
]);

const makeDescription = key => {
  if (!key || typeof key !== 'string') {
    return 'Value.';
  }
  if (key === 'action') {
    return 'Action to perform.';
  }
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  const words = spaced.split(/\s+/).map(word => {
    const lowered = word.toLowerCase();
    if (SPECIAL_WORDS.has(lowered)) {
      return SPECIAL_WORDS.get(lowered);
    }
    return lowered;
  });
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1) + '.';
};

const isMap = node => YAML.isMap(node);
const isSeq = node => YAML.isSeq(node);

const getMapValue = (map, key) => {
  if (!isMap(map)) return null;
  const item = map.items.find(entry => entry.key && entry.key.value === key);
  return item ? item.value : null;
};

const hasMapKey = (map, key) => {
  if (!isMap(map)) return false;
  return map.items.some(entry => entry.key && entry.key.value === key);
};

const visitSchemaNode = (node, state) => {
  if (!node) return;

  if (isMap(node)) {
    for (const entry of node.items) {
      visitSchemaNode(entry.value, state);
    }

    const propertiesNode = getMapValue(node, 'properties');
    if (isMap(propertiesNode)) {
      for (const prop of propertiesNode.items) {
        const propKey = prop.key && prop.key.value ? String(prop.key.value) : '';
        const propValue = prop.value;
        if (isMap(propValue) && !hasMapKey(propValue, 'description')) {
          propValue.set('description', new YAML.Scalar(makeDescription(propKey)));
          state.changed = true;
          state.added += 1;
        }
        visitSchemaNode(propValue, state);
      }
    }

    const itemsNode = getMapValue(node, 'items');
    if (itemsNode) {
      visitSchemaNode(itemsNode, state);
    }

    const additionalPropsNode = getMapValue(node, 'additionalProperties');
    if (additionalPropsNode && typeof additionalPropsNode === 'object') {
      visitSchemaNode(additionalPropsNode, state);
    }

    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
      const seq = getMapValue(node, key);
      if (isSeq(seq)) {
        for (const entry of seq.items) {
          visitSchemaNode(entry, state);
        }
      }
    }
  } else if (isSeq(node)) {
    for (const entry of node.items) {
      visitSchemaNode(entry, state);
    }
  }
};

const walkFiles = dir => {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.yaml')) {
      files.push(fullPath);
    }
  }
  return files;
};

const main = () => {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const files = walkFiles(TOOL_SCHEMA_DIR);
  let updatedFiles = 0;
  let totalAdded = 0;

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const doc = YAML.parseDocument(content);
    const state = { changed: false, added: 0 };
    visitSchemaNode(doc.contents, state);
    if (state.changed) {
      totalAdded += state.added;
      updatedFiles += 1;
      if (shouldWrite) {
        fs.writeFileSync(filePath, doc.toString());
      }
    }
  }

  const mode = shouldWrite ? 'Wrote' : 'Dry run';
  console.log(`${mode}: ${updatedFiles} files, ${totalAdded} descriptions added.`);
  if (!shouldWrite) {
    console.log('Run with --write to apply changes.');
  }
};

main();
