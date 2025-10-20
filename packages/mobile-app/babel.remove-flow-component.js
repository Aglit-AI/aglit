module.exports = function removeFlowComponent({ types: t }) {
  function stripComponentAnnotation(typeAnnotation) {
    if (!typeAnnotation) {
      return null;
    }

    const annotation = typeAnnotation.typeAnnotation ?? typeAnnotation;

    if (
      annotation &&
      annotation.type === 'GenericTypeAnnotation' &&
      annotation.id &&
      t.isIdentifier(annotation.id, { name: 'component' })
    ) {
      return null;
    }

    return typeAnnotation;
  }

  return {
    name: 'remove-flow-component-annotation',
    visitor: {
      VariableDeclarator(path) {
        const id = path.node.id;
        if (!id) {
          return;
        }

        if (id.typeAnnotation) {
          const next = stripComponentAnnotation(id.typeAnnotation);
          if (!next) {
            id.typeAnnotation = null;
          }
        }
      },
      FunctionDeclaration(path) {
        const id = path.node.id;
        if (id && id.typeAnnotation) {
          const next = stripComponentAnnotation(id.typeAnnotation);
          if (!next) {
            id.typeAnnotation = null;
          }
        }
      },
      ClassDeclaration(path) {
        const id = path.node.id;
        if (id && id.typeAnnotation) {
          const next = stripComponentAnnotation(id.typeAnnotation);
          if (!next) {
            id.typeAnnotation = null;
          }
        }
      },
    },
  };
};
