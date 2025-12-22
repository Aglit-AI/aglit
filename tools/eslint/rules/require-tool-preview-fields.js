const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const TOOL_ID_REGEX = /\b(p1_[a-z0-9_]+)\b/i;
const RESULT_EXTRACTORS = new Set(['extractTypedOutput', 'extractResult']);

const TOOL_SCHEMA_DIR = path.resolve(
  __dirname,
  '../../../packages/types/schema/tool-schemas'
);

const loadToolSchemas = () => {
  const schemaMap = new Map();
  if (!fs.existsSync(TOOL_SCHEMA_DIR)) return schemaMap;

  const files = fs.readdirSync(TOOL_SCHEMA_DIR).filter(file => file.endsWith('.yaml'));
  for (const file of files) {
    const fullPath = path.join(TOOL_SCHEMA_DIR, file);
    const content = fs.readFileSync(fullPath, 'utf-8');
    const parsed = yaml.parse(content) || {};
    for (const [toolId, schema] of Object.entries(parsed)) {
      if (!toolId.startsWith('p1_')) continue;
      const inputProps =
        schema?.inputSchema?.properties && typeof schema.inputSchema.properties === 'object'
          ? Object.keys(schema.inputSchema.properties)
          : [];
      const outputProps =
        schema?.outputSchema?.properties && typeof schema.outputSchema.properties === 'object'
          ? Object.keys(schema.outputSchema.properties)
          : [];
      schemaMap.set(toolId, {
        inputProps: new Set(inputProps),
        outputProps: new Set(outputProps),
      });
    }
  }
  return schemaMap;
};

const TOOL_SCHEMAS = loadToolSchemas();

const unwrapExpression = node => {
  if (!node) return node;
  if (node.type === 'ChainExpression') return unwrapExpression(node.expression);
  if (node.type === 'TSAsExpression') return unwrapExpression(node.expression);
  if (node.type === 'TSTypeAssertion') return unwrapExpression(node.expression);
  if (node.type === 'ParenthesizedExpression') return unwrapExpression(node.expression);
  return node;
};

const getObjectPatternKeys = pattern => {
  if (!pattern || pattern.type !== 'ObjectPattern') return [];
  const keys = [];
  for (const prop of pattern.properties) {
    if (prop.type === 'Property') {
      if (prop.key.type === 'Identifier') keys.push(prop.key.name);
      if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') {
        keys.push(prop.key.value);
      }
    }
  }
  return keys;
};

const getToolIdFromComments = (sourceCode, node) => {
  const nodes = [node, node?.parent, node?.parent?.parent].filter(Boolean);
  for (const target of nodes) {
    const comments = sourceCode.getCommentsBefore(target);
    for (const comment of comments.reverse()) {
      const match = comment.value.match(TOOL_ID_REGEX);
      if (match) return match[1];
    }
  }
  return null;
};

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Ensure tool preview components surface all schema fields',
    },
    schema: [
      {
        type: 'object',
        properties: {
          mode: { enum: ['request', 'response'] },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      missingFields:
        'Tool preview "{{component}}" for {{toolId}} ({{mode}}) is missing fields: {{missing}}',
    },
  },
  create(context) {
    const sourceCode = context.getSourceCode();
    const mode = context.options[0]?.mode || 'request';
    const functionComponentMap = new Map();
    const componentState = new Map();
    const stack = [];

    const enterComponent = (node, info) => {
      stack.push(info);
      componentState.set(node, info);
    };

    const exitComponent = () => {
      stack.pop();
    };

    const getCurrent = () => (stack.length > 0 ? stack[stack.length - 1] : null);

    return {
      VariableDeclarator(node) {
        if (node.id && node.id.type === 'Identifier') {
          const componentName = node.id.name;
          const init = unwrapExpression(node.init);
          if (init && init.type === 'CallExpression') {
            const [fn] = init.arguments || [];
            if (fn && (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression')) {
              const toolId = getToolIdFromComments(sourceCode, node.parent || node);
              if (toolId) {
                const info = {
                  name: componentName,
                  toolId,
                  argsIdentifiers: new Set(),
                  resultIdentifiers: new Set(),
                  usedArgs: new Set(),
                  usedResult: new Set(),
                  node,
                };
                functionComponentMap.set(fn, info);
              }
            }
          }
        }

        const current = getCurrent();
        if (!current) return;

        if (node.init) {
          const init = unwrapExpression(node.init);
          if (init.type === 'CallExpression' && init.callee.type === 'Identifier') {
            if (RESULT_EXTRACTORS.has(init.callee.name) && node.id.type === 'Identifier') {
              current.resultIdentifiers.add(node.id.name);
            }
          }

          const baseInit = unwrapExpression(node.init);
          if (node.id.type === 'ObjectPattern') {
            const keys = getObjectPatternKeys(node.id);
            if (baseInit.type === 'Identifier') {
              if (current.argsIdentifiers.has(baseInit.name)) {
                keys.forEach(key => current.usedArgs.add(key));
              }
              if (current.resultIdentifiers.has(baseInit.name)) {
                keys.forEach(key => current.usedResult.add(key));
              }
            }
            if (baseInit.type === 'LogicalExpression' && baseInit.left.type === 'Identifier') {
              if (current.resultIdentifiers.has(baseInit.left.name)) {
                keys.forEach(key => current.usedResult.add(key));
              }
            }
            if (baseInit.type === 'BinaryExpression' && baseInit.left.type === 'Identifier') {
              if (current.resultIdentifiers.has(baseInit.left.name)) {
                keys.forEach(key => current.usedResult.add(key));
              }
            }
          }
        }
      },

      ArrowFunctionExpression(node) {
        const info = functionComponentMap.get(node);
        if (!info) return;

        const param = node.params[0];
        if (param) {
          if (param.type === 'Identifier') {
            info.argsIdentifiers.add(param.name);
          } else if (param.type === 'ObjectPattern') {
            for (const prop of param.properties) {
              if (prop.type !== 'Property') continue;
              const keyName =
                prop.key.type === 'Identifier'
                  ? prop.key.name
                  : typeof prop.key.value === 'string'
                    ? prop.key.value
                    : null;
              if (keyName !== 'args') continue;
              if (prop.value.type === 'Identifier') {
                info.argsIdentifiers.add(prop.value.name);
              } else if (prop.value.type === 'AssignmentPattern') {
                if (prop.value.left.type === 'Identifier') {
                  info.argsIdentifiers.add(prop.value.left.name);
                }
              }
            }
          }
        }

        enterComponent(node, info);
      },

      'ArrowFunctionExpression:exit'(node) {
        if (componentState.has(node)) {
          exitComponent();
        }
      },

      FunctionExpression(node) {
        const info = functionComponentMap.get(node);
        if (!info) return;

        const param = node.params[0];
        if (param) {
          if (param.type === 'Identifier') {
            info.argsIdentifiers.add(param.name);
          } else if (param.type === 'ObjectPattern') {
            for (const prop of param.properties) {
              if (prop.type !== 'Property') continue;
              const keyName =
                prop.key.type === 'Identifier'
                  ? prop.key.name
                  : typeof prop.key.value === 'string'
                    ? prop.key.value
                    : null;
              if (keyName !== 'args') continue;
              if (prop.value.type === 'Identifier') {
                info.argsIdentifiers.add(prop.value.name);
              } else if (prop.value.type === 'AssignmentPattern') {
                if (prop.value.left.type === 'Identifier') {
                  info.argsIdentifiers.add(prop.value.left.name);
                }
              }
            }
          }
        }

        enterComponent(node, info);
      },

      'FunctionExpression:exit'(node) {
        if (componentState.has(node)) {
          exitComponent();
        }
      },

      MemberExpression(node) {
        const current = getCurrent();
        if (!current) return;

        const object = unwrapExpression(node.object);
        if (object.type !== 'Identifier') return;

        let propName = null;
        if (!node.computed && node.property.type === 'Identifier') {
          propName = node.property.name;
        } else if (node.computed && node.property.type === 'Literal') {
          if (typeof node.property.value === 'string') propName = node.property.value;
        }

        if (!propName) return;

        if (current.argsIdentifiers.has(object.name)) {
          current.usedArgs.add(propName);
        }

        if (current.resultIdentifiers.has(object.name)) {
          current.usedResult.add(propName);
        }
      },

      OptionalMemberExpression(node) {
        const current = getCurrent();
        if (!current) return;

        const object = unwrapExpression(node.object);
        if (object.type !== 'Identifier') return;

        let propName = null;
        if (!node.computed && node.property.type === 'Identifier') {
          propName = node.property.name;
        } else if (node.computed && node.property.type === 'Literal') {
          if (typeof node.property.value === 'string') propName = node.property.value;
        }

        if (!propName) return;

        if (current.argsIdentifiers.has(object.name)) {
          current.usedArgs.add(propName);
        }

        if (current.resultIdentifiers.has(object.name)) {
          current.usedResult.add(propName);
        }
      },

      'Program:exit'() {
        for (const info of functionComponentMap.values()) {
          const schema = TOOL_SCHEMAS.get(info.toolId);
          if (!schema) continue;
          const expected =
            mode === 'request' ? schema.inputProps : schema.outputProps;
          if (!expected || expected.size === 0) continue;

          const used = mode === 'request' ? info.usedArgs : info.usedResult;
          const missing = [...expected].filter(field => !used.has(field));
          if (missing.length === 0) continue;

          context.report({
            node: info.node,
            messageId: 'missingFields',
            data: {
              component: info.name,
              toolId: info.toolId,
              mode,
              missing: missing.join(', '),
            },
          });
        }
      },
    };
  },
};
