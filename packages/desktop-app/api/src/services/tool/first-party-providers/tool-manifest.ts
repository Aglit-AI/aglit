import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

export interface FirstPartyToolDefinition {
  id: string;
  provider: string;
  sourcePath: string;
}

const PROVIDERS_ROOT = path.resolve(__dirname);

const ALLOWED_PROPERTY_NAMES = new Set(['id', 'name', 'toolId']);

const isSkippableDirectory = (dirName: string): boolean =>
  dirName.startsWith('.') ||
  dirName === '__tests__' ||
  dirName === '__mocks__' ||
  dirName === 'mocks' ||
  dirName === 'fixtures';

const isTestFile = (fileName: string): boolean =>
  /(?:\.(?:e2e|unit|integration|standalone))?\.test\.ts$/.test(fileName) ||
  fileName.endsWith('.spec.ts');

const isToolSourceFile = (fileName: string): boolean =>
  fileName.endsWith('.ts') && !fileName.endsWith('.d.ts') && !isTestFile(fileName);

const extractToolIdsFromSource = (sourceText: string): string[] => {
  const sourceFile = ts.createSourceFile(
    'tool.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const ids = new Set<string>();

  const register = (value: string | undefined) => {
    if (value && value.startsWith('p1_')) {
      ids.add(value);
    }
  };

  const getPropertyName = (name: ts.PropertyName): string | undefined => {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
      return name.text;
    }
    return undefined;
  };

  const visit = (node: ts.Node) => {
    if (ts.isReturnStatement(node) && node.expression && ts.isStringLiteralLike(node.expression)) {
      register(node.expression.text);
    } else if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer)) {
      const propertyName = getPropertyName(node.name);
      if (propertyName && ALLOWED_PROPERTY_NAMES.has(propertyName)) {
        register(node.initializer.text);
      }
    } else if (
      ts.isPropertyDeclaration(node) &&
      node.initializer &&
      ts.isStringLiteralLike(node.initializer) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      const propertyName = (node.name as ts.Identifier | ts.StringLiteral).text;
      if (ALLOWED_PROPERTY_NAMES.has(propertyName)) {
        register(node.initializer.text);
      }
    } else if (
      // Detect schemaTool('p1_...') or this.schemaTool('p1_...') calls
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const callee = node.expression;
      const isSchemaTool =
        (ts.isIdentifier(callee) && callee.text === 'schemaTool') ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.name) &&
          callee.name.text === 'schemaTool');
      if (isSchemaTool) {
        register((node.arguments[0] as ts.StringLiteral).text);
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sourceFile, visit);
  return Array.from(ids);
};

export const collectFirstPartyToolDefinitions = (): FirstPartyToolDefinition[] => {
  if (!fs.existsSync(PROVIDERS_ROOT)) {
    return [];
  }

  const results = new Map<string, FirstPartyToolDefinition>();

  const walk = (currentDir: string, provider: string) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (isSkippableDirectory(entry.name)) {
          continue;
        }
        walk(path.join(currentDir, entry.name), provider);
        continue;
      }

      if (!entry.isFile() || !isToolSourceFile(entry.name)) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      const source = fs.readFileSync(fullPath, 'utf8');
      const toolIds = extractToolIdsFromSource(source);

      for (const id of toolIds) {
        if (!results.has(id)) {
          results.set(id, {
            id,
            provider,
            sourcePath: fullPath,
          });
        }
      }
    }
  };

  const providerEntries = fs.readdirSync(PROVIDERS_ROOT, { withFileTypes: true });
  for (const entry of providerEntries) {
    if (!entry.isDirectory() || isSkippableDirectory(entry.name)) {
      continue;
    }

    const providerDir = path.join(PROVIDERS_ROOT, entry.name);
    walk(providerDir, entry.name);
  }

  return Array.from(results.values()).sort((a, b) => a.id.localeCompare(b.id));
};

export const collectFirstPartyToolIds = (): string[] =>
  collectFirstPartyToolDefinitions().map(definition => definition.id);
