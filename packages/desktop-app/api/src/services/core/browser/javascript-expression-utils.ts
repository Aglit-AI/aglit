import * as acorn from 'acorn';

export interface NormalizedJavaScriptCode {
  code: string;
  addedImplicitReturn: boolean;
}

/**
 * Ensures the final top-level expression statement returns its value so browser
 * automation can capture results even when the user forgets to `return ...`.
 */
export function ensureFinalExpressionReturns(code: string): NormalizedJavaScriptCode {
  if (typeof code !== 'string' || code.trim().length === 0) {
    return { code, addedImplicitReturn: false };
  }

  try {
    const program = acorn.parse(code, {
      ecmaVersion: 'latest',
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      sourceType: 'script',
      ranges: true,
    }) as acorn.Node & {
      body: Array<
        | (acorn.Node & {
            type: string;
            range?: [number, number];
            start: number;
            end: number;
          })
        | undefined
      >;
    };

    if (!Array.isArray(program.body) || program.body.length === 0) {
      return { code, addedImplicitReturn: false };
    }

    const lastStatement = program.body[program.body.length - 1];
    if (!lastStatement || lastStatement.type !== 'ExpressionStatement') {
      return { code, addedImplicitReturn: false };
    }

    const [start, end] = lastStatement.range ?? [lastStatement.start, lastStatement.end];
    if (typeof start !== 'number' || typeof end !== 'number') {
      return { code, addedImplicitReturn: false };
    }

    const expressionSource = code.slice(start, end);
    const trimmedExpression = expressionSource.trim();
    if (!trimmedExpression) {
      return { code, addedImplicitReturn: false };
    }

    const expressionWithoutTrailingSemicolons = trimmedExpression.replace(/;+$/, '').trimEnd();
    if (!expressionWithoutTrailingSemicolons) {
      return { code, addedImplicitReturn: false };
    }

    const leadingWhitespaceMatch = expressionSource.match(/^\s*/);
    const leadingWhitespace = leadingWhitespaceMatch ? leadingWhitespaceMatch[0] : '';

    const before = code.slice(0, start);
    const after = code.slice(end);
    const rewrittenExpression = `${leadingWhitespace}return ${expressionWithoutTrailingSemicolons};`;

    return {
      code: `${before}${rewrittenExpression}${after}`,
      addedImplicitReturn: true,
    };
  } catch (error) {
    console.warn(
      '⚠️ [JavaScriptUtils] Failed to normalize browser script for implicit return:',
      error
    );
    return { code, addedImplicitReturn: false };
  }
}

/** Keep synchronous page actions synchronous so navigation cannot strand a pending script promise. */
export function wrapBrowserScript(code: string): string {
  // A false positive (for example, "await" in a string) only selects the async wrapper.
  const asyncKeyword = /\bawait\b/.test(code) ? 'async ' : '';
  return `(${asyncKeyword}() => {\n${code}\n})()`;
}
