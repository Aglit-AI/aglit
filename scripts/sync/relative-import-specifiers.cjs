'use strict';

const ts = require('typescript');

const staticString = node => {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(node.left);
    const right = staticString(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
};

// Parse executable imports, including constant paths split by SDK obfuscation.
// Bundled source comments and JSDoc imports are not runtime dependencies.
const collectRelativeImportSpecifiers = source => {
  const ast = ts.createSourceFile(
    'runtime.js',
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS
  );
  const specifiers = new Set();
  const add = node => {
    const specifier = node && staticString(node);
    if (specifier?.startsWith('.')) specifiers.add(specifier);
  };
  const visit = node => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return [...specifiers];
};

module.exports = { collectRelativeImportSpecifiers };
