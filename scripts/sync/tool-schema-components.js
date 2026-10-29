const fs = require('node:fs');
const path = require('node:path');
const yaml = require('./types-tooling.cjs').load('yaml');

/** Import only referenced OpenAPI components into the tool generator's shared definitions. */
function createComponentCollector(definitions) {
  const imported = new Set();
  const documents = new Map();
  const visited = new WeakMap();
  function collect(value, sourceFile) {
    if (!value || typeof value !== 'object') return;
    let sources = visited.get(value);
    if (!sources) visited.set(value, (sources = new Set()));
    if (sources.has(sourceFile)) return;
    sources.add(sourceFile);
    const reference = value.$ref;
    if (typeof reference === 'string' && reference.includes('#/components/schemas/')) {
      const [filename, pointer] = reference.split('#');
      const targetFile = filename ? path.resolve(path.dirname(sourceFile), filename) : sourceFile;
      const key = `${targetFile}#${pointer}`;
      if (!imported.has(key)) {
        imported.add(key);
        if (!documents.has(targetFile)) documents.set(targetFile, yaml.parse(fs.readFileSync(targetFile, 'utf8')));
        const component = pointer.split('/').slice(1).reduce((node, part) =>
          node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], documents.get(targetFile));
        if (!component) throw new Error(`Unresolved tool schema reference: ${key}`);
        const name = pointer.split('/').at(-1);
        if (definitions[name] && JSON.stringify(definitions[name]) !== JSON.stringify(component)) {
          throw new Error(`Conflicting tool schema component: ${name}`);
        }
        definitions[name] = component;
        collect(component, targetFile);
      }
    }
    for (const child of Object.values(value)) collect(child, sourceFile);
  }
  return collect;
}

module.exports = { createComponentCollector };
