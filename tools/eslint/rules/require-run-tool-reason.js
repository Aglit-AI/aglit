const unwrapExpression = node => {
  if (!node) return node;
  if (node.type === 'ChainExpression') return unwrapExpression(node.expression);
  if (node.type === 'TSAsExpression') return unwrapExpression(node.expression);
  if (node.type === 'TSTypeAssertion') return unwrapExpression(node.expression);
  if (node.type === 'ParenthesizedExpression') return unwrapExpression(node.expression);
  return node;
};

const getPropertyName = property => {
  if (!property || property.type !== 'Property') return null;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') {
    return property.key.value;
  }
  return null;
};

const getObjectProperty = (objectNode, propertyName) => {
  if (!objectNode || objectNode.type !== 'ObjectExpression') return null;
  for (const property of objectNode.properties) {
    if (property.type !== 'Property') continue;
    if (getPropertyName(property) === propertyName) return property;
  }
  return null;
};

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require runTool calls to include a non-empty reason and disallow manual x_aglit_ai_tool_reason injection.',
    },
    schema: [],
    messages: {
      missingReason:
        'runTool calls must include a top-level `reason` so runtime can propagate tool_reason consistently.',
      emptyReason: 'runTool `reason` must be a non-empty value.',
      manualReason:
        'Do not pass `x_aglit_ai_tool_reason` inside runTool args; use top-level `reason` only.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'Identifier' || callee.name !== 'runTool') {
          return;
        }

        const firstArg = unwrapExpression(node.arguments[0]);
        if (!firstArg || firstArg.type !== 'ObjectExpression') {
          context.report({ node, messageId: 'missingReason' });
          return;
        }

        const reasonProperty = getObjectProperty(firstArg, 'reason');
        if (!reasonProperty) {
          context.report({ node: firstArg, messageId: 'missingReason' });
        } else {
          const reasonValue = unwrapExpression(reasonProperty.value);
          if (
            (reasonValue.type === 'Literal' &&
              typeof reasonValue.value === 'string' &&
              reasonValue.value.trim().length === 0) ||
            (reasonValue.type === 'Identifier' && reasonValue.name === 'undefined')
          ) {
            context.report({ node: reasonValue, messageId: 'emptyReason' });
          }
        }

        const argsProperty = getObjectProperty(firstArg, 'args');
        const argsValue = unwrapExpression(argsProperty?.value);
        if (!argsValue || argsValue.type !== 'ObjectExpression') {
          return;
        }

        for (const property of argsValue.properties) {
          if (property.type !== 'Property') continue;
          if (getPropertyName(property) === 'x_aglit_ai_tool_reason') {
            context.report({ node: property, messageId: 'manualReason' });
          }
        }
      },
    };
  },
};
