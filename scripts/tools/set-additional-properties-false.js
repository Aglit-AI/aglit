const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOL_SCHEMA_DIR = path.join(ROOT, 'packages', 'types', 'schema', 'tool-schemas');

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

const isObjectSchemaWithProps = node => {
  if (!isMap(node)) return false;
  const typeNode = getMapValue(node, 'type');
  const hasProps = isMap(getMapValue(node, 'properties'));
  if (!hasProps) return false;
  if (!typeNode) return true;
  return String(typeNode.value) === 'object';
};

const visitNode = (node, state) => {
  if (!node) return;

  if (isMap(node)) {
    if (isObjectSchemaWithProps(node) && !hasMapKey(node, 'additionalProperties')) {
      node.set('additionalProperties', new YAML.Scalar(false));
      state.changed = true;
      state.added += 1;
    }

    for (const entry of node.items) {
      visitNode(entry.value, state);
    }
  } else if (isSeq(node)) {
    for (const entry of node.items) {
      visitNode(entry, state);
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
    if (doc.errors.length) {
      throw new Error(`YAML parse error in ${filePath}: ${doc.errors[0].message}`);
    }
    const state = { changed: false, added: 0 };
    visitNode(doc.contents, state);
    if (state.changed) {
      totalAdded += state.added;
      updatedFiles += 1;
      if (shouldWrite) {
        fs.writeFileSync(filePath, doc.toString());
      }
    }
  }

  const mode = shouldWrite ? 'Wrote' : 'Dry run';
  console.log(`${mode}: ${updatedFiles} files, ${totalAdded} additionalProperties added.`);
  if (!shouldWrite) {
    console.log('Run with --write to apply changes.');
  }
};

main();
