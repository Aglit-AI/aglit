'use strict';
const ts = require('typescript');
exports.name = 'aglit-jest-import-meta';
exports.version = 1;
exports.factory = () => context => {
  const environment = { DEV: false, PROD: false, MODE: 'test', BASE_URL: '/' };
  const visit = node => {
    if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) &&
        node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        node.expression.name.text === 'meta' && node.name.text === 'env') {
      return ts.factory.createObjectLiteralExpression(Object.entries(environment).map(([key,value]) =>
        ts.factory.createPropertyAssignment(key, typeof value === 'boolean'
          ? value ? ts.factory.createTrue() : ts.factory.createFalse()
          : ts.factory.createStringLiteral(value))));
    }
    return ts.visitEachChild(node,visit,context);
  };
  return source => ts.visitNode(source,visit);
};
