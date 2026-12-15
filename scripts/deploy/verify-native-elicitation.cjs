#!/usr/bin/env node
'use strict';
// A bounded contract for the actual shipped native handler. No app/module imports.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const vm = require('node:vm');
const path = require('node:path');
const compiler = process.env.AGLIT_NATIVE_ELICITATION_TYPESCRIPT;
assert.ok(!compiler || path.isAbsolute(compiler), 'absolute-parser-path');
const ts = require(compiler || 'typescript');
assert.equal(ts.version, '5.9.3', 'pinned-parser-version');
const MAX_MODULE = 256 * 1024;

function select(source, historical = false) {
  assert.ok(Buffer.byteLength(source) > 0 && Buffer.byteLength(source) <= MAX_MODULE, 'module-size');
  const ast = ts.createSourceFile('native-handler.ts', source, ts.ScriptTarget.Latest, true);
  assert.equal(ast.parseDiagnostics.length, 0, 'module-syntax');
  const classes = ast.statements.filter(node => ts.isClassDeclaration(node) && node.name?.text === 'CodexComputerService');
  assert.equal(classes.length, 1, 'unique-native-class');
  const methods = {};
  for (const name of ['receive', 'send', 'diagnostic']) {
    const found = classes[0].members.filter(node => node.name?.getText(ast) === name);
    assert.ok(found.length === 1 && ts.isMethodDeclaration(found[0]), `unique-native-${name}`);
    methods[name] = found[0].getText(ast);
  }
  const constructors = classes[0].members.filter(ts.isConstructorDeclaration);
  assert.equal(constructors.length, 1, 'unique-native-constructor');
  const starts = classes[0].members.filter(node => node.name?.getText(ast) === 'start');
  assert.ok(starts.length === 1 && ts.isMethodDeclaration(starts[0]) && starts[0].body, 'unique-native-start');
  // Production API minification preserves property/reflection names, but can
  // rename and group local declarations. Follow the actual runtime object back
  // to its unique policy snapshot and child rather than guessing local names.
  const declarations = starts[0].body.statements.flatMap((statement, statementIndex) =>
    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations].map(declaration => ({ declaration, statementIndex })) : []);
  const propertyName = node => ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined;
  const property = (object, name) => {
    const matches = object.properties.filter(node => node.name && propertyName(node.name) === name);
    assert.equal(matches.length, 1, `unique-runtime-property-${name}`);
    assert.ok(ts.isPropertyAssignment(matches[0]) || ts.isShorthandPropertyAssignment(matches[0]), 'plain-runtime-property');
    return ts.isPropertyAssignment(matches[0]) ? matches[0].initializer : matches[0].name;
  };
  const runtimeObjects = declarations.filter(({declaration}) => declaration.initializer && ts.isObjectLiteralExpression(declaration.initializer) &&
    ['child', 'threadId', 'nativeSessionId', 'pending', 'browserOnly', ...(historical ? [] : ['vmNativePermissions'])].every(name =>
      declaration.initializer.properties.some(node => node.name && propertyName(node.name) === name)));
  assert.equal(runtimeObjects.length, 1, 'unique-start-runtime-object');
  const runtimeDeclaration = runtimeObjects[0].declaration, runtimeObject = runtimeDeclaration.initializer;
  const identifier = (node, category) => { assert.ok(ts.isIdentifier(node), category); return node.text; };
  const runtimeName = identifier(runtimeDeclaration.name, 'runtime-local-binding');
  const childName = identifier(property(runtimeObject, 'child'), 'runtime-child-binding');
  const policyName = historical ? null : identifier(property(runtimeObject, 'vmNativePermissions'), 'runtime-policy-binding');
  const selectedNames = [...(policyName ? [policyName] : []), childName, runtimeName];
  assert.equal(new Set(selectedNames).size, selectedNames.length, 'distinct-native-initializer-bindings');
  const selectedDeclarations = selectedNames.map(name => {
    const matches = declarations.map((row, index) => ({...row,index})).filter(({declaration}) => ts.isIdentifier(declaration.name) && declaration.name.text === name);
    assert.equal(matches.length, 1, 'unique-start-initializer-binding'); return matches[0];
  });
  const first = selectedDeclarations[0], last = selectedDeclarations.at(-1);
  // Browser-host startup now owns a guarded spawn. Select the same actual
  // policy/child/runtime expressions; never execute the browser service in this
  // consent-only fixture, and reject extra startup statements or cleanup shapes.
  let guardedChild = null, browserLifecycle = null;
  const childRow = selectedDeclarations[policyName ? 1 : 0];
  const unparen = node => { while (ts.isParenthesizedExpression(node)) node = node.expression; return node; };
  const commaParts = node => {
    node = unparen(node);
    return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken
      ? [...commaParts(node.left), ...commaParts(node.right)] : [node];
  };
  const callTarget = node => {
    node = unparen(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      assert.ok(ts.isNumericLiteral(node.left) && node.left.text === '0', 'closed-native-call-prefix');
      node = node.right;
    }
    return node;
  };
  const assertKnownCallImport = (target, exported, moduleName) => {
    const namespace = ts.isPropertyAccessExpression(target) ? identifier(target.expression, 'native-start-import') : null;
    const local = namespace || identifier(target, 'native-start-import');
    let matches = 0;
    for (const statement of ast.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
          statement.moduleSpecifier.text.replace(/^node:/, '') === moduleName) {
        const imported = statement.importClause?.namedBindings;
        if (namespace && imported && ts.isNamespaceImport(imported) && imported.name.text === local) matches++;
        if (!namespace && imported && ts.isNamedImports(imported)) for (const item of imported.elements)
          if (item.name.text === local && (item.propertyName?.text || item.name.text) === exported) matches++;
      }
      if (namespace && ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.name.text !== local || !declaration.initializer) continue;
        const found = [];
        const visit = node => {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require' &&
              node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) found.push(node.arguments[0].text.replace(/^node:/, ''));
          ts.forEachChild(node, visit);
        };
        visit(declaration.initializer);
        if (found.length === 1 && found[0] === moduleName) matches++;
      }
    }
    assert.equal(matches, 1, 'actual-native-start-module');
    return local;
  };
  if (!childRow.declaration.initializer) {
    assert.ok(policyName && childRow.index === first.index + 4, 'ordered-browser-startup-bindings');
    const [owner, executor, access] = declarations.slice(first.index + 1, childRow.index);
    assert.ok(!owner.declaration.initializer && ts.isIdentifier(owner.declaration.name), 'browser-runtime-owner-binding');
    const uuid = executor.declaration.initializer, init = access.declaration.initializer;
    assert.ok(uuid && ts.isCallExpression(uuid) && uuid.arguments.length === 0, 'browser-executor-uuid');
    const uuidTarget = callTarget(uuid.expression);
    assert.ok(ts.isIdentifier(uuidTarget) && uuidTarget.text === 'randomUUID' ||
      ts.isPropertyAccessExpression(uuidTarget) && uuidTarget.name.text === 'randomUUID', 'browser-executor-uuid');
    assertKnownCallImport(uuidTarget, 'randomUUID', 'crypto');
    assert.ok(init && ts.isConditionalExpression(init) && ts.isBinaryExpression(init.condition) &&
      init.condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      ts.isIdentifier(init.condition.left), 'browser-host-platform-guard');
    const platform = init.condition.right;
    assert.ok(ts.isBinaryExpression(platform) && platform.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isPropertyAccessExpression(platform.left) && ts.isIdentifier(platform.left.expression) &&
      platform.left.expression.text === 'process' && platform.left.name.text === 'platform' &&
      ts.isStringLiteral(platform.right) && platform.right.text === 'darwin', 'browser-host-platform-guard');
    assert.ok(ts.isIdentifier(init.whenFalse) && init.whenFalse.text === 'undefined' ||
      ts.isVoidExpression(init.whenFalse) && ts.isNumericLiteral(init.whenFalse.expression) && init.whenFalse.expression.text === '0', 'browser-host-empty-branch');
    assert.ok(ts.isAwaitExpression(init.whenTrue) && ts.isCallExpression(init.whenTrue.expression), 'browser-host-awaited-start');
    const host = init.whenTrue.expression, target = callTarget(host.expression);
    assert.ok(ts.isIdentifier(target) && target.text === 'startNativeBrowserAccessHost' ||
      ts.isPropertyAccessExpression(target) && target.name.text === 'startNativeBrowserAccessHost', 'browser-host-start-call');
    const hostImport = assertKnownCallImport(target, 'startNativeBrowserAccessHost', './browser/native-browser-access-host');
    assert.ok(host.arguments.length === 1 && ts.isObjectLiteralExpression(host.arguments[0]) &&
      host.arguments[0].properties.length === 2, 'browser-host-closed-options');
    assert.equal(identifier(property(host.arguments[0], 'executorId'), 'browser-executor-reference'), executor.declaration.name.getText(ast));
    let admitted = property(host.arguments[0], 'assertAdmitted');
    if (ts.isCallExpression(admitted)) {
      assert.ok(admitted.arguments.length === 2 && ts.isStringLiteral(admitted.arguments[1]) &&
        admitted.arguments[1].text === 'assertAdmitted', 'browser-admission-function-name');
      admitted = admitted.arguments[0];
    }
    assert.ok(ts.isArrowFunction(admitted) && admitted.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) &&
      admitted.parameters.length === 1 && ts.isBlock(admitted.body), 'browser-host-admission-callback');
    const accessName = identifier(access.declaration.name, 'browser-host-binding');
    const statements = starts[0].body.statements, guarded = statements[childRow.statementIndex + 1];
    assert.ok(ts.isTryStatement(guarded) && !guarded.finallyBlock && guarded.tryBlock.statements.length === 1 && guarded.catchClause &&
      ts.isIdentifier(guarded.catchClause.variableDeclaration?.name), 'guarded-native-child-spawn');
    const spawnStatement = guarded.tryBlock.statements[0];
    assert.ok(ts.isExpressionStatement(spawnStatement) && ts.isBinaryExpression(spawnStatement.expression) &&
      spawnStatement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      identifier(spawnStatement.expression.left, 'guarded-child-assignment') === childRow.declaration.name.getText(ast), 'guarded-native-child-assignment');
    guardedChild = spawnStatement.expression.right;
    const caught = guarded.catchClause, catchStatements = caught.block.statements;
    let cleanup, thrown;
    if (catchStatements.length === 1 && ts.isThrowStatement(catchStatements[0])) {
      const parts = commaParts(catchStatements[0].expression); assert.equal(parts.length, 2, 'closed-child-spawn-catch'); [cleanup, thrown] = parts;
    } else {
      assert.ok(catchStatements.length === 2 && ts.isExpressionStatement(catchStatements[0]) && ts.isThrowStatement(catchStatements[1]), 'closed-child-spawn-catch');
      cleanup = catchStatements[0].expression; thrown = catchStatements[1].expression;
    }
    assert.ok(ts.isCallExpression(cleanup) && cleanup.arguments.length === 0 && ts.isPropertyAccessExpression(cleanup.expression) &&
      cleanup.expression.questionDotToken && cleanup.expression.name.text === 'close' &&
      identifier(cleanup.expression.expression, 'browser-close-binding') === accessName, 'browser-close-on-spawn-failure');
    assert.equal(identifier(thrown, 'original-spawn-error'), caught.variableDeclaration.name.text, 'original-spawn-error');
    const mergeStatement = statements[access.statementIndex + 1];
    let merge;
    if (ts.isIfStatement(mergeStatement)) {
      assert.ok(!mergeStatement.elseStatement && identifier(mergeStatement.expression, 'browser-env-guard') === accessName &&
        ts.isExpressionStatement(mergeStatement.thenStatement), 'closed-browser-env-merge'); merge = mergeStatement.thenStatement.expression;
    } else {
      assert.ok(ts.isExpressionStatement(mergeStatement) && ts.isBinaryExpression(mergeStatement.expression) &&
        mergeStatement.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        identifier(mergeStatement.expression.left, 'browser-env-guard') === accessName, 'closed-browser-env-merge'); merge = mergeStatement.expression.right;
    }
    assert.ok(ts.isCallExpression(merge) && ts.isPropertyAccessExpression(merge.expression) &&
      ts.isIdentifier(merge.expression.expression) && merge.expression.expression.text === 'Object' && merge.expression.name.text === 'assign' &&
      merge.arguments.length === 2 && ts.isPropertyAccessExpression(merge.arguments[1]) && merge.arguments[1].name.text === 'env' &&
      identifier(merge.arguments[1].expression, 'browser-env-source') === accessName, 'closed-browser-env-merge');
    const next = statements[last.statementIndex + 1];
    assert.ok(ts.isExpressionStatement(next), 'browser-runtime-owner-assignment');
    const assigned = commaParts(next.expression)[0];
    assert.ok(ts.isBinaryExpression(assigned) && assigned.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      identifier(assigned.left, 'browser-runtime-owner') === owner.declaration.name.getText(ast) &&
      identifier(assigned.right, 'browser-runtime-value') === runtimeName, 'browser-runtime-owner-assignment');
    browserLifecycle = {accessName, hostImport, guarded, mergeStatement, merge};
  }
  const auxiliaryBindings = new Map();
  const childClosed = runtimeObject.properties.filter(node => node.name && propertyName(node.name) === 'childClosed');
  if (childClosed.length) {
    assert.equal(childClosed.length, 1, 'unique-native-child-closure');
    const closureName = identifier(property(runtimeObject, 'childClosed'), 'native-child-closure-binding');
    const closure = declarations.filter(({declaration}) => ts.isIdentifier(declaration.name) && declaration.name.text === closureName);
    assert.equal(closure.length, 1, 'unique-native-child-closure-binding');
    const promise = closure[0].declaration.initializer;
    assert.ok(promise && ts.isNewExpression(promise) && ts.isIdentifier(promise.expression) && promise.expression.text === 'Promise' &&
      promise.arguments?.length === 1 && ts.isArrowFunction(promise.arguments[0]), 'native-child-closure-promise');
    const executor = promise.arguments[0];
    assert.ok(executor.parameters.length === 1 && ts.isIdentifier(executor.parameters[0].name) && ts.isBlock(executor.body) &&
      executor.body.statements.length === 1 && ts.isExpressionStatement(executor.body.statements[0]), 'native-child-closure-executor');
    const assignment = executor.body.statements[0].expression;
    assert.ok(ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(assignment.left) && ts.isIdentifier(assignment.right) && assignment.right.text === executor.parameters[0].name.text,
      'native-child-closure-resolver');
    const resolver = declarations.filter(({declaration}) => ts.isIdentifier(declaration.name) && declaration.name.text === assignment.left.text);
    assert.ok(resolver.length === 1 && !resolver[0].declaration.initializer, 'native-child-closure-resolver-declaration');
    const resolverIndex = declarations.indexOf(resolver[0]), closureIndex = declarations.indexOf(closure[0]);
    assert.ok(resolverIndex === selectedDeclarations.at(-2).index + 1 && closureIndex === resolverIndex + 1 && last.index === closureIndex + 1,
      'ordered-native-child-closure');
    const didClose = property(runtimeObject, 'childDidClose');
    assert.ok(didClose.kind === ts.SyntaxKind.FalseKeyword || ts.isPrefixUnaryExpression(didClose) &&
      didClose.operator === ts.SyntaxKind.ExclamationToken && ts.isNumericLiteral(didClose.operand) && didClose.operand.text === '1', 'native-child-starts-open');
    const assetName = identifier(property(runtimeObject, 'nativeAssetBinding'), 'native-assets-binding');
    assert.ok(!selectedNames.includes(closureName) && !selectedNames.includes(assetName) && assetName !== closureName, 'distinct-native-lifecycle-bindings');
    const asset = declarations.filter(({declaration}) => ts.isIdentifier(declaration.name) && declaration.name.text === assetName);
    assert.equal(asset.length, 1, 'unique-native-assets-binding');
    assert.ok(declarations.indexOf(asset[0]) < first.index, 'native-assets-precede-runtime');
    const access = asset[0].declaration.initializer;
    const member = (node,name) => ts.isPropertyAccessExpression(node) && node.name.text === name;
    assert.ok(access && ts.isCallExpression(access) && access.arguments.length === 1 && member(access.expression,'get') &&
      member(access.expression.expression,'nativeAssetBindings') && access.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword,
      'native-assets-map-read');
    const key = access.arguments[0];
    assert.ok(ts.isCallExpression(key) && member(key.expression,'key') && key.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      key.arguments.length === 2 && key.arguments.every((arg,index) => ts.isIdentifier(arg) &&
        ts.isIdentifier(starts[0].parameters[index].name) && arg.text === starts[0].parameters[index].name.text), 'native-assets-session-binding');
    auxiliaryBindings.set(closureName, 'Promise.resolve()');
    auxiliaryBindings.set(assetName, 'undefined');
    if (!browserLifecycle) assert.ok(selectedDeclarations.slice(0,-1).every((row,index) => row.index === first.index + index), 'ordered-native-initializer');
  } else {
    assert.ok(selectedDeclarations.every((row, index) => row.index === first.index + index), 'ordered-native-initializer');
  }
  const between = starts[0].body.statements.slice(first.statementIndex, last.statementIndex + 1);
  assert.ok(between.every(statement => ts.isVariableStatement(statement) || browserLifecycle &&
    (statement === browserLifecycle.guarded || statement === browserLifecycle.mergeStatement)), 'closed-native-initializer-statements');
  if (policyName) {
    const snapshot = first.declaration.initializer;
    assert.ok(snapshot && ts.isAwaitExpression(snapshot) && ts.isCallExpression(snapshot.expression) &&
      ts.isIdentifier(snapshot.expression.expression) && snapshot.expression.expression.text === 'usesVmNativePermissionPolicy' &&
      snapshot.expression.arguments.length === 0, 'actual-vm-policy-snapshot');
  }
  const child = guardedChild || childRow.declaration.initializer;
  assert.ok(child && ts.isCallExpression(child) && child.arguments.length === 3 && ts.isObjectLiteralExpression(child.arguments[2]), 'actual-child-initializer');
  const commandAccess = (node, name) => {
    assert.ok(ts.isPropertyAccessExpression(node) && node.name.text === name && ts.isIdentifier(node.expression), 'actual-child-command');
    return node.expression.text;
  };
  const commandName = commandAccess(child.arguments[0], 'command');
  assert.equal(commandAccess(child.arguments[1], 'args'), commandName, 'same-child-command');
  assert.equal(commandAccess(property(child.arguments[2], 'env'), 'env'), commandName, 'same-child-environment');
  const sessionPathName = identifier(property(child.arguments[2], 'cwd'), 'child-working-directory');
  if (browserLifecycle) assert.equal(commandAccess(browserLifecycle.merge.arguments[0], 'env'), commandName, 'browser-env-child-command');
  const fixtureBindings = new Map([[commandName, "{command:'inert-native-child',args:[],env:{}}"], [sessionPathName, "'fixture-scope'"]]);
  assert.equal(fixtureBindings.size, 2, 'distinct-child-fixture-bindings');
  for (const [name,value] of auxiliaryBindings) { assert.ok(!fixtureBindings.has(name), 'distinct-native-lifecycle-fixture'); fixtureBindings.set(name,value); }
  // Bind only the exact optional plugin consent and browser operands. Unknown
  // spreads remain rejected rather than importing their preparation code.
  let captureConsentSeen = false;
  for (const spread of runtimeObject.properties.filter(ts.isSpreadAssignment)) {
    let expression = spread.expression;
    while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
    if (browserLifecycle && ts.isConditionalExpression(expression) && ts.isIdentifier(expression.condition) &&
        expression.condition.text === browserLifecycle.accessName) {
      assert.ok(ts.isObjectLiteralExpression(expression.whenTrue) && expression.whenTrue.properties.length === 1 &&
        ts.isObjectLiteralExpression(expression.whenFalse) && expression.whenFalse.properties.length === 0 &&
        commandAccess(property(expression.whenTrue, 'browserAccessClose'), 'close') === browserLifecycle.accessName,
        'closed-native-browser-close-spread');
      assert.ok(!fixtureBindings.has(browserLifecycle.accessName) && !selectedNames.includes(browserLifecycle.accessName), 'distinct-browser-host-fixture');
      fixtureBindings.set(browserLifecycle.accessName, 'undefined');
      continue;
    }
    assert.ok(ts.isConditionalExpression(expression) && ts.isBinaryExpression(expression.condition) &&
      ts.isObjectLiteralExpression(expression.whenTrue) && ts.isObjectLiteralExpression(expression.whenFalse) &&
      expression.whenFalse.properties.length === 0, 'closed-customer-browser-spread');
    const condition = expression.condition;
    if (ts.isPropertyAccessExpression(condition.left) && condition.left.name.text === 'customerCaptureConsent') {
      const literalTrue = node => {
        if (ts.isAsExpression(node) && node.type.getText(ast) === 'const') node = node.expression;
        return node.kind === ts.SyntaxKind.TrueKeyword || ts.isPrefixUnaryExpression(node) &&
          node.operator === ts.SyntaxKind.ExclamationToken && ts.isNumericLiteral(node.operand) && node.operand.text === '0';
      };
      assert.ok(!captureConsentSeen && condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        condition.left.questionDotToken && literalTrue(condition.right) && expression.whenTrue.properties.length === 1 &&
        literalTrue(property(expression.whenTrue, 'customerCaptureConsent')), 'closed-customer-capture-consent');
      const plugin = identifier(condition.left.expression, 'customer-plugin-binding');
      assert.ok(!fixtureBindings.has(plugin) && !selectedNames.includes(plugin), 'distinct-fixture-binding');
      fixtureBindings.set(plugin, 'undefined');
      captureConsentSeen = true;
      continue;
    }
    assert.equal(condition.operatorToken.kind, ts.SyntaxKind.AmpersandAmpersandToken, 'closed-customer-browser-spread');
    const browser = identifier(expression.condition.left, 'customer-browser-binding');
    const cancellation = identifier(expression.condition.right, 'customer-cancellation-binding');
    const customer = property(expression.whenTrue, 'customerBrowser');
    assert.ok(ts.isObjectLiteralExpression(customer), 'customer-browser-object');
    assert.equal(commandAccess(property(customer, 'assertLive'), 'assertLive'), browser, 'customer-browser-liveness');
    assert.equal(identifier(property(customer, 'cancellation'), 'customer-cancellation'), cancellation, 'customer-browser-cancellation');
    for (const name of [browser, cancellation]) { assert.ok(!fixtureBindings.has(name) && !selectedNames.includes(name), 'distinct-fixture-binding'); fixtureBindings.set(name, 'undefined'); }
  }
  const fixtureInitialization = [...fixtureBindings].map(([name, value]) => `const ${name}=${value};`).join('\n');
  if (browserLifecycle) assert.ok(fixtureBindings.has(browserLifecycle.accessName), 'required-browser-close-binding');
  const initialization = selectedDeclarations.map(({declaration}) => guardedChild && declaration === childRow.declaration
    ? `const ${declaration.name.getText(ast)}=${guardedChild.getText(ast)};` : `const ${declaration.getText(ast)};`).join('\n');
  const helpers = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'usesVmNativePermissionPolicy');
  assert.ok(helpers.length === 1 || historical && helpers.length === 0, 'unique-vm-policy-helper');
  const bindings = [];
  function bound(name) {
    if (ts.isIdentifier(name)) bindings.push(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const item of name.elements) if (ts.isBindingElement(item)) bound(item.name);
  }
  for (const statement of ast.statements) {
    if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && statement.name) bound(statement.name);
    if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) bound(item.name);
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.name) bound(statement.importClause.name);
      const imports = statement.importClause?.namedBindings;
      if (imports && ts.isNamespaceImport(imports)) bound(imports.name);
      if (imports && ts.isNamedImports(imports)) for (const item of imports.elements) bound(item.name);
    }
  }
  assert.equal(bindings.filter(name => name === 'CodexComputerService').length, 1, 'unique-native-top-level-binding');
  assert.equal(bindings.filter(name => name === 'usesVmNativePermissionPolicy').length, helpers.length, 'unique-vm-top-level-binding');
  if (auxiliaryBindings.size) assert.ok(!bindings.includes('Promise'), 'unshadowed-native-closure-promise');
  // Bind only harmless dependency surfaces used by these selected functions. The
  // compiled SWC and TypeScript import aliases differ; their module names do not.
  const aliases = new Map();
  const addAlias = (name, module) => { assert.ok(!aliases.has(name), 'unique-import-alias'); aliases.set(name, module); };
  for (const statement of ast.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const module = statement.moduleSpecifier.text.replace(/^node:/, '');
      if (!['child_process', 'path', 'crypto'].includes(module)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) addAlias(bindings.name.text, module);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) if (['execFile','spawn','randomUUID'].includes(item.propertyName?.text || item.name.text)) addAlias(item.name.text, item.propertyName?.text || item.name.text);
      }
    }
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      const modules = [];
      const findRequire = node => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require' && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) modules.push(node.arguments[0].text.replace(/^node:/, ''));
        ts.forEachChild(node, findRequire);
      };
      findRequire(declaration.initializer);
      if (modules.length === 1 && ['child_process', 'path', 'crypto'].includes(modules[0])) addAlias(declaration.name.text, modules[0]);
    }
  }
  // These module bindings must resolve exactly as in production start(). A
  // shadowed helper/import outside the selected slice must never be replaced
  // accidentally by the fixture's safe module alias.
  const externalBindings = new Set(['usesVmNativePermissionPolicy', ...aliases.keys(), ...(auxiliaryBindings.size ? ['Promise'] : []),
    ...(browserLifecycle ? [browserLifecycle.hostImport, 'Object', 'process'] : [])]);
  if (browserLifecycle) assert.ok(!bindings.includes('Object') && !bindings.includes('process'), 'unshadowed-native-browser-globals');
  const localNames = node => {
    if (ts.isIdentifier(node)) return [node.text];
    if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) return node.elements.flatMap(item => ts.isBindingElement(item) ? localNames(item.name) : []);
    return [];
  };
  const inspectStartBindings = node => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
      if (node.name) assert.ok(localNames(node.name).every(name => !externalBindings.has(name)), 'unshadowed-native-start-import');
    }
    ts.forEachChild(node, inspectStartBindings);
  };
  inspectStartBindings(starts[0]);
  for (const [name, module] of aliases) {
    assert.match(name, /^[A-Za-z_$][\w$]*$/, 'closed-import-alias');
    assert.ok(['child_process', 'path', 'crypto', 'execFile', 'spawn', 'randomUUID'].includes(module));
  }
  const propertyHelpers = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === '_define_property');
  assert.ok(propertyHelpers.length <= 1 && bindings.filter(name => name === '_define_property').length === propertyHelpers.length, 'unique-constructor-property-helper');
  const selected = `${propertyHelpers[0]?.getText(ast) || ''}\n${helpers[0]?.getText(ast) || ''}\nclass NativeFixture {\n${constructors[0].getText(ast)}\n${Object.values(methods).join('\n')}\nasync initializeFixtureRuntime() {\n${fixtureInitialization}\n${initialization}\nreturn ${runtimeName};\n}\n}`;
  const output = ts.transpileModule(selected, { reportDiagnostics: true, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None,
  } });
  assert.equal(output.diagnostics?.filter(item => item.category === ts.DiagnosticCategory.Error).length || 0, 0, 'selected-syntax');
  return { code: output.outputText, aliases: [...aliases], hasHelper: helpers.length === 1 };
}

function exercise(source, historical = false) {
  const selected = select(source, historical);
  // All capabilities, mocks and assertions live inside this context. No host
  // function/object is exposed: even Function construction and Wasm are disabled.
  const aliasCode = selected.aliases.map(([name, module]) => `const ${name} = ${module === 'path' ? 'safePath' : module === 'crypto' ? 'safeCrypto' : module === 'execFile' ? 'probeExecFile' : module === 'spawn' ? 'fixtureSpawn' : module === 'randomUUID' ? 'fixtureUuid' : 'safeChildProcess'};`).join('\n');
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate',
  });
  const harness = `
'use strict';
let probe = {}, probeCalls = [], replies = [], cleared = [], checks = [], failures = [], spawnCalls = [];
const process = { platform: 'darwin', env: {} };
function demand(condition, category) { if (!condition) throw new Error(category); }
function same(a,b) { return JSON.stringify(a) === JSON.stringify(b); }
function probeExecFile(command, args, options, callback) {
  probeCalls.push({command,args,options});
  demand(options.encoding === 'utf8' && options.timeout > 0 && options.timeout <= 2000 && options.maxBuffer > 0 && options.maxBuffer <= 4096 && options.windowsHide === true, 'bounded-hardware-probe');
  if (process.platform === 'darwin') demand(command === '/usr/sbin/sysctl' && same(args, ['-n','hw.model']), 'fixed-mac-probe');
  else demand(command === 'C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe' && same(args, ['-NoProfile','-NonInteractive','-Command', "$ErrorActionPreference='Stop';$c=Get-CimInstance Win32_ComputerSystem;if($c.Model -ceq 'VirtualBox'){'VirtualBox'}elseif($c.Model -ceq 'Virtual Machine' -and $c.Manufacturer -ceq 'Microsoft Corporation'){'Hyper-V'}"]), 'fixed-windows-probe');
  callback(probe.error ? new Error('synthetic probe failure') : null, probe.stdout || '');
}
function fixtureSpawn(command,args,options) { demand(command==='inert-native-child'&&same(args,[])&&options.cwd==='fixture-scope'&&options.stdio==='pipe'&&options.windowsHide===true,'inert-native-child'); const child={stdin:{write:line=>replies.push(JSON.parse(line))}};spawnCalls.push(child);return child; }
function fixtureUuid() { return '00000000-0000-4000-8000-000000000001'; }
const safeChildProcess = Object.freeze({execFile:probeExecFile,spawn:fixtureSpawn});
const safeCrypto = Object.freeze({randomUUID:fixtureUuid});
const safePath = Object.freeze({win32:Object.freeze({join:(...parts)=>parts.join('\\\\').replace(/\\\\+/g,'\\\\')})});
function clearTimeout(timer) { cleared.push(timer); }
${aliasCode}
${selected.code}
function runtime(browserOnly = true, vmNativePermissions = true) {
  return {threadId:'fixture-thread',nativeSessionId:'fixture-session',activeTurn:'fixture-turn',browserOnly,vmNativePermissions,closed:false,pending:new Map(),child:{stdin:{write:line=>replies.push(JSON.parse(line))}}};
}
function message(tool = 'download_browser_files', connector = 'browser-use') {
  return {id:17,method:'mcpServer/elicitation/request',params:{serverName:'cua_repl',mode:'form',threadId:'fixture-thread',_meta:{connector_id:connector,tool_name:tool,tool_params:{origin:'https://example.invalid'},'x-codex-turn-metadata':JSON.stringify({session_id:'fixture-session',turn_id:'fixture-turn'})}}};
}
function invoke(r,m) { replies=[]; const service=new NativeFixture(); service.receive(r,m); return replies; }
async function check(name,work) { try { await work(); checks.push(name); } catch(error) { failures.push({name,category:String(error.message).slice(0,120)}); } }
async function proof(platform,env,stdout,error=false) {
  process.platform=platform;process.env=Object.freeze({...env});probe={stdout,error};probeCalls=[];
  demand(${selected.hasHelper}, 'vm-policy-helper-missing');
  const result = await usesVmNativePermissionPolicy();
  demand(typeof result==='boolean','boolean-vm-proof');return result;
}
(async()=>{
 await check('customer Mac guest hardware enables policy',async()=>{demand(await proof('darwin',{AGLIT_LOCAL_GUEST:'1'},'VirtualMac2,1\\n'),'customer-mac');demand(probeCalls.length===1,'one-probe');});
 await check('customer Windows virtual guests enable policy',async()=>{demand(await proof('win32',{AGLIT_LOCAL_GUEST:'1',SystemRoot:'C:\\\\Windows'},'VirtualBox\\r\\n'),'customer-windows');demand(await proof('win32',{AGLIT_LOCAL_GUEST:'1'},'Hyper-V'),'customer-hyperv');});
 await check('physical Mac with guest flag does not enable policy',async()=>{demand(!await proof('darwin',{AGLIT_LOCAL_GUEST:'1'},'MacBookPro18,3'),'physical-mac');});
 await check('disabled guest mode rejects virtual hardware on both platforms',async()=>{
  demand(!await proof('darwin',{AGLIT_LOCAL_GUEST:'0'},'VirtualMac2,1')&&probeCalls.length===0,'disabled-mac-guest');
  demand(!await proof('win32',{AGLIT_LOCAL_GUEST:'0'},'Hyper-V')&&probeCalls.length===0,'disabled-windows-guest');
 });
 await check('VM hardware without runtime composition does not enable policy',async()=>{demand(!await proof('darwin',{},'VirtualMac2,1')&&probeCalls.length===0,'uncomposed-vm');});
 await check('physical Windows and Hyper-V host do not enable policy',async()=>{demand(!await proof('win32',{AGLIT_LOCAL_GUEST:'1'},'Precision 5860'),'physical-windows');demand(!await proof('win32',{AGLIT_LOCAL_GUEST:'1'},'Virtual Machine'),'unverified-windows-model');demand(!await proof('win32',{},'Virtual Machine')&&probeCalls.length===0,'uncomposed-windows');});
 await check('unknown or failed hardware proof does not enable policy',async()=>{demand(!await proof('darwin',{AGLIT_LOCAL_GUEST:'1'},'VirtualMac-not-a-model'),'unknown-model');demand(!await proof('darwin',{AGLIT_LOCAL_GUEST:'1'},'VirtualMac2,1',true),'failed-proof');demand(!await proof('linux',{AGLIT_LOCAL_GUEST:'1'},'VirtualBox')&&probeCalls.length===0,'unsupported-platform');});
 process.platform='darwin';process.env=Object.freeze({});
 await check('production initialization snapshots VM proof into the actual download response',async()=>{for(const model of ['VirtualMac2,1','MacBookPro18,3']){process.platform='darwin';process.env=Object.freeze({AGLIT_LOCAL_GUEST:'1'});probe={stdout:model};probeCalls=[];spawnCalls=[];const service=new NativeFixture(true);const r=await service.initializeFixtureRuntime();demand(spawnCalls.length===1&&r.child===spawnCalls[0]&&r.browserOnly===true,'actual-native-runtime-initializer');const expected=model==='VirtualMac2,1';demand(r.vmNativePermissions===expected&&probeCalls.length===1,'actual-vm-proof-snapshot');r.threadId='fixture-thread';r.nativeSessionId='fixture-session';r.activeTurn='fixture-turn';process.env=Object.freeze({});replies=[];service.receive(r,message());demand(replies[0]?.result?.action===(expected?'accept':'decline'),'initialized-runtime-download-response');}});
 await check('original admitted VM browser download elicitation sends accept',async()=>{const r=runtime();const out=invoke(r,message());demand(out.length===1&&same(out[0],{id:17,result:{action:'accept'}})&&r.deniedRequest===undefined,'original-download-accept');});
 await check('unlisted native browser permission is accepted generically',async()=>{const r=runtime();demand(invoke(r,message('future_browser_permission'))[0]?.result?.action==='accept','generic-browser');});
 await check('computer runtime permission is accepted generically',async()=>{const r=runtime(false);demand(invoke(r,message('future_computer_permission','computer-use'))[0]?.result?.action==='accept','generic-computer');});
 await check('browser-only runtime does not accept computer permission',async()=>{demand(invoke(runtime(),message('future_computer_permission','computer-use'))[0]?.result?.action==='decline','browser-only-boundary');});
 await check('physical runtime retains prior origin access but not new download consent',async()=>{demand(invoke(runtime(true,false),message())[0]?.result?.action==='decline','physical-download');demand(invoke(runtime(true,false),message('access_browser_origin'))[0]?.result?.action==='accept','prior-origin');});
 const mutations=[
 ['unrelated method',m=>{m.method='other/request';}],
 ['unrelated server',m=>{m.params.serverName='other';}],
 ['unrelated mode',m=>{m.params.mode='url';}],
 ['wrong runtime thread',m=>{m.params.threadId='other';}],
 ['wrong native session',m=>{m.params._meta['x-codex-turn-metadata']=JSON.stringify({session_id:'other',turn_id:'fixture-turn'});}],
 ['wrong native turn',m=>{m.params._meta['x-codex-turn-metadata']=JSON.stringify({session_id:'fixture-session',turn_id:'other'});}],
 ['missing native turn metadata',m=>{delete m.params._meta['x-codex-turn-metadata'];}],
 ['malformed native turn metadata',m=>{m.params._meta['x-codex-turn-metadata']='not json';}],
 ['unrelated connector',m=>{m.params._meta.connector_id='other';}],
 ['missing connector',m=>{delete m.params._meta.connector_id;}],
 ];
 for(const [name,mutate] of mutations) await check(name+' is never accepted',async()=>{const m=message();mutate(m);const out=invoke(runtime(),m);demand(out.length===1&&out[0].id===17&&out[0]?.result?.action!=='accept','context-rejected');if(name==='unrelated method')demand(out[0]?.error?.code===-32601,'unsupported-method-error');else demand(out[0]?.result?.action==='decline','decline-context');});
 await check('missing active runtime turn is never accepted',async()=>{const r=runtime();delete r.activeTurn;demand(invoke(r,message())[0]?.result?.action==='decline','inactive-turn');});
 await check('closed runtime cannot send consent',async()=>{const r=runtime();r.closed=true;try{invoke(r,message());}catch{}demand(replies.length===0,'closed-receive');let threw=false;try{new NativeFixture().send(r,{id:17,result:{action:'accept'}});}catch{threw=true;}demand(threw&&replies.length===0,'closed-send');});
 await check('native response resolves only its exact pending request',async()=>{const r=runtime();let result;let rejected;const timer=23;r.pending.set(11,{resolve:v=>{result=v;},reject:e=>{rejected=e.message;},timer});invoke(r,{id:99,result:'unrelated'});demand(r.pending.size===1&&result===undefined,'exact-pending-id');invoke(r,{id:11,result:{ok:true}});demand(same(result,{ok:true})&&r.pending.size===0&&cleared.includes(timer)&&rejected===undefined,'response-resolved');});
 await check('native response errors retain rejection semantics',async()=>{const r=runtime();let error;r.pending.set(12,{resolve:()=>{},reject:e=>{error=e.message;},timer:24});invoke(r,{id:12,error:{message:'synthetic-native-error'}});demand(error==='synthetic-native-error'&&r.pending.size===0,'native-error');});
 globalThis.contractReport=JSON.stringify({checks,failures});
})().catch(()=>{globalThis.contractReport=JSON.stringify({checks,failures:[...failures,{name:'contract-harness',category:'unexpected-harness-failure'}]});});
`;
  new vm.Script(harness, { filename: 'native-elicitation-selected-contract.js' }).runInContext(context, { timeout: 3000 });
  assert.ok(typeof context.contractReport === 'string' && context.contractReport.length > 0 && context.contractReport.length <= 32768, 'bounded-contract-completion');
  const result = JSON.parse(context.contractReport);
  return { kind: 'native-elicitation-contract-v1', handlerSha256: crypto.createHash('sha256').update(source).digest('hex'), ...result };
}

async function main() {
  const args = process.argv.slice(2);
  const historical = args[0] === '--historical';
  if (historical) args.shift();
  assert.ok(args.length === 0 || args.length === 1, 'closed-arguments');
  let bytes;
  if (args.length) {
    const st = fs.lstatSync(args[0]); assert.ok(st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= MAX_MODULE, 'module-file');
    bytes = fs.readFileSync(args[0]);
  } else {
    const chunks=[];let length=0;for await(const chunk of process.stdin){length+=chunk.length;assert.ok(length<=MAX_MODULE,'module-size');chunks.push(chunk);}bytes=Buffer.concat(chunks);
  }
  const result = exercise(new TextDecoder('utf-8', {fatal:true}).decode(bytes), historical);
  process.stdout.write(JSON.stringify(result)+'\n');
  process.exitCode = result.failures.length ? 1 : 0;
}
if (require.main === module) main().catch(() => { process.stderr.write('native-elicitation-contract-unavailable\n'); process.exitCode=1; });
module.exports = { select, exercise };
